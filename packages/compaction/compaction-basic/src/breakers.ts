/**
 * Circuit breakers for automatic compaction (#14):
 * 1. Consecutive-failure breaker (stops endless retry loops after repeated failures,
 *    with an overflow escape hatch when the provider explicitly rejects with PTL).
 * 2. Rapid-refill thrash breaker (stops compaction thrashing when context repeatedly
 *    refills within fewer than `rapidRefillTurnWindow` turns).
 *
 * {@link CompactionPause} joins them with the failure limit of one route. The engine holds one for
 * the configured threshold and one for the size the user chose.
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

  /**
   * 读取压缩熔断状态，修改返回值不会影响后续判断。
   * @param session - 要查询的会话。
   * @returns 失败和快速回填计数，以及最近压缩和当前观察到的轮次。
   */
  stateOf(session: Session): SessionBreakerState {
    const s = this.getOrCreate(session)
    return {
      consecutiveFailures: s.consecutiveFailures,
      consecutiveRapidRefills: s.consecutiveRapidRefills,
      lastCompactTurn: s.lastCompactTurn,
      currentTurn: s.currentTurn,
    }
  }

  /**
   * 只在轮次递增时更新计数依据。
   * @param session - 轮次所属的会话。
   * @param turn - 观察到的轮次编号。
   */
  observeTurn(session: Session, turn: number): void {
    const state = this.getOrCreate(session)
    if (turn > state.currentTurn) state.currentTurn = turn
  }

  /**
   * 判断能否自动压缩。供应商报告上下文溢出时，两项熔断限制都不生效。
   * @param session - 要压缩的会话。
   * @param trigger - 本次压缩的触发原因。
   * @returns 是否允许压缩；拒绝时附带原因和计数快照。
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

  /**
   * 压缩成功后清零失败计数，并按两次压缩的轮次间隔更新快速回填计数。
   * @param session - 已完成压缩的会话。
   * @param turn - 本次压缩的轮次，默认使用会话已观察到的最新轮次。
   */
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

  /**
   * 将一次自动压缩失败计入连续失败次数。
   * @param session - 压缩失败的会话。
   */
  recordFailure(session: Session): void {
    const state = this.getOrCreate(session)
    state.consecutiveFailures += 1
  }

  /**
   * 清零失败和快速回填计数，保留已观察到的轮次与上次压缩轮次。
   * @param session - 要重置计数的会话，例如刚手动压缩的会话。
   */
  reset(session: Session): void {
    const state = this.getOrCreate(session)
    state.consecutiveFailures = 0
    state.consecutiveRapidRefills = 0
  }
}

/**
 * Whether steps may request summaries at one compaction threshold. Requests stop while the circuit
 * breaker is open, after a number of consecutive failures on one route, or after one failure because
 * the summary request does not fit the context window, which every later request would repeat.
 */
export class CompactionPause {
  private readonly failures = new WeakMap<Session, { readonly count: number; readonly tooLarge: boolean }>()
  private readonly reported = new WeakSet<Session>()

  /** @param breaker - circuit breaker of the same threshold. */
  constructor(readonly breaker: CompactionCircuitBreaker) {}

  /**
   * Read why no summary may be requested.
   * @param session - session whose request is measured.
   * @param maxFailures - consecutive failures on one route that stop the requests.
   * @returns the cause as the end of a sentence, or `undefined` while summaries may be requested.
   */
  cause(session: Session, maxFailures: number): string | undefined {
    const failures = this.failures.get(session)
    if (failures?.tooLarge === true) return 'because the summary request does not fit the context window'
    if (failures !== undefined && failures.count >= maxFailures) return `after ${failures.count} consecutive failures`
    const decision = this.breaker.canAttempt(session, 'pressure')
    if (decision.allowed) return undefined
    return decision.reason === 'rapid_refill'
      ? `after ${decision.state.consecutiveRapidRefills} rapid refills`
      : `after ${decision.state.consecutiveFailures} consecutive failures`
  }

  /**
   * Claim the log line of the current pause, so that it appears once however many steps find the pause.
   * @param session - session whose summaries are paused.
   * @returns `true` for the first call of each pause.
   */
  claimReport(session: Session): boolean {
    if (this.reported.has(session)) return false
    this.reported.add(session)
    return true
  }

  /**
   * Count one failed step-boundary compaction.
   * @param session - session whose compaction failed.
   * @param tooLarge - whether the summary request does not fit the context window.
   */
  recordFailure(session: Session, tooLarge: boolean): void {
    const previous = this.failures.get(session)
    this.breaker.recordFailure(session)
    this.failures.set(session, { count: (previous?.count ?? 0) + 1, tooLarge: tooLarge || previous?.tooLarge === true })
  }

  /**
   * Count one committed compaction, which ends a pause after failures.
   * @param session - session that was compacted.
   */
  recordSuccess(session: Session): void {
    this.breaker.recordSuccess(session)
    this.clearFailures(session)
  }

  /**
   * End every pause.
   * @param session - session that may request summaries again.
   */
  reset(session: Session): void {
    this.breaker.reset(session)
    this.clearFailures(session)
  }

  /**
   * Start over the count of failures on one route; the circuit breaker counts across routes.
   * @param session - session whose route changed.
   */
  clearFailures(session: Session): void {
    this.failures.delete(session)
    if (this.breaker.canAttempt(session, 'pressure').allowed) this.reported.delete(session)
  }
}
