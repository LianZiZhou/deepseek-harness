/**
 * Multi-trigger asynchronous compaction precomputer (#14).
 *
 * Launches non-blocking summarization ahead of the blocking pressure threshold
 * (on `api_response`, `after_turn`, `idle`, or `cache_expired`) and caches the
 * resulting {@link SummaryResult} keyed by `(session, startSeq, endSeq, replaceGeneration, plan)`.
 * The session keeps growing while the summary is written, so the entry covers a prefix of
 * the history that compaction later finds. {@link CompactionPrecomputer.prepared} names that prefix;
 * compaction replaces it alone and leaves the newer messages as they are. It then consumes
 * the precomputed summary without paying a second LLM summarization round-trip, and its
 * observer receives the response so far at once.
 *
 * @module @deepseek-ai/dsh-compaction-basic/precompute
 */

import type { Session, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SummaryResult, SummaryUpdate } from './summarizer.ts'

/** Triggers that may launch background summary precomputation. */
export type PrecomputeTrigger = 'api_response' | 'after_turn' | 'idle' | 'cache_expired'

/** Receives one step of a background summary; `replayed` steps happened before the summary was consumed. */
export type PrecomputeObserver = (update: SummaryUpdate, replayed: boolean) => void

/**
 * The response of one background summary, kept for the transaction that may
 * consume it. Only the latest request is kept, and consecutive deltas of one
 * block are joined, so the output cap of that request bounds the size.
 */
class SummaryRecording {
  private updates: SummaryUpdate[] = []
  private observer: PrecomputeObserver | undefined

  /**
   * Keep one step, or pass it on when an observer is attached.
   * @param update - the step that just happened.
   */
  readonly record = (update: SummaryUpdate): void => {
    if (this.observer !== undefined) {
      this.observer(update, false)
      return
    }
    if (update.kind === 'request') this.updates = []
    const last = this.updates.at(-1)
    const joined = last === undefined ? undefined : joinDeltas(last, update)
    if (joined === undefined) this.updates.push(update)
    else this.updates[this.updates.length - 1] = joined
  }

  /**
   * Hand the kept steps to an observer, then every later one as it happens.
   * @param observer - receives the steps in order.
   */
  attach(observer: PrecomputeObserver): void {
    const { updates } = this
    this.updates = []
    this.observer = observer
    for (const update of updates) observer(update, true)
  }
}

/** One delta with the text of both, or undefined when the two steps are not consecutive deltas of one block. */
function joinDeltas(last: SummaryUpdate, next: SummaryUpdate): SummaryUpdate | undefined {
  if (last.kind !== 'chunk' || next.kind !== 'chunk') return undefined
  const { chunk } = next
  if (chunk.type !== 'text-delta' && chunk.type !== 'reasoning-delta') return undefined
  if (last.chunk.type !== chunk.type || last.chunk.index !== chunk.index) return undefined
  return { kind: 'chunk', chunk: { ...chunk, text: last.chunk.text + chunk.text } }
}

/** In-flight or settled precomputation entry bound to an exact surface span. */
interface PrecomputeEntry {
  readonly startSeq: SessionSeq
  readonly endSeq: SessionSeq
  readonly replaceGeneration: number
  /** Identity of the request that a summary would send; see {@link CompactionPrecomputer.schedule}. */
  readonly plan: string
  readonly recording: SummaryRecording
  /** Set once the summary failed; such an entry has nothing to consume. */
  failed: boolean
  readonly trigger: PrecomputeTrigger
  readonly controller: AbortController
  readonly promise: Promise<{ ok: true; result: SummaryResult } | { ok: false; error: unknown }>
}

/** Diagnostic snapshot of a session's cached precomputation entry. */
export interface PrecomputeSnapshot {
  readonly startSeq: SessionSeq
  readonly endSeq: SessionSeq
  readonly replaceGeneration: number
  readonly trigger: PrecomputeTrigger
}

/** Per-session non-blocking compaction summary precomputer. */
export class CompactionPrecomputer {
  private readonly entries = new WeakMap<Session, PrecomputeEntry>()
  private readonly activeControllers = new Set<AbortController>()

  /**
   * Inspect the current precomputation metadata for a session.
   * @param session - session whose entry to read.
   * @returns the metadata, or `undefined` without an entry.
   */
  peek(session: Session): PrecomputeSnapshot | undefined {
    const entry = this.entries.get(session)
    if (entry === undefined) return undefined
    return {
      startSeq: entry.startSeq,
      endSeq: entry.endSeq,
      replaceGeneration: entry.replaceGeneration,
      trigger: entry.trigger,
    }
  }

