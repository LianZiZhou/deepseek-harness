/**
 * Chat inline-edit model: the editable messages of one `session.context`
 * snapshot, the changes staged against their seqs, and the `session.rewrite`
 * edits those changes produce. Every value is JSON-compatible store data.
 */

import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type {
  SessionContextMessage, SessionContextValue, SessionEdit, SessionEditBlock, SessionRewriteValue,
} from '@deepseek-ai/dsh-api-session-controller/types'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'

/**
 * One content block as the inline editor shows it. `index` is the block's
 * position in the logged message, so a reordered `other` block is still kept
 * by its original position.
 */
export type EditBlock =
  | { readonly kind: 'text' | 'reasoning'; readonly index: number; readonly text: string }
  | { readonly kind: 'tool-call'; readonly index: number; readonly id: string; readonly name: string; readonly arguments: string }
  /** Image, file, or any other block: shown by type and kept unchanged. */
  | { readonly kind: 'other'; readonly index: number; readonly type: string }

/** One model-history message the inline editor can address. */
export interface EditMessage {
  readonly seq: number
  readonly role: SessionContextMessage['role']
  readonly blocks: readonly EditBlock[]
  /** Call a tool message answers. */
  readonly toolCallId?: string
}

/** Model-history messages of one snapshot, in model order, with lookups. */
export interface EditSnapshot {
  /** Last seq the snapshot read; the rewrite's expected cursor. */
  readonly cursor: number
  readonly messages: readonly EditMessage[]
  readonly bySeq: Readonly<Record<number, EditMessage>>
  /** Seq of the assistant message that requested each tool call. */
  readonly callOwner: Readonly<Record<string, number>>
  /** Seq of the tool message that answers each tool call. */
  readonly callResult: Readonly<Record<string, number>>
}

/** Changes staged against one snapshot, keyed by its seqs. */
export interface EditDraft {
  /** Replacement blocks by message seq. */
  readonly replaced: Readonly<Record<number, readonly EditBlock[]>>
  /** Deleted message seqs, in staging order. */
  readonly deleted: readonly number[]
  /**
   * Staged message moves by seq: a negative offset places the message before
   * the offset-th earlier movable message, a positive one after the
   * offset-th later one.
   */
  readonly moved: Readonly<Record<number, number>>
}

/** The open block editor: the row that opened it and the draft blocks of each message it edits. */
export interface InlineEditing {
  /** Flow key of the Chat row that shows the editor. */
  readonly key: string
  /** Edited messages in display order. */
  readonly messages: readonly { readonly seq: number; readonly blocks: readonly EditBlock[] }[]
}

/** Per-Session inline-edit view state. */
export interface InlineEditState {
  readonly enabled: boolean
  /** Snapshot staged changes address; null until the first load after enabling. */
  readonly snapshot: EditSnapshot | null
  /** Last load or Host refusal message. */
  readonly error: string | null
  readonly draft: EditDraft
  readonly editing: InlineEditing | null
  /** The apply confirmation is open. */
  readonly confirming: boolean
  /** A rewrite is in flight. */
  readonly busy: boolean
}

/** Rewrite request fields the view supplies; the Session id is bound by the registration. */
export interface InlineEditRewrite {
  readonly expectedCursor: number
  readonly throughSeq: number
  readonly edits: readonly SessionEdit[]
  readonly interrupt?: boolean
}

/** Session-bound Remote operations the Chat registration injects. */
export interface InlineEditRemote {
  /** Read the current model context. */
  load: () => Promise<RemoteResult<SessionContextValue>>
  /** Rewrite the Session log in place. */
  rewrite: (request: InlineEditRewrite) => Promise<RemoteResult<SessionRewriteValue>>
}

/** A draft with nothing staged. */
export const EMPTY_EDIT_DRAFT: EditDraft = { replaced: {}, deleted: [], moved: {} }

