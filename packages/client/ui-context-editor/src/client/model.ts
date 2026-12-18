/**
 * Context editor model shared by the Context view and Chat editing: the
 * editable messages of one `session.context` snapshot, the changes staged
 * against their seqs, and the `session.rewrite` edits those changes produce.
 * Every value is JSON-compatible store data.
 */

import type {
  SessionContextMessage, SessionContextValue, SessionEdit, SessionEditBlock,
} from '@deepseek-ai/dsh-api-session-controller/types'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'

/**
 * One content block as the editor shows it. `index` is the block's position in
 * the logged message, so a reordered `other` block is still kept by its
 * original position.
 */
export type EditBlock =
  | { readonly kind: 'text' | 'reasoning'; readonly index: number; readonly text: string }
  | { readonly kind: 'tool-call'; readonly index: number; readonly id: string; readonly name: string; readonly arguments: string }
  /** Image, file, or any other block: shown by type and kept unchanged. */
  | { readonly kind: 'other'; readonly index: number; readonly type: string; readonly value: JsonValue }

/** One model-history message the editor can address, with its parsed blocks. */
export interface EditMessage extends SessionContextMessage {
  readonly blocks: readonly EditBlock[]
}

/** Model-history messages of one snapshot, in model order, with lookups. */
export interface EditSnapshot {
  /** The context read the snapshot indexes. */
  readonly value: SessionContextValue
  /** Last seq the snapshot read; the rewrite's expected cursor. */
  readonly cursor: number
  readonly messages: readonly EditMessage[]
  readonly bySeq: Readonly<Record<number, EditMessage>>
  /** Seq of the assistant message that requested each tool call. */
  readonly callOwner: Readonly<Record<string, number>>
  /** Seq of the tool message that answers each tool call. */
  readonly callResult: Readonly<Record<string, number>>
  /** Seq of the first system message, which carries the system prompt; absent when the snapshot has none. */
  readonly systemHead?: number
}

/** Kinds of message an insert adds. A tool call is an assistant message with one call and its result. */
export type InsertKind = 'system' | 'user' | 'assistant' | 'tool-call' | 'tool-result'

/** Insert kinds in menu order. */
export const INSERT_KINDS: readonly InsertKind[] = ['system', 'user', 'assistant', 'tool-call', 'tool-result']

/** The fields of one message being inserted. */
export type InsertDraft =
  | { readonly kind: 'system' | 'user'; readonly text: string }
  | { readonly kind: 'assistant'; readonly text: string; readonly reasoning: string }
  | {
    readonly kind: 'tool-call'
    readonly id: string
    readonly name: string
    readonly arguments: string
    readonly result: string
    readonly isError: boolean
  }
  | { readonly kind: 'tool-result'; readonly toolCallId: string; readonly text: string; readonly isError: boolean }

/** One staged insert; `key` names it within the draft. */
export interface StagedInsert {
  readonly key: number
  readonly afterSeq: number
  readonly message: InsertDraft
}

/** One staged move, applied in staging order like the Host applies `move` edits. */
export interface StagedMove {
  readonly seq: number
  readonly targetSeq: number
  readonly placement: 'before' | 'after'
}

/** Changes staged against one snapshot, keyed by its seqs. */
export interface EditDraft {
  /** Replacement blocks by message seq. */
  readonly replaced: Readonly<Record<number, readonly EditBlock[]>>
  /** Deleted message seqs, in staging order. */
  readonly deleted: readonly number[]
  readonly moved: readonly StagedMove[]
  readonly inserted: readonly StagedInsert[]
}

/** A draft with nothing staged. */
export const EMPTY_DRAFT: EditDraft = { replaced: {}, deleted: [], moved: [], inserted: [] }

function isRecord(value: JsonValue): value is { readonly [key: string]: JsonValue } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringField(value: { readonly [key: string]: JsonValue }, key: string): string | undefined {
  const field = value[key]
  return typeof field === 'string' ? field : undefined
}

/**
 * Parse the wire content of one context message. A value that is not a block
 * object becomes an `other` block, so a newer Host block type is kept on edit.
 * @param content - the `content` field of one context message.
 * @returns the blocks in logged order.
 */
