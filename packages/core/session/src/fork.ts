/**
 * Fork seed construction over an exact source-event prefix, and balanced fork-boundary selection.
 * @module @deepseek-ai/dsh-session/fork
 */

import { TOOL_NOT_STARTED, TOOL_OUTCOME_UNKNOWN, ToolCallRecovery, openTurnClosers } from './repair.ts'
import { SessionSeq } from './types.ts'
import type { SessionEvent, SessionSeq as SessionSeqType } from './types.ts'

/**
 * Copy an inclusive event prefix, mark its inherited cut, and close its open tail with forked results
 * and step/turn endings. Closed steps and turns are preserved unchanged.
 * The caller validates that the boundary is an existing contiguous event seq;
 * Session construction snapshots the borrowed events before publication.
 *
 * @param events - source log with contiguous seqs from zero.
 * @param boundary - inclusive source event seq the child inherits through.
 * @returns a new array retaining the source event objects, followed by synthetic
 *   closers outside the inherited prefix counted by `inheritedEventCount`.
 */
export function buildForkSeed(events: readonly SessionEvent[], boundary: SessionSeqType): SessionEvent[] {
  const prefix = events.slice(0, boundary + 1)
  prefix.push({
    type: 'session/end-seed', seq: SessionSeq(boundary + 1),
    // oxlint-disable-next-line typescript/no-non-null-assertion -- the caller validated this exact source event.
    time: events[boundary]!.time,
    data: { inherited: true },
  })
  return prefix.concat(openTurnClosers(prefix, { kind: 'forked' }))
}

/**
 * Move a requested inclusive fork boundary to the nearest cut that leaves no assistant tool request
 * unanswered, so {@link buildForkSeed} needs no synthetic error tool results. A requested cut with no
 * unanswered request is returned unchanged. When the source records every pending result later in the
 * same step, the cut extends through the last of those results; otherwise it retreats to the event
 * before the oldest assistant message whose requests stay unanswered, so a still-running or
 * interrupted call and the message that requested it stay out of the child. Extension never crosses a
 * `session/end-seed` marker or a recovery result coded {@link TOOL_NOT_STARTED} or
 * {@link TOOL_OUTCOME_UNKNOWN}, because those results were written by a fork seed or crash recovery,
 * not by the tool.
 * The caller validates that `requested` is an existing contiguous event seq.
 *
 * @param events - source log with contiguous seqs from zero.
 * @param requested - inclusive source event seq the caller selected.
 * @returns the balanced inclusive boundary, or undefined when the only balanced cut precedes the first event.
 */
export function balancedForkBoundary(
  events: readonly SessionEvent[],
  requested: SessionSeqType,
): SessionSeqType | undefined {
  const recovery = replayRecovery(events, requested)
  if (recovery.oldestPendingRequestSeq() === undefined) return requested
  for (const event of events.slice(requested + 1)) {
    // A step or turn boundary ends the window in which the pending requests can be answered.
    if (event.type === 'step/end' || event.type === 'turn/end' || event.type === 'turn/start') break
    if (event.type === 'session/end-seed' || isRecoveryResult(event)) break
    recovery.observe(event)
    if (recovery.oldestPendingRequestSeq() === undefined) return event.seq
  }
  let candidate = requested
  let pendingRequest = recovery.oldestPendingRequestSeq()
  while (pendingRequest !== undefined) {
    if (pendingRequest === 0) return undefined
    candidate = SessionSeq(pendingRequest - 1)
    // A retreat can drop results that answered an older request, so each candidate is rechecked.
    pendingRequest = replayRecovery(events, candidate).oldestPendingRequestSeq()
  }
  return candidate
}

/** Whether `event` is a synthetic tool result that a fork seed or crash recovery appended. */
function isRecoveryResult(event: SessionEvent): boolean {
  if (event.type !== 'tool/result') return false
  const code = event.data.error?.code
  return code === TOOL_NOT_STARTED || code === TOOL_OUTCOME_UNKNOWN
}

/** Observe the inclusive prefix through `boundary` in a fresh tracker. */
function replayRecovery(events: readonly SessionEvent[], boundary: SessionSeqType): ToolCallRecovery {
  const recovery = new ToolCallRecovery({ kind: 'forked' })
  for (const event of events.slice(0, boundary + 1)) recovery.observe(event)
  return recovery
}