/** Inline-edit state with edit mode off. */
export const INLINE_EDIT_OFF: InlineEditState = {
  enabled: false, snapshot: null, error: null, draft: EMPTY_EDIT_DRAFT, editing: null, confirming: false, busy: false,
}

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
  if (!Array.isArray(content)) return [{ kind: 'other', index: 0, type: 'content' }]
  return content.map((block, index): EditBlock => {
    if (!isRecord(block)) return { kind: 'other', index, type: 'unknown' }
    const type = stringField(block, 'type') ?? 'unknown'
    const text = stringField(block, 'text')
    if ((type === 'text' || type === 'reasoning') && text !== undefined) return { kind: type, index, text }
    const id = stringField(block, 'id')
    const name = stringField(block, 'name')
    const args = stringField(block, 'arguments')
    if (type === 'tool-call' && id !== undefined && name !== undefined && args !== undefined) {
      return { kind: 'tool-call', index, id, name, arguments: args }
    }
    return { kind: 'other', index, type }
  })
}

/**
 * Index one context snapshot for inline editing.
 * @param value - the `session.context` result.
 * @returns the editable messages and their tool-call links.
 */
export function editSnapshot(value: SessionContextValue): EditSnapshot {
  const messages = value.messages.map((message): EditMessage => ({
    seq: message.seq,
    role: message.role,
    blocks: parseEditBlocks(message.content),
    ...message.toolCallId === undefined ? {} : { toolCallId: message.toolCallId },
  }))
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
  return { cursor: value.cursor, messages, bySeq, callOwner, callResult }
}

/**
 * The staged or logged blocks of one message.
 * @param snapshot - the snapshot the draft addresses.
 * @param draft - staged changes.
 * @param seq - the addressed message.
 * @returns the staged replacement, else the logged blocks, else none.
 */
export function currentBlocks(snapshot: EditSnapshot, draft: EditDraft, seq: number): readonly EditBlock[] {
  return draft.replaced[seq] ?? snapshot.bySeq[seq]?.blocks ?? []
}

/**
 * Count the staged message changes.
 * @param draft - staged changes.
 * @returns the number of messages the draft replaces, deletes, or moves.
 */
export function draftSize(draft: EditDraft): number {
  return new Set([...Object.keys(draft.replaced).map(Number), ...draft.deleted, ...Object.keys(draft.moved).map(Number)]).size
}

/**
 * Whether a message can be moved or deleted. The system prompt is re-derived
 * every step, so it stays in place.
 * @param message - the addressed message.
 * @returns true for user, developer, assistant, and tool messages.
 */
export function isMovable(message: EditMessage): boolean {
  return message.role !== 'system'
}

/** Roles an assistant or tool message may move next to; the Host also requires the same step. */
const STEP_ROLES: ReadonlySet<EditMessage['role']> = new Set(['assistant', 'tool'])

/**
 * Resolve a move offset against the snapshot's model order.
 * @param snapshot - the snapshot the draft addresses.
 * @param seq - the moved message.
 * @param offset - nonzero staged offset.
 * @returns the target message and placement, or `undefined` when no message lies that far away or the move
 *   would cross a role the Host refuses.
 */
export function moveTarget(
  snapshot: EditSnapshot, seq: number, offset: number,
): { readonly targetSeq: number; readonly placement: 'before' | 'after' } | undefined {
  const moved = snapshot.bySeq[seq]
  if (moved === undefined || offset === 0) return undefined
  const movable = snapshot.messages.filter(isMovable)
  const own = movable.findIndex(message => message.seq === seq)
  const others = movable.filter(message => message.seq !== seq)
  // Without the moved message, `own` is the index of the first later message.
  const target = offset < 0 ? others[own + offset] : others[own + offset - 1]
  if (target === undefined) return undefined
  const crossed = offset < 0 ? others.slice(own + offset, own) : others.slice(own, own + offset)
  if (STEP_ROLES.has(moved.role) && crossed.some(message => !STEP_ROLES.has(message.role))) return undefined
  return { targetSeq: target.seq, placement: offset < 0 ? 'before' : 'after' }
}

function withDeleted(deleted: readonly number[], ...seqs: readonly number[]): number[] {
  return [...new Set([...deleted, ...seqs])]
}

