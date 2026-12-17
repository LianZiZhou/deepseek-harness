/**
 * Context view arrangement: the message-type and origin facets, model order,
 * turn grouping, and tool call/result links the Context editor applies to the
 * messages of one context snapshot. Arrangement never changes the messages,
 * so staged edits keep addressing the snapshot's seqs.
 */

import type { SessionContextMessage } from '@deepseek-ai/dsh-api-session-controller/types'
import type { EditMessage } from './model.ts'

/** Message-type facet: the Trajectory ledger kind of a context role; `context` is the developer role. */
export type ContextKind = 'system' | 'context' | 'user' | 'assistant' | 'tool'

/** Message-type facet values in display order. */
export const CONTEXT_KINDS: readonly ContextKind[] = ['system', 'context', 'user', 'assistant', 'tool']

/**
 * Message-type facet value of a context message.
 * @param role - the message's model role.
 * @returns the role's ledger kind.
 */
export function contextKind(role: SessionContextMessage['role']): ContextKind {
  switch (role) {
    case 'developer': return 'context'
    case 'system':
    case 'user':
    case 'assistant':
    case 'tool':
      return role
  }
}

/** Origin facet: whether a message's author is the main agent of its tree or a subagent. */
export type ContextOrigin = NonNullable<SessionContextMessage['origin']>

/** Origin facet values in display order. */
export const CONTEXT_ORIGINS: readonly ContextOrigin[] = ['main', 'subagent']

/** Facet selections; an empty set selects every value of its facet. */
export interface ContextFilter {
  readonly kinds: ReadonlySet<ContextKind>
  readonly origins: ReadonlySet<ContextOrigin>
}

/** A filter that shows every message. */
export const NO_FILTER: ContextFilter = { kinds: new Set(), origins: new Set() }

/**
 * Whether a message passes the filter: its kind and its Host-attributed origin
 * must each be selected, or their facet must have no selection. A message
 * whose author the Host could not attribute matches only an empty origin facet.
 * @param message - one context message.
 * @param filter - facet selections.
 * @returns true when the message is shown.
 */
export function matchesContextFilter(message: SessionContextMessage, filter: ContextFilter): boolean {
  return (filter.kinds.size === 0 || filter.kinds.has(contextKind(message.role)))
    && (filter.origins.size === 0 || (message.origin !== undefined && filter.origins.has(message.origin)))
}

/** Display order of the shown rows: the order the model receives them, or its exact reverse. */
export type ContextOrder = 'model' | 'reversed'

/**
 * Turns of a snapshot in model order. A turn starts at a human prompt (source
 * kind `user`) and holds every following message up to the next turn start,
 * including user-role notices such as a settled subagent or an Agent message.
 * A staged insert also starts a turn: the messages after its anchor belong to
 * that unapplied turn, which has no row to fold from until the rewrite is
 * applied. Messages before the first human prompt, such as the system prompt,
 * belong to no turn.
 * @param messages - messages in model order.
 * @param insertedAfter - seqs that staged user inserts follow.
 * @returns the seqs after each human prompt, keyed by that prompt's seq.
 */
export function contextTurns(
  messages: readonly EditMessage[], insertedAfter: ReadonlySet<number> = new Set(),
): ReadonlyMap<number, readonly number[]> {
  const turns = new Map<number, number[]>()
  let members: number[] | undefined
  for (const message of messages) {
    if (message.role === 'user' && message.sourceKind === 'user') {
      members = []
      turns.set(message.seq, members)
    } else {
      members?.push(message.seq)
    }
    if (insertedAfter.has(message.seq)) members = undefined
  }
  return turns
}

/** Rows shown for one arrangement, plus the turn heads that are folded. */
export interface ContextArrangement {
  readonly order: ContextOrder
  readonly filter: ContextFilter
  /** Seqs of human prompts whose turns are folded; their following messages are hidden. */
  readonly foldedTurns: ReadonlySet<number>
}

/**
 * The rows the view shows: filtered by facet and without the members of
 * folded turns, in the snapshot's model order or its exact reverse. Event time
 * never reorders rows, because a surface replacement can place a later event
 * before earlier ones.
 * @param messages - messages in model order.
 * @param turns - the snapshot's turns from {@link contextTurns}.
 * @param arrangement - order, filter, and folded turns.
 * @returns the shown messages in display order.
 */
export function arrangeContextRows(
  messages: readonly EditMessage[], turns: ReadonlyMap<number, readonly number[]>, arrangement: ContextArrangement,
): EditMessage[] {
  const hidden = new Set<number>()
  for (const head of arrangement.foldedTurns) {
    for (const seq of turns.get(head) ?? []) hidden.add(seq)
  }
  const shown = messages.filter(message => !hidden.has(message.seq) && matchesContextFilter(message, arrangement.filter))
  return arrangement.order === 'model' ? shown : shown.reverse()
}

/** Seqs of the messages joined by one tool call id. */
export interface ContextToolLink {
  /** Assistant message that made the call. */
  readonly call?: number
  /** Tool message that answers it. */
  readonly result?: number
}

/**
 * Join tool calls to their results by call id. A call id that appears twice
 * links its latest occurrence.
 * @param messages - messages in model order.
 * @returns the call and result seqs of each call id.
 */
export function contextToolLinks(messages: readonly EditMessage[]): ReadonlyMap<string, ContextToolLink> {
  const links = new Map<string, ContextToolLink>()
  for (const message of messages) {
    if (message.toolCallId !== undefined) {
      links.set(message.toolCallId, { ...links.get(message.toolCallId), result: message.seq })
    }
    for (const block of message.blocks) {
      if (block.kind === 'tool-call') links.set(block.id, { ...links.get(block.id), call: message.seq })
    }
  }
  return links
}

/**
 * The turn that holds a message.
 * @param turns - the snapshot's turns from {@link contextTurns}.
 * @param seq - the message's seq.
 * @returns the seq of the turn's human prompt, or `undefined` for the head itself or a message in no turn.
 */
export function turnOf(turns: ReadonlyMap<number, readonly number[]>, seq: number): number | undefined {
  for (const [head, members] of turns) {
    if (members.includes(seq)) return head
  }
  return undefined
}

/**
 * Toggle one value in a set.
 * @param set - current values.
 * @param value - value to add or remove.
 * @returns a new set with `value` removed when present, added otherwise.
 */
export function toggled<T>(set: ReadonlySet<T>, value: T): ReadonlySet<T> {
  const next = new Set(set)
  if (next.has(value)) next.delete(value)
  else next.add(value)
  return next
}

/**
 * Keep only the members that are still seqs of the current rows.
 * @param set - seqs addressed by view state.
 * @param seqs - seqs of the current messages.
 * @returns `set` itself when every member is current, otherwise a new set without the stale members.
 */
export function currentSeqs(set: ReadonlySet<number>, seqs: ReadonlySet<number>): ReadonlySet<number> {
  for (const seq of set) {
    if (!seqs.has(seq)) return new Set([...set].filter(member => seqs.has(member)))
  }
  return set
}
