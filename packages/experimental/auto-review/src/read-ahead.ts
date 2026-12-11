/**
 * Speculative read-ahead cache for auto-review (#3).
 *
 * When an exclusive tool call begins executing, `tools/prefetch` announces
 * queued follow-up calls in the same batch. This cache pre-runs read-only risk
 * classification for up to {@link MAX_PREFETCH_CALLS} upcoming calls and only
 * serves a cached result when TTL, session compaction generation, parsed
 * arguments, rewrite status, and sibling error count all still match.
 * @module @deepseek-ai/dsh-auto-review/read-ahead
 */

import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { deepEqualJson, snapshotJsonValue } from '@deepseek-ai/dsh-util-values'

/** Maximum number of queued follow-up calls speculatively classified at once. */
export const MAX_PREFETCH_CALLS = 3

/** Maximum age (ms) for a speculative read-ahead decision before it is discarded. */
export const PREFETCH_TTL_MS = 5_000

/** Stored outcome of one speculative read-ahead classification. */
export interface ReadAheadResult<TDecision, TSchema> {
  readonly decision: TDecision
  readonly pendingKey: string
  readonly pendingSchema: TSchema
}

interface ReadAheadEntry<TDecision, TSchema> {
  readonly callId: ToolCallId
  readonly name: string
  readonly expectedArgs: unknown
  readonly createdAt: number
  readonly replaceGeneration: number
  readonly erroredSiblingCount: number
  readonly controller: AbortController
  readonly promise: Promise<{ ok: true; value: ReadAheadResult<TDecision, TSchema> } | { ok: false; error: unknown }>
}

/** Per-session bounded speculative classifier cache with strict invalidation. */
export class ReviewReadAheadCache<TDecision, TSchema> {
  private readonly bySession = new WeakMap<Session, Map<ToolCallId, ReadAheadEntry<TDecision, TSchema>>>()
  private readonly activeControllers = new Set<AbortController>()

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** Number of currently cached entries for one session (for diagnostics/tests). */
  sizeOf(session: Session): number {
    return this.bySession.get(session)?.size ?? 0
  }

  /**
   * Launch a speculative read-ahead classification for one upcoming call.
   * Silently skips if the session already holds {@link MAX_PREFETCH_CALLS} entries,
   * the call is already prefetched, or the arguments are not JSON-serializable.
   */
  schedule(
    session: Session,
    call: {
      readonly callId: ToolCallId
      readonly name: string
      readonly arguments: unknown
      readonly erroredSiblingCount: number
    },
    parentSignal: AbortSignal,
    lifecycleSignal: AbortSignal,
    run: (signal: AbortSignal) => Promise<ReadAheadResult<TDecision, TSchema>>,
  ): boolean {
    if (parentSignal.aborted || lifecycleSignal.aborted) return false
    let bucket = this.bySession.get(session)
    if (bucket === undefined) {
      bucket = new Map()
      this.bySession.set(session, bucket)
    }
    if (bucket.has(call.callId) || bucket.size >= MAX_PREFETCH_CALLS) return false
    const expectedArgs = snapshotJsonValue(call.arguments)
    if (expectedArgs === undefined) return false

    const controller = new AbortController()
    this.activeControllers.add(controller)
    const signal = AbortSignal.any([parentSignal, lifecycleSignal, controller.signal])
    const promise = run(signal).then(
      value => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    ).finally(() => {
      this.activeControllers.delete(controller)
    })

    bucket.set(call.callId, {
      callId: call.callId,
      name: call.name,
      expectedArgs,
      createdAt: this.now(),
      replaceGeneration: session.surface.replaceGeneration,
      erroredSiblingCount: call.erroredSiblingCount,
      controller,
      promise,
    })
    return true
  }

  /**
   * Consume a matching speculative read-ahead entry if all invariants still hold;
   * otherwise abort and discard it and return `undefined`.
   */
  take(
    session: Session,
    exec: ToolExecution,
  ): Promise<{ ok: true; value: ReadAheadResult<TDecision, TSchema> } | { ok: false; error: unknown }> | undefined {
    const bucket = this.bySession.get(session)
    if (bucket === undefined) return undefined
    const entry = bucket.get(exec.callId)
    if (entry === undefined) return undefined
    bucket.delete(exec.callId)
    if (bucket.size === 0) this.bySession.delete(session)

    const age = this.now() - entry.createdAt
    const currentErroredCount = exec.siblingContext?.erroredCallIds.size ?? 0
    const valid = entry.name === exec.name
      && age >= 0
      && age <= PREFETCH_TTL_MS
      && entry.replaceGeneration === session.surface.replaceGeneration
      && exec.originalArguments === undefined
      && entry.erroredSiblingCount === currentErroredCount
      && deepEqualJson(entry.expectedArgs, exec.arguments)

    if (!valid) {
      entry.controller.abort(new Error('auto-review: speculative read-ahead invalidated'))
      return undefined
    }
    return entry.promise
  }

  /** Abort and discard every pending speculative entry for one session. */
  abortSession(session: Session, reason = 'auto-review: speculative read-ahead aborted'): void {
    const bucket = this.bySession.get(session)
    if (bucket === undefined) return
    this.bySession.delete(session)
    const error = new Error(reason)
    for (const entry of bucket.values()) {
      entry.controller.abort(error)
    }
  }

  /** Abort every live speculative classification across all sessions. */
  abortAll(reason = 'auto-review: integration disposed'): void {
    const error = new Error(reason)
    for (const controller of [...this.activeControllers]) {
      controller.abort(error)
    }
    this.activeControllers.clear()
  }
}