export function parseEditBlocks(content: JsonValue): EditBlock[] {
  if (!Array.isArray(content)) return [{ kind: 'other', index: 0, type: 'content', value: content }]
  return content.map((block, index): EditBlock => {
    if (!isRecord(block)) return { kind: 'other', index, type: 'unknown', value: block }
    const type = stringField(block, 'type') ?? 'unknown'
    const text = stringField(block, 'text')
    if ((type === 'text' || type === 'reasoning') && text !== undefined) return { kind: type, index, text }
    const id = stringField(block, 'id')
    const name = stringField(block, 'name')
    const args = stringField(block, 'arguments')
    if (type === 'tool-call' && id !== undefined && name !== undefined && args !== undefined) {
      return { kind: 'tool-call', index, id, name, arguments: args }
    }
    return { kind: 'other', index, type, value: block }
  })
}

/**
 * Index one context snapshot for editing.
 * @param value - the `session.context` result.
 * @returns the editable messages and their tool-call links.
 */
export function editSnapshot(value: SessionContextValue): EditSnapshot {
  const messages = value.messages.map((message): EditMessage => ({ ...message, blocks: parseEditBlocks(message.content) }))
  const bySeq: Record<number, EditMessage> = {}
  const callOwner: Record<string, number> = {}
  const callResult: Record<string, number> = {}
  for (const message of messages) {
    bySeq[message.seq] = message
    if (message.toolCallId !== undefined) callResult[message.toolCallId] = message.seq
    for (const block of message.blocks) {
      if (block.kind === 'tool-call') callOwner[block.id] = message.seq
    }
  }
  const systemHead = messages.find(message => message.role === 'system')?.seq
  return { value, cursor: value.cursor, messages, bySeq, callOwner, callResult, ...systemHead === undefined ? {} : { systemHead } }
}

/**
 * Plain text of blocks for previews and comparisons.
 * @param blocks - parsed message blocks.
 * @returns the blocks' text joined by newlines, with other blocks named by type.
 */
export function blocksText(blocks: readonly EditBlock[]): string {
  return blocks.map((block) => {
    switch (block.kind) {
      case 'text':
      case 'reasoning':
        return block.text
      case 'tool-call':
        return `${block.name}(${block.arguments})`
      case 'other':
        return `[${block.type}]`
    }
  }).join('\n')
}

/**
 * The staged or logged blocks of one message.
 * @param snapshot - the snapshot the draft addresses.
 * @param draft - staged changes.
 * @param seq - the addressed message.
 * @returns the staged replacement, else the logged blocks, else none.
 */
export function currentBlocks(snapshot: EditSnapshot, draft: EditDraft, seq: number): readonly EditBlock[] {
  /* v8 ignore next -- callers address snapshot seqs; a missing seq has no blocks. */
  return draft.replaced[seq] ?? snapshot.bySeq[seq]?.blocks ?? []
}

/**
 * Count the staged changes.
 * @param draft - staged changes.
 * @returns the number of messages the draft replaces, deletes, or moves, plus its inserts.
 */
export function draftSize(draft: EditDraft): number {
  const changed = new Set([...Object.keys(draft.replaced).map(Number), ...draft.deleted, ...draft.moved.map(move => move.seq)])
  return changed.size + draft.inserted.length
}

/**
 * Whether a message can be moved, deleted, or selected. The system prompt, the
 * snapshot's first system message, is re-derived every step, so it stays in place.
 * @param snapshot - the snapshot the message belongs to.
 * @param message - the addressed message.
 * @returns true for user, developer, assistant, tool, and later system messages.
 */
export function isMovable(snapshot: EditSnapshot, message: SessionContextMessage): boolean {
  return message.role !== 'system' || message.seq !== snapshot.systemHead
}

/**
 * Seqs in model order after the staged moves, applied in staging order.
 * @param snapshot - the snapshot the draft addresses.
 * @param draft - staged changes.
 * @returns every snapshot seq in previewed order.
 */
export function previewOrder(snapshot: EditSnapshot, draft: EditDraft): number[] {
  const order = snapshot.messages.map(message => message.seq)
  for (const move of draft.moved) {
    const from = order.indexOf(move.seq)
    if (from < 0 || !order.includes(move.targetSeq)) continue
    order.splice(from, 1)
    const at = order.indexOf(move.targetSeq)
    order.splice(move.placement === 'before' ? at : at + 1, 0, move.seq)
  }
  return order
}

