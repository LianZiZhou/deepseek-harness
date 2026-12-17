/**
 * Multi-trigger asynchronous compaction precomputer (#14).
 *
 * Launches non-blocking summarization ahead of the blocking pressure threshold
 * (on `api_response`, `after_turn`, `idle`, or `cache_expired`) and caches the
 * resulting {@link SummaryResult} keyed by `(session, startSeq, endSeq, replaceGeneration)`.
 * When blocking compaction subsequently runs on the exact same range and surface
 * generation, it consumes the precomputed summary immediately without paying a
 * second LLM summarization round-trip.
 *
 * @module @deepseek-ai/dsh-compaction-basic/precompute
 */

import type { Session, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SummaryResult } from './summarizer.ts'

/** Triggers that may launch background summary precomputation. */
export type PrecomputeTrigger = 'api_response' | 'after_turn' | 'idle' | 'cache_expired'

/** Default TTL (ms) for a cached precomputed summary before it is discarded. */
export const DEFAULT_PRECOMPUTE_TTL_MS = 10 * 60_000

/** In-flight or settled precomputation entry bound to an exact surface span. */
interface PrecomputeEntry {
  readonly startSeq: SessionSeq
  readonly endSeq: SessionSeq
  readonly replaceGeneration: number
  readonly trigger: PrecomputeTrigger
  readonly createdAt: number
  readonly controller: AbortController
  readonly promise: Promise<{ ok: true; result: SummaryResult } | { ok: false; error: unknown }>
}

/** Diagnostic snapshot of a session's cached precomputation entry. */
export interface PrecomputeSnapshot {
  readonly startSeq: SessionSeq
  readonly endSeq: SessionSeq
  readonly replaceGeneration: number
  readonly trigger: PrecomputeTrigger
  readonly createdAt: number
}

/** Per-session non-blocking compaction summary precomputer. */
export class CompactionPrecomputer {
  private readonly entries = new WeakMap<Session, PrecomputeEntry>()
  private readonly activeControllers = new Set<AbortController>()
  private readonly ttlMs: number
  private readonly now: () => number

  constructor(options: { ttlMs?: number; now?: () => number } = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_PRECOMPUTE_TTL_MS
    this.now = options.now ?? (() => Date.now())
  }

  /** Inspect the current precomputation metadata for a session, if any. */
  peek(session: Session): PrecomputeSnapshot | undefined {
    const entry = this.entries.get(session)
    if (entry === undefined) return undefined
    return {
      startSeq: entry.startSeq,
      endSeq: entry.endSeq,
      replaceGeneration: entry.replaceGeneration,
      trigger: entry.trigger,
      createdAt: entry.createdAt,
    }
  }

  /**
   * Schedule background summarization for `[startSeq, endSeq]` at the session's
   * current `replaceGeneration`. Reuses an existing valid entry for the same
   * span and generation; replaces and aborts any stale entry.
   * @returns `true` if a new precomputation was launched, `false` if already present or invalid.
   */
  schedule(
    session: Session,
    startSeq: SessionSeq,
    endSeq: SessionSeq,
    trigger: PrecomputeTrigger,
    run: (signal: AbortSignal) => Promise<SummaryResult>,
  ): boolean {
    const generation = session.surface.replaceGeneration
    const existing = this.entries.get(session)
    if (existing !== undefined) {
      const sameSpan = existing.startSeq === startSeq
        && existing.endSeq === endSeq
        && existing.replaceGeneration === generation
      const fresh = this.now() - existing.createdAt <= this.ttlMs
      if (sameSpan && fresh && !existing.controller.signal.aborted) {
        return false
      }
      existing.controller.abort(new Error('compaction precompute superseded'))
      this.activeControllers.delete(existing.controller)
    }

    const controller = new AbortController()
    this.activeControllers.add(controller)
    const promise = run(controller.signal).then(
      result => ({ ok: true as const, result }),
      (error: unknown) => ({ ok: false as const, error }),
    ).finally(() => {
      this.activeControllers.delete(controller)
    })

    this.entries.set(session, {
      startSeq,
      endSeq,
      replaceGeneration: generation,
      trigger,
      createdAt: this.now(),
      controller,
      promise,
    })
    return true
  }

  /**
   * Consume a matching precomputed summary for `(session, startSeq, endSeq)`
   * if its surface generation and TTL are still valid. Awaits an in-flight
   * precomputation (respecting `signal`) rather than duplicating the LLM call.
   * Returns `null` when no valid precomputation is available or it failed.
   */
  async consume(
    session: Session,
    startSeq: SessionSeq,
    endSeq: SessionSeq,
    signal?: AbortSignal,
  ): Promise<SummaryResult | null> {
    const entry = this.entries.get(session)
    if (entry === undefined) return null
    this.entries.delete(session)

    const age = this.now() - entry.createdAt
    const valid = entry.startSeq === startSeq
      && entry.endSeq === endSeq
      && entry.replaceGeneration === session.surface.replaceGeneration
      && age >= 0
      && age <= this.ttlMs
      && !entry.controller.signal.aborted

    if (!valid) {
      entry.controller.abort(new Error('compaction precompute invalidated'))
      this.activeControllers.delete(entry.controller)
      return null
    }

    if (signal?.aborted) {
      entry.controller.abort(signal.reason)
      this.activeControllers.delete(entry.controller)
      return null
    }

    const onAbort = (): void => {
      entry.controller.abort(signal?.reason ?? new Error('compaction caller aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const settled = await entry.promise
      if (signal?.aborted) return null
      if (!settled.ok) return null
      // Recheck surface generation after awaiting an in-flight precompute.
      if (entry.replaceGeneration !== session.surface.replaceGeneration) return null
      return settled.result
    } finally {
      signal?.removeEventListener('abort', onAbort)
    }
  }

  /** Abort and discard any cached precomputation for one session. */
  invalidate(session: Session, reason = 'compaction precompute invalidated'): void {
    const entry = this.entries.get(session)
    if (entry === undefined) return
    this.entries.delete(session)
    entry.controller.abort(new Error(reason))
    this.activeControllers.delete(entry.controller)
  }

  /** Abort all active precomputations (used on plugin disposal). */
  abortAll(reason = 'compaction service disposed'): void {
    const error = new Error(reason)
    for (const controller of [...this.activeControllers]) {
      controller.abort(error)
    }
    this.activeControllers.clear()
  }
}
