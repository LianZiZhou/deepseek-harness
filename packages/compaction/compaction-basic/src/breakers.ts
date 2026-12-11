/**
 * Circuit breakers for automatic compaction (#14):
 * 1. Consecutive-failure breaker (stops endless retry loops after repeated failures,
 *    with an overflow escape hatch when the provider explicitly rejects with PTL).
 * 2. Rapid-refill thrash breaker (stops compaction thrashing when context repeatedly
 *    refills within fewer than `rapidRefillTurnWindow` turns).
 *
 * @module @deepseek-ai/dsh-compaction-basic/breakers
 */

import type { Session } from '@deepseek-ai/dsh-session'

/** Default consecutive compaction failures before automatic pressure compaction pauses. */
export const DEFAULT_MAX_CONSECUTIVE_FAILURES = 3

/** Default turn gap below which two compactions count as a rapid refill. */
export const DEFAULT_RAPID_REFILL_TURN_WINDOW = 3

/** Default consecutive rapid refills before automatic pressure compaction pauses. */
export const DEFAULT_MAX_RAPID_REFILLS = 3

/** Configuration knobs for {@link CompactionCircuitBreaker}. */
export interface CompactionBreakerOptions {
  /** Max consecutive failures before tripping (`0` disables failure breaker). Defaults to `3`. */
  readonly maxConsecutiveFailures?: number
  /** Turn delta strictly below which back-to-back compactions count as a rapid refill. Defaults to `3`. */
  readonly rapidRefillTurnWindow?: number
  /** Max consecutive rapid refills before tripping (`0` disables rapid-refill breaker). Defaults to `3`. */
  readonly maxRapidRefills?: number
}

/** Snapshot of one session's circuit-breaker counters. */
export interface SessionBreakerState {
  readonly consecutiveFailures: number
  readonly consecutiveRapidRefills: number
  readonly lastCompactTurn: number | undefined
  readonly currentTurn: number
}

/** Decision returned by {@link CompactionCircuitBreaker.canAttempt}. */
export type BreakerDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: 'consecutive_failures' | 'rapid_refill'; readonly state: SessionBreakerState }

interface MutableBreakerState {
  consecutiveFailures: number
  consecutiveRapidRefills: number
  lastCompactTurn: number | undefined
  currentTurn: number
}

/** Per-session compaction circuit breaker with overflow escape hatch. */
export class CompactionCircuitBreaker {
  private readonly maxConsecutiveFailures: number
  private readonly rapidRefillTurnWindow: number
  private readonly maxRapidRefills: number
  private readonly states = new WeakMap<Session, MutableBreakerState>()

  constructor(options: CompactionBreakerOptions = {}) {
    this.maxConsecutiveFailures = options.maxConsecutiveFailures ?? DEFAULT_MAX_CONSECUTIVE_FAILURES
    this.rapidRefillTurnWindow = options.rapidRefillTurnWindow ?? DEFAULT_RAPID_REFILL_TURN_WINDOW
    this.maxRapidRefills = options.maxRapidRefills ?? DEFAULT_MAX_RAPID_REFILLS
  }

  private getOrCreate(session: Session): MutableBreakerState {
    let state = this.states.get(session)
    if (state === undefined) {
      state = {
        consecutiveFailures: 0,
        consecutiveRapidRefills: 0,
        lastCompactTurn: undefined,
        currentTurn: 0,
      }
      this.states.set(session, state)
    }
    return state
  }

  /** Read a detached snapshot of a session's breaker counters. */
  stateOf(session: Session): SessionBreakerState {
    const s = this.getOrCreate(session)
    return {
      consecutiveFailures: s.consecutiveFailures,
      consecutiveRapidRefills: s.consecutiveRapidRefills,
      lastCompactTurn: s.lastCompactTurn,
      currentTurn: s.currentTurn,
    }
  }

  /** Advance the observed turn number for a session. */
  observeTurn(session: Session, turn: number): void {
    const state = this.getOrCreate(session)
    if (turn > state.currentTurn) state.currentTurn = turn
  }

  /**
   * Decide whether automatic compaction is allowed to run.
   * `context-overflow` always bypasses both breakers (provider-confirmed escape hatch).
   */
  canAttempt(
    session: Session,
    trigger: 'pressure' | 'context-overflow' | 'precompute',
  ): BreakerDecision {
    if (trigger === 'context-overflow') return { allowed: true }
    const state = this.getOrCreate(session)
    if (this.maxConsecutiveFailures > 0 && state.consecutiveFailures >= this.maxConsecutiveFailures) {
      return { allowed: false, reason: 'consecutive_failures', state: this.stateOf(session) }
    }
    if (this.maxRapidRefills > 0 && state.consecutiveRapidRefills >= this.maxRapidRefills) {
      return { allowed: false, reason: 'rapid_refill', state: this.stateOf(session) }
    }
    return { allowed: true }
  }

  /** Record a successful compaction, resetting failures and updating rapid-refill cadence. */
  recordSuccess(session: Session, turn?: number): void {
    const state = this.getOrCreate(session)
    const effectiveTurn = turn ?? state.currentTurn
    if (effectiveTurn > state.currentTurn) state.currentTurn = effectiveTurn
    state.consecutiveFailures = 0
    if (
      state.lastCompactTurn !== undefined
      && effectiveTurn - state.lastCompactTurn < this.rapidRefillTurnWindow
    ) {
      state.consecutiveRapidRefills += 1
    } else {
      state.consecutiveRapidRefills = 0
    }
    state.lastCompactTurn = effectiveTurn
  }

  /** Record a failed automatic compaction attempt. */
  recordFailure(session: Session): void {
    const state = this.getOrCreate(session)
    state.consecutiveFailures += 1
  }

  /** Reset failure and rapid-refill counters (for example after explicit manual compaction). */
  reset(session: Session): void {
    const state = this.getOrCreate(session)
    state.consecutiveFailures = 0
    state.consecutiveRapidRefills = 0
  }
}