/** Roles an assistant or tool message may move next to; the Host also requires the same step. */
const STEP_ROLES: ReadonlySet<SessionContextMessage['role']> = new Set(['assistant', 'tool'])

/**
 * Whether the Host can accept moving `seqs` next to `targetSeq`: an assistant
 * or tool message stays among the assistant and tool messages around it.
 * @param snapshot - the snapshot the draft addresses.
 * @param draft - staged changes.
 * @param seqs - the moved messages.
 * @param targetSeq - the message they land next to.
 * @returns false when the move would cross a user, developer, or system message for a step-bound message.
 */
export function canMoveTo(snapshot: EditSnapshot, draft: EditDraft, seqs: readonly number[], targetSeq: number): boolean {
  const target = snapshot.bySeq[targetSeq]
  if (target === undefined || !isMovable(snapshot, target) || seqs.includes(targetSeq) || draft.deleted.includes(targetSeq)) return false
  const moved = seqs.map(seq => snapshot.bySeq[seq])
  if (moved.some(message => message === undefined || !isMovable(snapshot, message))) return false
  if (!moved.some(message => message !== undefined && STEP_ROLES.has(message.role))) return true
  const order = previewOrder(snapshot, draft)
  const positions = [...seqs, targetSeq].map(seq => order.indexOf(seq))
  const between = order.slice(Math.min(...positions), Math.max(...positions) + 1)
  /* v8 ignore next -- previewOrder yields only snapshot seqs. */
  return between.every(seq => STEP_ROLES.has(snapshot.bySeq[seq]?.role ?? 'system'))
}

/**
 * Stage moving messages, in their previewed order, before or after another
 * message: the first lands next to the target and each later one after the
 * one before it.
 * @param snapshot - the snapshot the draft addresses.
 * @param draft - staged changes.
 * @param seqs - the moved messages.
 * @param targetSeq - the message they land next to.
 * @param placement - which side of the target.
 * @returns the new draft; unchanged when the Host would refuse the move.
 */
export function stageMoveTo(
  snapshot: EditSnapshot, draft: EditDraft, seqs: readonly number[], targetSeq: number, placement: 'before' | 'after',
): EditDraft {
  if (seqs.length === 0 || !canMoveTo(snapshot, draft, seqs, targetSeq)) return draft
  const order = previewOrder(snapshot, draft)
  const ordered = [...seqs].sort((left, right) => order.indexOf(left) - order.indexOf(right))
  const moves = ordered.map((seq, index): StagedMove => index === 0
    ? { seq, targetSeq, placement }
    // oxlint-disable-next-line typescript/no-non-null-assertion -- index > 0 has a predecessor.
    : { seq, targetSeq: ordered[index - 1]!, placement: 'after' })
  return { ...draft, moved: [...draft.moved, ...moves] }
}

/**
 * Stage moving messages one place earlier or later than their previewed
 * position, past the nearest unselected movable message.
 * @param snapshot - the snapshot the draft addresses.
 * @param draft - staged changes.
 * @param seqs - the moved messages.
 * @param delta - -1 for earlier, 1 for later.
 * @returns the new draft; unchanged at either end or when the Host would refuse the move.
 */
export function stageShift(snapshot: EditSnapshot, draft: EditDraft, seqs: readonly number[], delta: -1 | 1): EditDraft {
  const target = shiftTarget(snapshot, draft, seqs, delta)
  return target === undefined ? draft : stageMoveTo(snapshot, draft, seqs, target, delta < 0 ? 'before' : 'after')
}

/**
 * The message a shift moves past.
 * @param snapshot - the snapshot the draft addresses.
 * @param draft - staged changes.
 * @param seqs - the moved messages.
 * @param delta - -1 for earlier, 1 for later.
 * @returns the target seq, or `undefined` when none is reachable.
 */