/**
 * Stage deleting a message. Deleting an assistant message also deletes the
 * tool results that answer its calls, because a result cannot outlive its call.
 * @param snapshot - the snapshot the draft addresses.
 * @param draft - staged changes.
 * @param seq - the deleted message.
 * @returns the new draft.
 */
export function stageDelete(snapshot: EditSnapshot, draft: EditDraft, seq: number): EditDraft {
  const results = currentBlocks(snapshot, draft, seq).flatMap((block) => {
    const result = block.kind === 'tool-call' ? snapshot.callResult[block.id] : undefined
    return result === undefined ? [] : [result]
  })
  return { ...draft, deleted: withDeleted(draft.deleted, seq, ...results) }
}

/**
 * Stage deleting one tool call: its block leaves the requesting assistant
 * message and its result is deleted. An assistant message left without
 * blocks is deleted whole.
 * @param snapshot - the snapshot the draft addresses.
 * @param draft - staged changes.
 * @param callId - the deleted call.
 * @returns the new draft.
 */
export function stageDeleteCall(snapshot: EditSnapshot, draft: EditDraft, callId: string): EditDraft {
  const owner = snapshot.callOwner[callId]
  if (owner === undefined) return draft
  const blocks = currentBlocks(snapshot, draft, owner).filter(block => block.kind !== 'tool-call' || block.id !== callId)
  if (blocks.length === 0) return stageDelete(snapshot, draft, owner)
  const result = snapshot.callResult[callId]
  return {
    ...draft,
    replaced: { ...draft.replaced, [owner]: blocks },
    deleted: result === undefined ? draft.deleted : withDeleted(draft.deleted, result),
  }
}

/**
 * Stage a move one step earlier or later than the message's staged position.
 * @param snapshot - the snapshot the draft addresses.
 * @param draft - staged changes.
 * @param seq - the moved message.
 * @param delta - -1 for earlier, 1 for later.
 * @returns the new draft; unchanged when no message the Host accepts lies there.
 */
export function stageMove(snapshot: EditSnapshot, draft: EditDraft, seq: number, delta: -1 | 1): EditDraft {
  const offset = (draft.moved[seq] ?? 0) + delta
  const { [seq]: _previous, ...moved } = draft.moved
  if (offset === 0) return { ...draft, moved }
  if (moveTarget(snapshot, seq, offset) === undefined) return draft
  return { ...draft, moved: { ...moved, [seq]: offset } }
}

/**
 * Remove every staged change of the given messages.
 * @param draft - staged changes.
 * @param seqs - the restored messages.
 * @returns the new draft.
 */
export function restoreMessages(draft: EditDraft, seqs: readonly number[]): EditDraft {
  const restored = new Set(seqs)
  const keep = <T>(record: Readonly<Record<number, T>>): Record<number, T> =>
    Object.fromEntries(Object.entries(record).filter(([seq]) => !restored.has(Number(seq))))
  return { replaced: keep(draft.replaced), deleted: draft.deleted.filter(seq => !restored.has(seq)), moved: keep(draft.moved) }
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
 * Turn a draft into rewrite edits: content replacements, then moves, then
 * deletions, all addressed by the snapshot's seqs. Changes to deleted
 * messages and moves next to deleted or unreachable messages are dropped.
 * @param snapshot - the snapshot the draft addresses.
 * @param draft - staged changes.
 * @returns the edits in application order.
 */
export function draftEdits(snapshot: EditSnapshot, draft: EditDraft): SessionEdit[] {
  const deleted = new Set(draft.deleted)
  const edits: SessionEdit[] = []
  for (const [key, blocks] of Object.entries(draft.replaced)) {
    const seq = Number(key)
    if (!deleted.has(seq)) edits.push({ kind: 'replace-content', seq, content: toEditBlocks(blocks) })
  }
  for (const [key, offset] of Object.entries(draft.moved)) {
    const seq = Number(key)
    const target = deleted.has(seq) ? undefined : moveTarget(snapshot, seq, offset)
    if (target !== undefined && !deleted.has(target.targetSeq)) edits.push({ kind: 'move', seq, ...target })
  }
  for (const seq of draft.deleted) edits.push({ kind: 'delete', seq })
  return edits
}
