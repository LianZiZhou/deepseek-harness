/**
 * Context view arrangement: the message-type and origin facets, time order,
 * turn grouping, and tool call/result links the Context editor applies to the
 * rows of one context snapshot. Arrangement never changes the rows themselves,
 * so staged edits keep addressing the snapshot's seqs.
 */

import type { SessionContextMessage, SessionContextValue } from '@deepseek-ai/dsh-api-session-controller/types'
import type { ContextRow } from './context-content.ts'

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

/** Origin facet: whether a message belongs to the main agent's side of the tree or a subagent's. */
export type ContextOrigin = 'main' | 'subagent'

/** Origin facet values in display order. */
export const CONTEXT_ORIGINS: readonly ContextOrigin[] = ['main', 'subagent']

/**
 * Origin of a context message. A message produced in the read Session takes
 * the Session's own origin: `subagent` for a subagent Session, `main`
 * otherwise. A message relayed from another Agent takes the sender's side:
 * a settled child (`subagent-settled`) and a Team mailbox delivery
 * (`team-message`) are subagents; an Agent message (`agent-message`) comes from
 * the parent inside a subagent Session and from a subagent elsewhere. Other
 * source kinds, including plugin kinds this view does not know, are the
 * Session's own.
 * @param message - one context message.
 * @param sessionOrigin - the read Session's header origin.
 * @returns the message's origin facet value.
 */
export function contextOrigin(message: SessionContextMessage, sessionOrigin: SessionContextValue['origin']): ContextOrigin {
  const own: ContextOrigin = sessionOrigin === 'subagent' ? 'subagent' : 'main'
  switch (message.sourceKind) {
    case 'subagent-settled':
    case 'team-message':
      return 'subagent'
    case 'agent-message':
      return own === 'subagent' ? 'main' : 'subagent'
    // Source kinds are merge-extensible; an unknown kind was produced in this Session.
    default:
      return own
  }
}

/** Facet selections; an empty set selects every value of its facet. */
export interface ContextFilter {
  readonly kinds: ReadonlySet<ContextKind>
  readonly origins: ReadonlySet<ContextOrigin>
}

/** A filter that shows every message. */
export const NO_FILTER: ContextFilter = { kinds: new Set(), origins: new Set() }

/**
 * Whether a message passes the filter: its kind and its origin must each be
 * selected, or their facet must have no selection.
 * @param message - one context message.
 * @param filter - facet selections.
 * @param sessionOrigin - the read Session's header origin.
 * @returns true when the message is shown.
 */
export function matchesContextFilter(
  message: SessionContextMessage, filter: ContextFilter, sessionOrigin: SessionContextValue['origin'],
): boolean {
  return (filter.kinds.size === 0 || filter.kinds.has(contextKind(message.role)))
    && (filter.origins.size === 0 || filter.origins.has(contextOrigin(message, sessionOrigin)))
}

/** Time order of the shown rows. */
export type ContextOrder = 'ascending' | 'descending'

/**
 * Turns of a snapshot in model order. A turn starts at a user message and
 * holds every following message up to the next user message; messages before
 * the first user message, such as the system prompt, belong to no turn.
 * @param rows - rows in model order.
 * @returns the seqs after each turn's user message, keyed by that message's seq.
 */
export function contextTurns(rows: readonly ContextRow[]): ReadonlyMap<number, readonly number[]> {
  const turns = new Map<number, number[]>()
  let members: number[] | undefined
  for (const { message } of rows) {
    if (message.role === 'user') {
      members = []
      turns.set(message.seq, members)
    } else {
      members?.push(message.seq)
    }
  }
  return turns
}

/** Rows shown for one arrangement, plus the turn heads that are folded. */
export interface ContextArrangement {
  readonly order: ContextOrder
  readonly filter: ContextFilter
  /** Seqs of user messages whose turns are folded; their following messages are hidden. */
  readonly foldedTurns: ReadonlySet<number>
  readonly sessionOrigin: SessionContextValue['origin']
}

/**
 * The rows the view shows: filtered by facet, without the members of folded
 * turns, sorted by producing-event time with seq breaking ties.
 * @param rows - rows in model order.
 * @param turns - the snapshot's turns from {@link contextTurns}.
 * @param arrangement - order, filter, and folded turns.
 * @returns the shown rows in display order.
 */
export function arrangeContextRows(
  rows: readonly ContextRow[], turns: ReadonlyMap<number, readonly number[]>, arrangement: ContextArrangement,
): ContextRow[] {
  const hidden = new Set<number>()
  for (const head of arrangement.foldedTurns) {
    for (const seq of turns.get(head) ?? []) hidden.add(seq)
  }
  const shown = rows.filter(row => !hidden.has(row.message.seq)
    && matchesContextFilter(row.message, arrangement.filter, arrangement.sessionOrigin))
  const direction = arrangement.order === 'ascending' ? 1 : -1
  return shown.sort((a, b) => direction * ((a.message.time - b.message.time) || (a.message.seq - b.message.seq)))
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
 * @param rows - rows in model order.
 * @returns the call and result seqs of each call id.
 */
export function contextToolLinks(rows: readonly ContextRow[]): ReadonlyMap<string, ContextToolLink> {
  const links = new Map<string, ContextToolLink>()
  for (const { message, blocks } of rows) {
    if (message.toolCallId !== undefined) {
      links.set(message.toolCallId, { ...links.get(message.toolCallId), result: message.seq })
    }
    for (const block of blocks) {
      if (block.kind === 'tool-call') links.set(block.id, { ...links.get(block.id), call: message.seq })
    }
  }
  return links
}

/**
 * The turn that holds a message.
 * @param turns - the snapshot's turns from {@link contextTurns}.
 * @param seq - the message's seq.
 * @returns the seq of the turn's user message, or `undefined` for the head itself or a message before the first turn.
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