export function shiftTarget(snapshot: EditSnapshot, draft: EditDraft, seqs: readonly number[], delta: -1 | 1): number | undefined {
  if (seqs.length === 0) return undefined
  const order = previewOrder(snapshot, draft)
  const positions = seqs.map(seq => order.indexOf(seq))
  const candidates = delta < 0
    ? order.slice(0, Math.min(...positions)).reverse()
    : order.slice(Math.max(...positions) + 1)
  const target = candidates.find((seq) => {
    const message = snapshot.bySeq[seq]
    return message !== undefined && isMovable(snapshot, message) && !draft.deleted.includes(seq)
  })
  return target !== undefined && canMoveTo(snapshot, draft, seqs, target) ? target : undefined
}

/**
 * Seqs of the logged tool results that answer the tool calls of the given
 * messages and are not already among them or deleted.
 * @param snapshot - the snapshot the draft addresses.
 * @param draft - staged changes.
 * @param seqs - the messages whose calls are checked.
 * @returns the answering result seqs.
 */
export function callResults(snapshot: EditSnapshot, draft: EditDraft, seqs: readonly number[]): number[] {
  const results = seqs.flatMap(seq => currentBlocks(snapshot, draft, seq).flatMap((block) => {
    const result = block.kind === 'tool-call' ? snapshot.callResult[block.id] : undefined
    return result === undefined || seqs.includes(result) || draft.deleted.includes(result) ? [] : [result]
  }))
  return [...new Set(results)]
}

function withDeleted(deleted: readonly number[], seqs: readonly number[]): number[] {
  return [...new Set([...deleted, ...seqs])]
}

/**
 * Stage deleting messages.
 * @param snapshot - the snapshot the draft addresses.
 * @param draft - staged changes.
 * @param seqs - the deleted messages; the system prompt is skipped.
 * @param withResults - also delete the tool results that answer their calls.
 * @returns the new draft.
 */
export function stageDelete(snapshot: EditSnapshot, draft: EditDraft, seqs: readonly number[], withResults: boolean): EditDraft {
  const deletable = seqs.filter((seq) => {
    const message = snapshot.bySeq[seq]
    return message !== undefined && isMovable(snapshot, message)
  })
  const results = withResults ? callResults(snapshot, draft, deletable) : []
  return { ...draft, deleted: withDeleted(draft.deleted, [...deletable, ...results]) }
}

/**
 * Stage deleting one tool call: its block leaves the requesting assistant
 * message, which is deleted whole once it has no blocks left.
 * @param snapshot - the snapshot the draft addresses.
 * @param draft - staged changes.
 * @param callId - the deleted call.
 * @param withResult - also delete the result that answers it.
 * @returns the new draft.
 */
export function stageDeleteCall(snapshot: EditSnapshot, draft: EditDraft, callId: string, withResult: boolean): EditDraft {
  const owner = snapshot.callOwner[callId]
  if (owner === undefined) return draft
  const result = snapshot.callResult[callId]
  const results = withResult && result !== undefined ? [result] : []
  const blocks = currentBlocks(snapshot, draft, owner).filter(block => block.kind !== 'tool-call' || block.id !== callId)
  if (blocks.length === 0) return { ...draft, deleted: withDeleted(draft.deleted, [owner, ...results]) }
  return { ...draft, replaced: { ...draft.replaced, [owner]: blocks }, deleted: withDeleted(draft.deleted, results) }
}

/**
 * Stage an edited message's blocks; unchanged blocks stage nothing.
 * @param snapshot - the snapshot the draft addresses.
 * @param draft - staged changes.
 * @param seq - the edited message.
 * @param blocks - its edited blocks.
 * @returns the new draft.
 */
export function stageBlocks(snapshot: EditSnapshot, draft: EditDraft, seq: number, blocks: readonly EditBlock[]): EditDraft {
  // Comparing serialized blocks stages only content or block order that changed.
  if (JSON.stringify(blocks) === JSON.stringify(currentBlocks(snapshot, draft, seq))) return draft
  return { ...draft, replaced: { ...draft.replaced, [seq]: blocks } }
}

/**
 * Stage a message insert after another message, after the inserts already staged there.
 * @param draft - staged changes.
 * @param afterSeq - the message it follows.
 * @param message - the inserted fields.
 * @returns the new draft.
 */
