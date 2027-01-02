/**
 * Destructive in-place Session log rewrite: truncate a stored log at an
 * inclusive seq, apply user edits to the kept prefix, and close any open tail
 * turn so the agent loop can restart from that point under the same Session id.
 * @module @deepseek-ai/dsh-session/rewrite
 */

import { brandString } from '@deepseek-ai/dsh-brand'
import type { ContentBlock, MessageId, ModelMessageSource, SystemMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { openTurnClosers } from './repair.ts'
import { SessionLogOffset, SessionSeq } from './types.ts'
import type {
  SessionEvent, SessionLogOffset as SessionLogOffsetType, SessionSeq as SessionSeqType,
  SurfaceEventType,
} from './types.ts'

/**
 * One user edit against the original seqs of the log being rewritten.
 *
 * - `replace-content`: replace the content blocks of one message-producing
 *   event, keeping its id, role, and source. A tool result may also change
 *   `isError`. An assistant edit drops its embedded stream, usage, and
 *   provider replay state, and updates matching `tool/call` events.
 *   A system edit drops the original section attribution and its markers.
 * - `delete`: remove one user, developer, assistant, or tool-result message,
 *   or one appended system message other than the system head (the log's first
 *   `system/message`).
 * - `insert-user`: add a user message immediately after `afterSeq`.
 * - `insert`: add a user message, a system message, an assistant message, or a
 *   tool result after `afterSeq`; see {@link SessionInsertMessage} for where
 *   each role lands. Inserts after the same `afterSeq` keep their edit order.
 * - `move`: place one deletable message immediately before or after another
 *   message. User, developer, and system messages may move anywhere; an assistant
 *   message or tool result stays within its own turn and step, so its target
 *   must be an assistant message or tool result of that step.
 */
export type SessionEditOp =
  | {
    readonly kind: 'replace-content'
    readonly seq: SessionSeqType
    readonly content: readonly ContentBlock[]
    readonly isError?: boolean
  }
  | { readonly kind: 'delete'; readonly seq: SessionSeqType }
  | { readonly kind: 'insert-user'; readonly afterSeq: SessionSeqType; readonly content: readonly ContentBlock[] }
  | { readonly kind: 'insert'; readonly afterSeq: SessionSeqType; readonly message: SessionInsertMessage }
  | {
    readonly kind: 'move'
    readonly seq: SessionSeqType
    readonly targetSeq: SessionSeqType
    readonly placement: 'before' | 'after'
  }

/** The result an inserted assistant message logs for one of its tool calls. */
export interface SessionInsertResult {
  readonly callId: ToolCallId
  readonly content: readonly ContentBlock[]
  readonly isError?: boolean
}

/**
 * A message an `insert` edit adds.
 *
 * - `user`: lands immediately after `afterSeq`.
 * - `system`: lands immediately after `afterSeq` inside the enclosing turn,
 *   numbered with the open step, else the turn's latest step, else its first
 *   step. Its content is text only, and its source
 *   carries an empty `sections` list, so it adds no committed system-prompt
 *   section and starts no rebuild.
 * - `assistant`: opens a new model step of the enclosing turn, attributed to
 *   the provider and model of the nearest earlier assistant message or request
 *   header. Inside a step, the new step follows that step's `step/end`, so no
 *   message of the step may follow `afterSeq`. Later steps of the turn are
 *   renumbered. Every tool-call block needs one entry in `results`; each logs a
 *   `tool/call` and a `tool/result` in the new step.
 * - `tool`: lands immediately after `afterSeq`, inside the step that encloses
 *   it, and must answer an unanswered call of that step.
 */
export type SessionInsertMessage =
  | { readonly role: 'user'; readonly content: readonly ContentBlock[] }
  | { readonly role: 'system'; readonly content: readonly ContentBlock[] }
  | { readonly role: 'assistant'; readonly content: readonly ContentBlock[]; readonly results?: readonly SessionInsertResult[] }
  | { readonly role: 'tool'; readonly toolCallId: ToolCallId; readonly content: readonly ContentBlock[]; readonly isError?: boolean }

/** A rewrite request: keep `events[0..throughSeq]`, then apply `edits` in order. */
export interface SessionRewritePlan {
  /** Inclusive original seq of the last kept event. */
  readonly throughSeq: SessionSeqType
  /** Edits addressed by original seqs, all at or below `throughSeq`. */
  readonly edits: readonly SessionEditOp[]
}

/** The rewritten log and the fork metadata it now carries. */
export interface SessionRewriteResult {
  /** Contiguous events from seq 0, closed for restart. */
  readonly events: SessionEvent[]
  /** Fork-inherited prefix length of the rewritten log. */
  readonly inheritedEventCount: SessionLogOffsetType
  /** Whether the rewritten log still carries an unedited inherited fork prefix. */
  readonly isSeeded: boolean
}

/**
 * Rewrite rejection codes: an out-of-range seq (`INVALID_BOUNDARY`), an edit
 * aimed at an event that carries no message (`NOT_A_MESSAGE`), an edit whose
 * renumbering would move an event whose data may cite seqs this module cannot
 * remap (`UNMAPPABLE_REFERENCE`), or a result that breaks Session or tool-call
 * pairing invariants (`INVALID_RESULT`).
 */
export type SessionRewriteErrorCode =
  | 'INVALID_BOUNDARY'
  | 'NOT_A_MESSAGE'
  | 'UNMAPPABLE_REFERENCE'
  | 'INVALID_RESULT'

/** Typed rejection of a rewrite plan; the source log is never modified. */
export class SessionRewriteError extends Error {
  /**
   * @param message - actionable description naming the offending seq.
   * @param code - stable rejection category.
   * @param seq - original seq the rejection names, when one applies.
   */
  constructor(message: string, public readonly code: SessionRewriteErrorCode, public readonly seq?: SessionSeqType) {
    super(message)
    this.name = 'SessionRewriteError'
  }
}

/**
 * Event types whose seq can move: none of them cite other seqs in `data`
 * except `developer/message.headerSeq`, `command/done.sourceEventSeq`, and
 * the `messageSeqs` of title events, which this module remaps, and the
 * `throughSeq` of delivery records, which it expires. Surface envelope fields
 * (`surfaceOp`, `sourceEventSeqs`) are remapped for every event. Types declared by other
 * packages are listed by name; a type that may cite other seqs in `data`, such as
 * a compaction event, stays out.
 */
const RENUMBERABLE_TYPES: ReadonlySet<string> = new Set([
  'turn/start', 'turn/end', 'step/start', 'step/end',
  'system/message', 'developer/message', 'user/message', 'assistant/message', 'assistant/attempt',
  'tool/call', 'tool/result', 'request/header', 'request/context', 'session/end-seed',
  'llm/retry', 'llm/retry-started', 'agent/inbox/spliced', 'model/selection',
  'tool/ptc-dispatch-start', 'tool/ptc-dispatch', 'command/run', 'command/done',
  'todo/write', 'plan/mode', 'goal/change', 'schedule/change', 'sandbox/mode', 'permission/preset',
  'approval/policy', 'approval/asked', 'approval/decided', 'action-cards/decision',
  'agent-preset/selected', 'prompt-preset/selected', 'prompt-preset/active', 'scenario-kit/applied', 'session-defaults/applied', 'working-directory/change', 'workspace-root/change',
  'environment/change', 'session/title', 'session/title-llm-request',
  'deliverables/presented', 'workspace/changes', 'job/registered', 'job/settled',
  'hook/invoked', 'hook/result', 'feedback/record', 'feedback/message-put', 'feedback/message-delete',
  'subagent/catalog', 'subagent/descriptor', 'subagent/model-selection-policy',
  'team/mode', 'team/member', 'team/task', 'team/message/queued', 'team/message/delivered',
  'tool-workflow/run-start', 'tool-workflow/agent-start', 'tool-workflow/agent-end', 'tool-workflow/run-end',
  'web/deepseek-search-llm-request', 'session-log-deepseek/delivery-accepted',
])

/** Event types whose `data.step` numbers a step of `data.turn`; inserting a step renumbers them. */
const STEP_NUMBERED_TYPES: ReadonlySet<string> = new Set([
  'step/start', 'step/end', 'system/message', 'developer/message', 'assistant/message', 'assistant/attempt',
  'tool/call', 'tool/result', 'llm/retry', 'llm/retry-started',
])

const SURFACE_TYPES: ReadonlySet<string> = new Set<SurfaceEventType>([
  'system/message', 'developer/message', 'user/message', 'assistant/message', 'tool/result',
])

type Slot = { readonly original: SessionSeqType | null; event: SessionEvent }

/**
 * Build the replacement log for an in-place rewrite. Events after
 * `throughSeq` are discarded; an open tail turn receives `interrupted`
 * closers, which the resume policy accepts. An edit or cut that reaches into
 * an inherited fork prefix turns the result into an unseeded log, because the
 * copy no longer matches the parent.
 *
 * @param events - complete stored log, contiguous from seq 0.
 * @param inheritedEventCount - stored fork-inherited prefix length.
 * @param plan - cut point and edits addressed by original seqs.
 * @returns the replacement events and fork metadata; the input is not modified.
 * @throws SessionRewriteError when the plan is out of range, targets a non-message, needs an unsafe renumbering, or yields an invalid log.
 */
export function buildRewriteLog(
  events: readonly SessionEvent[],
  inheritedEventCount: SessionLogOffsetType,
  plan: SessionRewritePlan,
): SessionRewriteResult {
  const { throughSeq } = plan
  if (throughSeq >= events.length) {
    throw new SessionRewriteError(`rewrite boundary ${throughSeq} does not exist (the log holds ${events.length} events)`, 'INVALID_BOUNDARY', throughSeq)
  }
  const slots: Slot[] = events.slice(0, throughSeq + 1).map(event => ({ original: event.seq, event }))
  const systemHead = events.find(event => event.type === 'system/message')?.seq
  let earliestChange: number = throughSeq + 1
  let renumbered = false
  const locate = (target: SessionSeqType): number => {
    if (target > throughSeq) {
      throw new SessionRewriteError(`edit seq ${String(target)} is outside the kept range 0..${throughSeq}`, 'INVALID_BOUNDARY', target)
    }
    const index = slots.findIndex(slot => slot.original === target)
    if (index < 0) throw new SessionRewriteError(`edit seq ${target} was already deleted`, 'INVALID_BOUNDARY', target)
    earliestChange = Math.min(earliestChange, target)
    return index
  }
  let inserted = 0
  for (const edit of plan.edits) {
    const target = edit.kind === 'insert-user' || edit.kind === 'insert' ? edit.afterSeq : edit.seq
    const index = locate(target)
    switch (edit.kind) {
      case 'replace-content':
        applyReplace(slots, index, edit, target)
        break
      case 'delete': {
        // oxlint-disable-next-line typescript/no-non-null-assertion -- index came from findIndex.
        const event = slots[index]!.event
        if (!isRemovable(event, systemHead)) {
          throw new SessionRewriteError(`event ${target} (${event.type}) cannot be deleted; only user, developer, assistant, tool-result, and appended non-head system messages can`, 'NOT_A_MESSAGE', target)
        }
        slots.splice(index, 1)
        renumbered = true
        break
      }
      case 'insert-user':
      case 'insert':
        insertMessage(slots, index, target, edit.kind === 'insert' ? edit.message : { role: 'user', content: edit.content }, inserted++)
        renumbered = true
        break
      case 'move':
        applyMove(slots, index, locate(edit.targetSeq), edit, systemHead)
        renumbered = true
        break
    }
  }
  if (plan.edits.length > 0) expireDeliveries(slots, earliestChange)
  const retained = renumbered ? retitle(slots) : slots
  if (renumbered) assertRenumberable(retained)
  const kept = renumber(retained)
  assertToolPairing(kept)

  const keepsInherited = inheritedEventCount > 0 && earliestChange > inheritedEventCount && throughSeq >= inheritedEventCount
  const prefix = keepsInherited ? kept : kept.map(event => event.type === 'session/end-seed' && event.data.inherited === true
    ? { ...event, data: {} }
    : event)
  const result = prefix.concat(openTurnClosers(prefix, { kind: 'interrupted' }))
  return {
    events: result,
    inheritedEventCount: keepsInherited ? inheritedEventCount : SessionLogOffset(0),
    isSeeded: keepsInherited,
  }
}

/**
 * Whether a delete or move may take `event` out of its place. The system head
 * and a system message that replaces a surface range, such as a compaction
 * rebuild, stay.
 */
function isRemovable(event: SessionEvent, systemHead: SessionSeqType | undefined): boolean {
  if (!SURFACE_TYPES.has(event.type)) return false
  return event.type !== 'system/message' || (event.surfaceOp === 'append' && event.seq !== systemHead)
}

function applyMove(
  slots: Slot[], index: number, targetIndex: number, edit: Extract<SessionEditOp, { kind: 'move' }>,
  systemHead: SessionSeqType | undefined,
): void {
  // oxlint-disable-next-line typescript/no-non-null-assertion -- both indexes came from findIndex.
  const moved = slots[index]!.event, target = slots[targetIndex]!.event
  if (!isRemovable(moved, systemHead)) {
    throw new SessionRewriteError(`event ${edit.seq} (${moved.type}) cannot be moved; only user, developer, assistant, tool-result, and appended non-head system messages can`, 'NOT_A_MESSAGE', edit.seq)
  }
  if (!SURFACE_TYPES.has(target.type) || index === targetIndex) {
    throw new SessionRewriteError(`event ${edit.targetSeq} (${target.type}) is not another message to move event ${edit.seq} next to`, 'NOT_A_MESSAGE', edit.targetSeq)
  }
  const stepOf = (event: SessionEvent): string | null =>
    event.type === 'assistant/message' || event.type === 'tool/result' ? `${event.data.turn}:${event.data.step}` : null
  const step = stepOf(moved)
  if (step !== null && stepOf(target) !== step) {
    throw new SessionRewriteError(`event ${edit.seq} (${moved.type}) can only move next to an assistant message or tool result of its own step`, 'INVALID_RESULT', edit.seq)
  }
  const slot = slots.splice(index, 1)
  const at = targetIndex > index ? targetIndex - 1 : targetIndex
  slots.splice(edit.placement === 'before' ? at : at + 1, 0, ...slot)
}

/** Turn and step boundaries open before one slot position. */
interface Position {
  readonly turn: number | null
  readonly step: number | null
  /** Last step of the open turn opened before the position; 0 before its first step. */
  readonly lastStep: number
}

function positionAt(slots: readonly Slot[], at: number): Position {
  let turn: number | null = null
  let step: number | null = null
  let lastStep = 0
  for (const { event } of slots.slice(0, at)) {
    switch (event.type) {
      case 'turn/start':
        turn = event.data.turn
        step = null
        lastStep = 0
        break
      case 'turn/end':
        turn = null
        step = null
        break
      case 'step/start':
        step = event.data.step
        lastStep = event.data.step
        break
      case 'step/end':
        step = null
        break
      // Other events do not open or close a turn or step.
      default:
        break
    }
  }
  return { turn, step, lastStep }
}

/**
 * Add one message after the slot at `index`, after any message already
 * inserted there.
 */
function insertMessage(slots: Slot[], index: number, afterSeq: SessionSeqType, message: SessionInsertMessage, ordinal: number): void {
  // oxlint-disable-next-line typescript/no-non-null-assertion -- index came from findIndex.
  const time = slots[index]!.event.time
  let at = index + 1
  while (slots[at]?.original === null) at += 1
  const id = (role: string): MessageId => brandString<MessageId>(`rewrite-${role}-${afterSeq}-${ordinal}`)
  const slot = (event: SessionEvent): Slot => ({ original: null, event })
  switch (message.role) {
    case 'user':
      slots.splice(at, 0, slot({
        type: 'user/message', seq: SessionSeq(0), time, surfaceOp: 'append',
        data: { id: id('user'), role: 'user', content: message.content, source: { kind: 'user' } },
      }))
      return
    case 'system':
      slots.splice(at, 0, slot(systemMessage(slots, at, afterSeq, time, id('system'), message.content)))
      return
    case 'tool': {
      const { turn, step } = positionAt(slots, at)
      if (turn === null || step === null) {
        throw new SessionRewriteError(`a tool result inserted after event ${afterSeq} must land inside the step of the assistant message that requests its call`, 'INVALID_RESULT', afterSeq)
      }
      slots.splice(at, 0, slot(toolResult(turn, step, time, id('tool'), message.toolCallId, message.content, message.isError)))
      return
    }
    case 'assistant':
      insertStep(slots, at, afterSeq, time, id('assistant'), message)
      return
  }
}

/** An inserted system message, numbered with the open step, else the turn's latest or first step. */
function systemMessage(
  slots: readonly Slot[], at: number, afterSeq: SessionSeqType, time: number, id: MessageId, content: readonly ContentBlock[],
): SessionEvent<'system/message'> {
  if (content.length === 0 || content.some(block => block.type !== 'text')) {
    throw new SessionRewriteError(`a system message inserted after event ${afterSeq} must hold only text blocks`, 'INVALID_RESULT', afterSeq)
  }
  const { turn, step, lastStep } = positionAt(slots, at)
  if (turn === null) {
    throw new SessionRewriteError(`a system message inserted after event ${afterSeq} must land inside a turn`, 'INVALID_RESULT', afterSeq)
  }
  const message: SystemMessage = { id, role: 'system', content, source: { kind: 'system-prompt', sections: [] } }
  return {
    type: 'system/message', seq: SessionSeq(0), time, surfaceOp: 'append',
    data: { turn, step: step ?? Math.max(lastStep, 1), message },
  }
}

function toolResult(
  turn: number, step: number, time: number, id: MessageId,
  callId: ToolCallId, content: readonly ContentBlock[], isError: boolean | undefined,
): SessionEvent<'tool/result'> {
  return {
    type: 'tool/result', seq: SessionSeq(0), time, surfaceOp: 'append',
    data: {
      turn, step,
      message: {
        id, role: 'tool', toolCallId: callId, content, source: { kind: 'tool', callId },
        ...isError === undefined ? {} : { isError },
      },
    },
  }
}

/** Open a new step for an inserted assistant message, its tool calls, and their results. */
function insertStep(
  slots: Slot[], at: number, afterSeq: SessionSeqType, time: number, id: MessageId,
  message: Extract<SessionInsertMessage, { role: 'assistant' }>,
): void {
  const position = positionAt(slots, at)
  const turn = position.turn
  if (turn === null) {
    throw new SessionRewriteError(`an assistant message inserted after event ${afterSeq} must land inside a turn`, 'INVALID_RESULT', afterSeq)
  }
  const source = modelSource(slots, at, afterSeq)
  let start = at
  if (position.step !== null) {
    const open = position.step
    while (start < slots.length) {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- start is within slots.
      const event = slots[start]!.event
      if (event.type === 'step/end' && event.data.turn === turn && event.data.step === open) break
      if (SURFACE_TYPES.has(event.type)) {
        throw new SessionRewriteError(`an assistant message inserted after event ${afterSeq} opens a new step, so it must follow the last message of step ${open}`, 'INVALID_RESULT', afterSeq)
      }
      start += 1
    }
    if (start === slots.length) slots.push({ original: null, event: { type: 'step/end', seq: SessionSeq(0), time, data: { turn, step: open } } })
    start += 1
  }
  const step = (position.step ?? position.lastStep) + 1
  shiftSteps(slots, start, turn, step)
  const calls = message.content.flatMap(block => block.type === 'tool-call' ? [block] : [])
  const results = new Map((message.results ?? []).map(result => [result.callId, result]))
  for (const callId of results.keys()) {
    if (!calls.some(call => call.id === callId)) {
      throw new SessionRewriteError(`a result inserted after event ${afterSeq} answers call "${callId}", which the inserted assistant message does not request`, 'INVALID_RESULT', afterSeq)
    }
  }
  const events: SessionEvent[] = [
    { type: 'step/start', seq: SessionSeq(0), time, data: { turn, step } },
    {
      type: 'assistant/message', seq: SessionSeq(0), time, surfaceOp: 'append',
      data: { turn, step, stream: [], message: { id, role: 'assistant', content: message.content, source } },
    },
  ]
  for (const call of calls) {
    events.push({ type: 'tool/call', seq: SessionSeq(0), time, data: { turn, step, callId: call.id, name: call.name, arguments: call.arguments } })
  }
  for (const [index, call] of calls.entries()) {
    const result = results.get(call.id)
    if (result === undefined) continue
    events.push(toolResult(turn, step, time, brandString<MessageId>(`${id}-result-${index}`), call.id, result.content, result.isError))
  }
  events.push({ type: 'step/end', seq: SessionSeq(0), time, data: { turn, step } })
  slots.splice(start, 0, ...events.map(event => ({ original: null, event })))
}

/** Renumber steps `from` and later of `turn`, at or after slot `at`, to make room for a new step `from`. */
function shiftSteps(slots: Slot[], at: number, turn: number, from: number): void {
  for (const slot of slots.slice(at)) {
    const event = slot.event
    if (event.type === 'turn/end' && event.data.turn === turn) return
    const data: object = event.data
    const step = 'step' in data ? data.step : undefined
    if (!('turn' in data) || data.turn !== turn || typeof step !== 'number' || step < from) continue
    if (!STEP_NUMBERED_TYPES.has(event.type)) {
      // Inserted slots hold only user messages and step-numbered types, so this slot is an original event.
      // oxlint-disable-next-line typescript/no-non-null-assertion -- see above.
      const seq = slot.original!
      throw new SessionRewriteError(
        `inserting a step before event ${seq} (${event.type}) would renumber a step this module cannot remap; insert after the turn's last step instead`,
        'UNMAPPABLE_REFERENCE',
        seq,
      )
    }
    slot.event = Object.assign({}, event, { data: Object.assign({}, event.data, { step: step + 1 }) })
  }
}

/**
 * The model attribution of an inserted assistant message: the nearest earlier
 * assistant message or request header, else the nearest later one.
 */
function modelSource(slots: readonly Slot[], at: number, afterSeq: SessionSeqType): ModelMessageSource {
  const nearest = [...slots.slice(0, at).reverse(), ...slots.slice(at)]
  for (const { event } of nearest) {
    if (event.type === 'assistant/message') {
      return { kind: 'model', provider: event.data.message.source.provider, model: event.data.message.source.model }
    }
    if (event.type === 'request/header') {
      return { kind: 'model', provider: event.data.header.config.provider, model: event.data.header.config.model }
    }
  }
  throw new SessionRewriteError(`no assistant message or request header names a model for an assistant message inserted after event ${afterSeq}`, 'INVALID_RESULT', afterSeq)
}

function applyReplace(
  slots: Slot[], index: number, edit: Extract<SessionEditOp, { kind: 'replace-content' }>, seq: SessionSeqType,
): void {
  // oxlint-disable-next-line typescript/no-non-null-assertion -- index came from findIndex.
  const slot = slots[index]!
  const event = slot.event
  switch (event.type) {
    case 'user/message':
      slot.event = { ...event, data: { ...event.data, content: edit.content } }
      return
    case 'developer/message':
      slot.event = { ...event, data: { ...event.data, message: { ...event.data.message, content: edit.content } } }
      return
    case 'system/message': {
      const message: SystemMessage = {
        ...event.data.message, content: edit.content, source: { kind: 'system-prompt' },
      }
      slot.event = { ...event, data: { ...event.data, message } }
      return
    }
    case 'tool/result': {
      // A successful result may not carry failure identity.
      const { error, ...data } = event.data
      const kept = (edit.isError ?? event.data.message.isError) === true ? error : undefined
      slot.event = {
        ...event,
        data: {
          ...data,
          message: { ...event.data.message, content: edit.content, ...edit.isError === undefined ? {} : { isError: edit.isError } },
          ...kept === undefined ? {} : { error: kept },
        },
      }
      return
    }
    case 'assistant/message': {
      const { usage: _usage, interrupted: _interrupted, ...rest } = event.data
      const { replayState: _replay, ...source } = event.data.message.source
      slot.event = {
        ...event,
        data: { ...rest, stream: [], message: { ...event.data.message, content: edit.content, source } },
      }
      syncToolCalls(slots, edit.content, event.data.turn, event.data.step)
      return
    }
    default:
      throw new SessionRewriteError(`event ${seq} (${event.type}) carries no editable message`, 'NOT_A_MESSAGE', seq)
  }
}

/** Keep logged `tool/call` events in the same step consistent with edited assistant tool-call blocks. */
function syncToolCalls(slots: Slot[], content: readonly ContentBlock[], turn: number, step: number): void {
  const calls = new Map<ToolCallId, { name: string; arguments: string }>()
  for (const block of content) {
    if (block.type === 'tool-call') calls.set(block.id, { name: block.name, arguments: block.arguments })
  }
  for (const slot of slots) {
    const event = slot.event
    if (event.type !== 'tool/call' || event.data.turn !== turn || event.data.step !== step) continue
    const call = calls.get(event.data.callId)
    if (call !== undefined) slot.event = { ...event, data: { ...event.data, ...call } }
  }
}

function assertRenumberable(slots: readonly Slot[]): void {
  let shifted = false
  for (const [index, slot] of slots.entries()) {
    if (slot.original !== index) shifted = true
    // Inserted slots (no original seq) are user messages, which always renumber.
    if (shifted && slot.original !== null && !RENUMBERABLE_TYPES.has(slot.event.type)) {
      throw new SessionRewriteError(
        `deleting, inserting, or moving messages before event ${slot.original} (${slot.event.type}) would move an event whose data may cite other events; edit content instead, or cut the log before it`,
        'UNMAPPABLE_REFERENCE',
        slot.original,
      )
    }
  }
}

/** `command/done.sourceEventSeq`; the commands package declares that type, so it is read through the type name. */
function citedCommandSource(event: SessionEvent): SessionSeqType | undefined {
  const type: string = event.type
  if (type !== 'command/done') return undefined
  const data: object = event.data
  return 'sourceEventSeq' in data && typeof data.sourceEventSeq === 'number' ? SessionSeq(data.sourceEventSeq) : undefined
}

/** `messageSeqs` of a title event; the title packages declare those types, so it is read through the type name. */
function titledMessages(event: SessionEvent): readonly SessionSeqType[] | undefined {
  const type: string = event.type
  if (type !== 'session/title' && type !== 'session/title-llm-request') return undefined
  const data: object = event.data
  return 'messageSeqs' in data && Array.isArray(data.messageSeqs) ? data.messageSeqs.flatMap(seq => typeof seq === 'number' ? SessionSeq(seq) : []) : undefined
}

/**
 * Make each delivery record that covers `earliestChange` or a later event stop counting: the endpoint holds the
 * content from before the edit, so the edited range is uploaded again. Readers and storage skip a record without
 * `sessionFormatVersion`.
 */
function expireDeliveries(slots: readonly Slot[], earliestChange: number): void {
  for (const slot of slots) {
    if (slot.event.type as string !== 'session-log-deepseek/delivery-accepted') continue
    const source: object = slot.event.data
    if (!('throughSeq' in source) || typeof source.throughSeq !== 'number' || source.throughSeq < earliestChange) continue
    const data = Object.fromEntries(Object.entries(source).filter(([name]) => name !== 'sessionFormatVersion'))
    slot.event = Object.assign({}, slot.event, { data })
  }
}

/**
 * Keep title citations valid: a cited message that was deleted or moved after the title event leaves its list,
 * and a title event that loses every message it cites is removed, since only a user title may cite none.
 */
function retitle(slots: readonly Slot[]): Slot[] {
  const passed = new Set<number>()
  return slots.flatMap((slot) => {
    if (slot.original !== null) passed.add(slot.original)
    const titled = titledMessages(slot.event)
    if (titled === undefined || titled.length === 0) return [slot]
    const messageSeqs = titled.filter(seq => passed.has(seq))
    if (messageSeqs.length === 0) return []
    return [{ ...slot, event: Object.assign({}, slot.event, { data: Object.assign({}, slot.event.data, { messageSeqs }) }) }]
  })
}

function renumber(slots: readonly Slot[]): SessionEvent[] {
  const map = new Map<number, SessionSeqType>()
  for (const [index, slot] of slots.entries()) {
    if (slot.original !== null) map.set(slot.original, SessionSeq(index))
  }
  const remap = (seq: SessionSeqType, at: number): SessionSeqType => {
    const next = map.get(seq)
    if (next === undefined) {
      throw new SessionRewriteError(`event at new position ${at} cites deleted event ${seq}`, 'UNMAPPABLE_REFERENCE', seq)
    }
    return next
  }
  return slots.map((slot, index) => {
    let event: SessionEvent = { ...slot.event, seq: SessionSeq(index) }
    const titled = titledMessages(event)
    if (titled !== undefined) {
      const messageSeqs = titled.map(seq => remap(seq, index)).sort((a, b) => a - b)
      event = Object.assign({}, event, { data: Object.assign({}, event.data, { messageSeqs }) })
    }
    if (slot.original === index) return event
    if (event.surfaceOp !== undefined && event.surfaceOp !== 'append') {
      event = { ...event, surfaceOp: { op: 'replace', startSeq: remap(event.surfaceOp.startSeq, index), endSeq: remap(event.surfaceOp.endSeq, index) } }
    }
    if (event.sourceEventSeqs !== undefined) {
      event = { ...event, sourceEventSeqs: event.sourceEventSeqs.map(seq => remap(seq, index)) }
    }
    if (event.type === 'developer/message' && event.data.headerSeq !== undefined) {
      event = { ...event, data: { ...event.data, headerSeq: remap(event.data.headerSeq, index) } }
    }
    const sourceEventSeq = citedCommandSource(event)
    if (sourceEventSeq !== undefined) {
      // Object.assign keeps the event's own type, which `command/done` extends from outside this package.
      event = Object.assign({}, event, { data: Object.assign({}, event.data, { sourceEventSeq: remap(sourceEventSeq, index) }) })
    }
    return event
  })
}

/**
 * Every tool result answers an earlier assistant tool-call of the same step,
 * and every closed step answers all of its calls. The open tail step is left
 * to the restart closers.
 */
function assertToolPairing(events: readonly SessionEvent[]): void {
  const pending = new Map<ToolCallId, SessionSeqType>()
  for (const event of events) {
    switch (event.type) {
      case 'assistant/message':
        for (const block of event.data.message.content) {
          if (block.type === 'tool-call') pending.set(block.id, event.seq)
        }
        break
      case 'tool/result': {
        const callId = event.data.message.toolCallId
        if (event.surfaceOp === 'append' && !pending.delete(callId)) {
          throw new SessionRewriteError(`tool result ${event.seq} answers call "${callId}", which no earlier assistant message in its step requests`, 'INVALID_RESULT', event.seq)
        }
        break
      }
      case 'user/message':
        if (pending.size > 0) {
          throw new SessionRewriteError(`user message ${event.seq} sits between a tool call and its result`, 'INVALID_RESULT', event.seq)
        }
        break
      case 'step/end':
      case 'turn/end':
        for (const [callId, seq] of pending) {
          throw new SessionRewriteError(`tool call "${callId}" requested by event ${seq} has no result before its step closed`, 'INVALID_RESULT', seq)
        }
        break
      case 'turn/start':
        pending.clear()
        break
      // Other events do not request or answer tool calls.
      default:
        break
    }
  }
}
