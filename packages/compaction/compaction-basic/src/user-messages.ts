/**
 * User messages a checkpoint repeats word for word, read from the Session log.
 *
 * A model-written summary drops rules and exclusions the user stated, and a summary of a
 * summary drops more. The log still holds every message behind earlier checkpoints, so each
 * checkpoint repeats them from there instead of from the text of the previous one.
 *
 * @module @deepseek-ai/dsh-compaction-basic/user-messages
 */

import { isCompactCheckpointSource } from '@deepseek-ai/dsh-compaction'
import type { Message, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { Session, SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session'
import { contentText, cutMiddle } from './recent-messages.ts'
import type { FileText } from './recent-messages.ts'

/** A user message up to this many Unicode code points is never cut; instructions are shorter, pasted logs are not. */
const WHOLE_MESSAGE_CHARS = 2048

/**
 * The log event behind one current or replaced surface node, or behind one of its sources.
 * @param session - session holding the event.
 * @param seq - seq of the event.
 * @returns the event.
 */
export function surfaceEvent(session: Session, seq: SessionSeq): SessionEvent {
  // Surface nodes stay in the log after they are replaced, so the event exists.
  // Existing Session history read; migration deferred.
  // oxlint-disable-next-line typescript/no-non-null-assertion, typescript/no-deprecated
  return session.eventAt(seq)!
}

/**
 * Find the compaction that wrote a checkpoint.
 * @param session - session holding the event.
 * @param event - surface event to examine.
 * @returns its summary event, or `undefined` when `event` is no checkpoint.
 */
export function checkpointSummary(session: Session, event: SessionEvent): SessionEvent<'compaction/summary'> | undefined {
  if (event.type !== 'user/message' || !isCompactCheckpointSource(event.data.source)) return undefined
  for (const seq of event.sourceEventSeqs ?? []) {
    const source = surfaceEvent(session, seq)
    if (source.type === 'compaction/summary') return source
  }
  return undefined
}

/**
 * List the events of a span, with those that an earlier checkpoint replaced in place of that checkpoint. A long
 * session nests thousands of checkpoints, so the walk uses a stack of its own instead of recursion.
 * @param session - session whose log holds the events.
 * @param seqs - surface nodes of the span in order.
 * @param keep - whether a checkpoint itself is listed instead of the events behind it.
 * @returns the events, oldest first.
 */
export function originalEvents(
  session: Session,
  seqs: readonly SessionSeq[],
  keep: (summary: SessionEvent<'compaction/summary'>) => boolean = () => false,
): SessionEvent[] {
  const events: SessionEvent[] = []
  const pending = [...seqs].reverse()
  for (let seq = pending.pop(); seq !== undefined; seq = pending.pop()) {
    const event = surfaceEvent(session, seq)
    const summary = checkpointSummary(session, event)
    if (summary === undefined || keep(summary)) events.push(event)
    else for (const replaced of [...summary.data.shadowedSeqs].reverse()) pending.push(replaced)
  }
  return events
}

/** User-role sources that hold a person's own words; the prompts of goals, schedules, and other agents are not repeated. */
const PERSON_SOURCE_KINDS: ReadonlySet<string> = new Set(['user', 'user-question-reply', 'im'])

/** The message a revision notice changes and its new text; the notice type belongs to the Session controller. */
function revisionOf(message: Message): { readonly id: string; readonly text: string } | undefined {
  const { kind, messageId, text } = message.source as { kind: string; messageId?: string; text?: string }
  return kind === 'message-edit' && messageId !== undefined && text !== undefined ? { id: messageId, text } : undefined
}

/**
 * Collect what the user said in a compacted span and behind the checkpoints in it, oldest first. A message that
 * the user edited later appears with its newest text.
 * @param session - session whose log holds the messages.
 * @param seqs - surface nodes of the span in order.
 * @param fileText - renders an uploaded file.
 * @param replyTools - tools that ask the user, whose results are included.
 * @param until - first message of the span that the checkpoint records elsewhere, with every later one. The messages
 *   behind a later checkpoint are still collected.
 * @returns one text per message, or per question with its result.
 */
export function userMessages(
  session: Session,
  seqs: readonly SessionSeq[],
  fileText: FileText,
  replyTools: ReadonlySet<string>,
  until?: Message,
): string[] {
  const messagesOf = (nodes: readonly SessionSeq[]): Message[] =>
    originalEvents(session, nodes).flatMap(event => session.deriveEventMessage(event) ?? [])
  const messages = messagesOf(seqs)
  const revisions = new Map(messages.flatMap((message) => {
    const revision = revisionOf(message)
    return revision === undefined ? [] : [[revision.id, revision.text] as const]
  }))
  const present = new Set<string>(messages.map(message => message.id))
  const userText = (message: Message): string => {
    const revision = revisionOf(message)
    if (revision !== undefined) return present.has(revision.id) ? '' : revision.text
    if (!PERSON_SOURCE_KINDS.has(message.source.kind)) return ''
    const newest = revisions.get(message.id)
    // An edit changes the text of a message and leaves its images and files.
    const content = newest === undefined
      ? message.content
      : [...message.content.filter(block => block.type !== 'text'), { type: 'text' as const, text: newest }]
    return contentText(content, fileText)
  }
  const entries: string[] = []
  const questions = new Map<ToolCallId, string>()
  const quotedFrom = until === undefined
    ? -1
    : seqs.findIndex(seq => session.deriveEventMessage(surfaceEvent(session, seq))?.id === until.id)
  const collected = quotedFrom < 0
    ? messages
    : messagesOf(seqs.filter((seq, index) => index < quotedFrom || checkpointSummary(session, surfaceEvent(session, seq)) !== undefined))
  for (const message of collected) {
    if (message.role === 'user') {
      const text = userText(message)
      if (text.length > 0) entries.push(`[User] ${text}`)
    } else if (message.role === 'assistant') {
      for (const block of message.content) {
        if (block.type === 'tool-call' && replyTools.has(block.name)) questions.set(block.id, `${block.name}(${block.arguments})`)
      }
    } else if (message.role === 'tool') {
      const question = questions.get(message.toolCallId)
      if (question === undefined) continue
      questions.delete(message.toolCallId)
      entries.push(`[Assistant asked] ${question}\n[Result] ${contentText(message.content, fileText)}`)
    }
  }
  return entries
}

/**
 * Join user messages within a budget. When they exceed it, the longest are cut in the middle first, down to
 * {@link WHOLE_MESSAGE_CHARS}; after that, the oldest messages after the first are left out, and then the first.
 * @param entries - texts from {@link userMessages}.
 * @param budgetTokens - most tokens the joined text may cost.
 * @param price - token price of one text.
 * @returns the joined text, which holds the newest message, or `undefined` when there is none or it does not fit.
 */
export function fitUserMessages(
  entries: readonly string[],
  budgetTokens: number,
  price: (text: string) => number,
): string | undefined {
  if (entries.length === 0) return undefined
  const cutTo = (chars: number): string[] => entries.map(entry => cutMiddle(entry, {
    thresholdChars: chars, headChars: Math.floor(chars * 3 / 4), tailChars: Math.floor(chars / 4),
  }))
  const join = (texts: readonly string[]): string => texts.join('\n\n')
  const fits = (texts: readonly string[]): boolean => price(join(texts)) <= budgetTokens
  if (fits(entries)) return join(entries)

  const shortest = cutTo(WHOLE_MESSAGE_CHARS)
  if (fits(shortest)) {
    const longest = Math.max(...entries.map(entry => entry.length))
    return join(cutTo(lastFitting(WHOLE_MESSAGE_CHARS, longest, chars => fits(cutTo(chars)))))
  }

  for (const kept of [shortest.slice(0, 1), []]) {
    const rest = shortest.slice(kept.length)
    const withNewest = (count: number): string[] => [
      ...kept, `[... ${rest.length - count} user messages left out ...]`, ...rest.slice(rest.length - count),
    ]
    if (rest.length > 0 && fits(withNewest(1))) {
      return join(withNewest(lastFitting(1, rest.length, count => fits(withNewest(count)))))
    }
  }
  return undefined
}

/** Largest value from `low`, which fits, up to but excluding `high`, which does not, when smaller values fit too. */
function lastFitting(low: number, high: number, fits: (value: number) => boolean): number {
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2)
    if (fits(middle)) low = middle
    else high = middle
  }
  return low
}