export function stageInsert(draft: EditDraft, afterSeq: number, message: InsertDraft): EditDraft {
  const key = draft.inserted.reduce((max, insert) => Math.max(max, insert.key), 0) + 1
  return { ...draft, inserted: [...draft.inserted, { key, afterSeq, message }] }
}

/**
 * Drop one staged insert.
 * @param draft - staged changes.
 * @param key - the insert's key.
 * @returns the new draft.
 */
export function removeInsert(draft: EditDraft, key: number): EditDraft {
  return { ...draft, inserted: draft.inserted.filter(insert => insert.key !== key) }
}

/**
 * Remove every staged change of the given messages, including moves that land next to them.
 * @param draft - staged changes.
 * @param seqs - the restored messages.
 * @returns the new draft.
 */
export function restoreMessages(draft: EditDraft, seqs: readonly number[]): EditDraft {
  const restored = new Set(seqs)
  return {
    replaced: Object.fromEntries(Object.entries(draft.replaced).filter(([seq]) => !restored.has(Number(seq)))),
    deleted: draft.deleted.filter(seq => !restored.has(seq)),
    moved: draft.moved.filter(move => !restored.has(move.seq) && !restored.has(move.targetSeq)),
    inserted: draft.inserted,
  }
}

/**
 * Restrict a draft to the messages kept by a cut at `throughSeq`.
 * @param draft - staged changes.
 * @param throughSeq - inclusive seq of the last kept event.
 * @returns the staged changes at or before the cut.
 */
export function draftThrough(draft: EditDraft, throughSeq: number): EditDraft {
  return {
    replaced: Object.fromEntries(Object.entries(draft.replaced).filter(([seq]) => Number(seq) <= throughSeq)),
    deleted: draft.deleted.filter(seq => seq <= throughSeq),
    moved: draft.moved.filter(move => move.seq <= throughSeq && move.targetSeq <= throughSeq),
    inserted: draft.inserted.filter(insert => insert.afterSeq <= throughSeq),
  }
}

/**
 * A fresh id for an inserted tool call.
 * @returns an id unlikely to collide with provider-issued ids.
 */
export function newCallId(): string {
  return `call_edit_${randomUUID().replaceAll('-', '').slice(0, 16)}`
}

/**
 * An empty insert of one kind.
 * @param kind - the inserted kind.
 * @param toolCallId - the call a tool result answers, when one is suggested.
 * @returns the blank fields.
 */
export function blankInsert(kind: InsertKind, toolCallId = ''): InsertDraft {
  switch (kind) {
    case 'system':
    case 'user':
      return { kind, text: '' }
    case 'assistant': return { kind, text: '', reasoning: '' }
    case 'tool-call': return { kind, id: newCallId(), name: '', arguments: '{}', result: '', isError: false }
    case 'tool-result': return { kind, toolCallId, text: '', isError: false }
  }
}

/**
 * Whether an insert carries what the Host needs.
 * @param message - the inserted fields.
 * @returns false for empty text or a call without a tool name or call id.
 */
export function insertIsComplete(message: InsertDraft): boolean {
  switch (message.kind) {
    case 'system':
    case 'user':
      return message.text.trim() !== ''
    case 'assistant': return message.text.trim() !== '' || message.reasoning.trim() !== ''
    case 'tool-call': return message.name.trim() !== '' && message.id !== ''
    case 'tool-result': return message.toolCallId !== ''
  }
}

/**
 * Plain text of an insert for previews.
 * @param message - the inserted fields.
 * @returns its text.
 */
export function insertText(message: InsertDraft): string {
  switch (message.kind) {
    case 'system':
    case 'user':
      return message.text
    case 'assistant': return [message.reasoning, message.text].filter(text => text !== '').join('\n')
    case 'tool-call': return `${message.name}(${message.arguments})\n→ ${message.result}`
    case 'tool-result': return message.text
  }
}

const text = (value: string): SessionEditBlock[] => [{ type: 'text', text: value }]

/**
 * The rewrite edit of one staged insert.
 * @param insert - the staged insert.
 * @returns its `insert` edit.
 */