  /**
   * The span whose summary is ready or being written for this surface generation and plan.
   * @param session - session whose entry to read.
   * @param plan - identity of the request the caller would send without an entry.
   * @returns the span to compact with {@link consume}, or `undefined` without a usable entry.
   */
  prepared(session: Session, plan: string): Pick<PrecomputeSnapshot, 'startSeq' | 'endSeq'> | undefined {
    const entry = this.entries.get(session)
    if (entry === undefined || entry.failed || entry.plan !== plan || entry.controller.signal.aborted
      || entry.replaceGeneration !== session.surface.replaceGeneration) return undefined
    return { startSeq: entry.startSeq, endSeq: entry.endSeq }
  }

  /**
   * Schedule background summarization for `[startSeq, endSeq]` at the session's
   * current `replaceGeneration`. An entry with the same start, generation, and plan stays,
   * whatever its end and outcome: the summary of a prefix does not go stale when the session
   * grows, and a failed one is left to the blocking request. Any other entry is aborted and replaced.
   * @param session - session whose span is summarized.
   * @param startSeq - inclusive first surface-node seq.
   * @param endSeq - inclusive last surface-node seq.
   * @param plan - identity of the model, directive, and fallback the summary uses; a consumer with another plan does not take the entry.
   * @param trigger - event that started the summary.
   * @param run - produces the summary, reporting each step to `report`.
   * @returns `true` if a new precomputation was launched, `false` if already present or invalid.
   */
  schedule(
    session: Session,
    startSeq: SessionSeq,
    endSeq: SessionSeq,
    plan: string,
    trigger: PrecomputeTrigger,
    run: (signal: AbortSignal, report: (update: SummaryUpdate) => void) => Promise<SummaryResult>,
  ): boolean {
    const generation = session.surface.replaceGeneration
    const existing = this.entries.get(session)
    if (existing !== undefined) {
      if (existing.startSeq === startSeq
        && existing.replaceGeneration === generation
        && existing.plan === plan
        && !existing.controller.signal.aborted) return false
      existing.controller.abort(new Error('compaction precompute superseded'))
      this.activeControllers.delete(existing.controller)
    }

    const controller = new AbortController()
    this.activeControllers.add(controller)
    const recording = new SummaryRecording()
    const promise = run(controller.signal, recording.record).then(
      result => ({ ok: true as const, result }),
      (error: unknown) => {
        entry.failed = true
        return { ok: false as const, error }
      },
    ).finally(() => {
      this.activeControllers.delete(controller)
    })
    const entry: PrecomputeEntry = {
      startSeq,
      endSeq,
      replaceGeneration: generation,
      plan,
      recording,
      failed: false,
      trigger,
      controller,
      promise,
    }

    this.entries.set(session, entry)
    return true
  }

  /**
   * Consume a matching precomputed summary for `(session, startSeq, endSeq)`
   * if its surface generation and plan are still valid. Awaits an in-flight
   * precomputation (respecting `signal`) rather than duplicating the LLM call.
   * @param session - session whose span is summarized.
   * @param startSeq - inclusive first surface-node seq.
   * @param endSeq - inclusive last surface-node seq.
   * @param plan - identity of the request the caller would send without an entry.
   * @param signal - cancellation of the caller, which also stops an in-flight summary.
   * @param observer - receives the response so far at once and the rest as it arrives; it may see steps of a summary that then fails.
   * @returns the summary, or `null` when no valid precomputation is available or it failed.
   */
  async consume(
    session: Session,
    startSeq: SessionSeq,
    endSeq: SessionSeq,
    plan: string,
    signal?: AbortSignal,
    observer?: PrecomputeObserver,
  ): Promise<SummaryResult | null> {
    const entry = this.entries.get(session)
    if (entry === undefined) return null
    this.entries.delete(session)

    const valid = entry.startSeq === startSeq
      && entry.endSeq === endSeq
      && entry.replaceGeneration === session.surface.replaceGeneration
      && entry.plan === plan
      && !entry.failed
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
    if (observer !== undefined) entry.recording.attach(observer)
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

  /**
   * Abort and discard any cached precomputation for one session.
   * @param session - session whose entry to discard.
   * @param reason - message of the abort reason.
   */
  invalidate(session: Session, reason = 'compaction precompute invalidated'): void {
    const entry = this.entries.get(session)
    if (entry === undefined) return
    this.entries.delete(session)
    entry.controller.abort(new Error(reason))
    this.activeControllers.delete(entry.controller)
  }

  /**
   * Abort all active precomputations (used on plugin disposal).
   * @param reason - message of the abort reason.
   */
  abortAll(reason = 'compaction service disposed'): void {
    const error = new Error(reason)
    for (const controller of [...this.activeControllers]) {
      controller.abort(error)
    }
    this.activeControllers.clear()
  }
}