export function insertEdit(insert: StagedInsert): SessionEdit {
  const { afterSeq, message } = insert
  switch (message.kind) {
    case 'system':
    case 'user':
      return { kind: 'insert', afterSeq, message: { role: message.kind, content: text(message.text) } }
    case 'assistant':
      return {
        kind: 'insert', afterSeq,
        message: {
          role: 'assistant',
          content: [
            ...message.reasoning === '' ? [] : [{ type: 'reasoning' as const, text: message.reasoning }],
            ...message.text === '' ? [] : text(message.text),
          ],
        },
      }
    case 'tool-call':
      return {
        kind: 'insert', afterSeq,
        message: {
          role: 'assistant',
          content: [{ type: 'tool-call', id: message.id, name: message.name, arguments: message.arguments }],
          results: [{ callId: message.id, content: text(message.result), isError: message.isError }],
        },
      }
    case 'tool-result':
      return {
        kind: 'insert', afterSeq,
        message: { role: 'tool', toolCallId: message.toolCallId, content: text(message.text), isError: message.isError },
      }
  }
}

function toEditBlocks(blocks: readonly EditBlock[]): SessionEditBlock[] {
  return blocks.map((block): SessionEditBlock => {
    switch (block.kind) {
      case 'text':
      case 'reasoning':
        return { type: block.kind, text: block.text }
      case 'tool-call':
        return { type: 'tool-call', id: block.id, name: block.name, arguments: block.arguments }
      case 'other':
        return { type: 'keep', index: block.index }
    }
  })
}

/**
 * Turn a draft into rewrite edits: content replacements, inserts, moves, then
 * deletions, all addressed by the snapshot's seqs. Inserts precede deletions
 * so an insert after a deleted message still finds its anchor. Changes to
 * deleted messages and moves next to deleted messages are dropped.
 * @param draft - staged changes.
 * @returns the edits in application order.
 */
export function draftEdits(draft: EditDraft): SessionEdit[] {
  const deleted = new Set(draft.deleted)
  const edits: SessionEdit[] = []
  for (const [key, blocks] of Object.entries(draft.replaced)) {
    const seq = Number(key)
    if (!deleted.has(seq)) edits.push({ kind: 'replace-content', seq, content: toEditBlocks(blocks) })
  }
  for (const insert of draft.inserted) edits.push(insertEdit(insert))
  for (const move of draft.moved) {
    if (!deleted.has(move.seq) && !deleted.has(move.targetSeq)) edits.push({ kind: 'move', ...move })
  }
  for (const seq of draft.deleted) edits.push({ kind: 'delete', seq })
  return edits
}

/**
 * Tool calls a tool-result insert can answer: calls whose result is absent or
 * staged for deletion, then every other call.
 * @param snapshot - the snapshot the draft addresses.
 * @param draft - staged changes.
 * @returns call ids with their tool names, unanswered calls first.
 */
export function answerableCalls(
  snapshot: EditSnapshot, draft: EditDraft,
): { readonly id: string; readonly name: string; readonly open: boolean }[] {
  const calls = snapshot.messages.flatMap(message => currentBlocks(snapshot, draft, message.seq)
    .flatMap(block => block.kind === 'tool-call' ? [block] : []))
  const open = (id: string): boolean => {
    const result = snapshot.callResult[id]
    return result === undefined || draft.deleted.includes(result)
  }
  return [
    ...calls.filter(call => open(call.id)).map(call => ({ id: call.id, name: call.name, open: true })),
    ...calls.filter(call => !open(call.id)).map(call => ({ id: call.id, name: call.name, open: false })),
  ]
}

/** Lines a collapsed message block shows before offering the rest. */
const PREVIEW_LINES = 12
/** Characters a collapsed message block shows, for long text with few line breaks. */
const PREVIEW_CHARS = 1200

/**
 * The collapsed form of one long text block.
 * @param text - the block's full text.
 * @returns the leading lines and characters a collapsed row shows, or `undefined` when the text fits whole.
 */
export function previewText(text: string): string | undefined {
  const lines = text.split('\n')
  const head = lines.length > PREVIEW_LINES ? lines.slice(0, PREVIEW_LINES).join('\n') : text
  const preview = head.length > PREVIEW_CHARS ? head.slice(0, PREVIEW_CHARS) : head
  return preview === text ? undefined : `${preview.trimEnd()}…`
}
