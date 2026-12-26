/**
 * Revision notices for already-sent human messages. The original message stays
 * in history; the model learns of the revision from one injected notice that
 * carries the edit time and a word diff, or the whole revised text when the
 * revision changes at least as many characters as it keeps.
 */

import { diffWords } from 'diff'
import { boundContextSummary, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Message, MessageId } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-session'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'message-edit': MessageEditSource
  }
}

/** Source of an injected revision notice. */
export interface MessageEditSource {
  readonly kind: 'message-edit'
  readonly form: 'notice'
  /** One-line account shown on the collapsed notice row. */
  readonly summary: string
  /** Durable identity of the revised human message. */
  readonly messageId: MessageId
  /** Complete revised text; the next revision of the same message diffs against it. */
  readonly text: string
}

/** Unchanged characters kept on each side of a change; longer unchanged runs are elided. */
const DIFF_CONTEXT_CHARS = 40

/** Word segmentation that also splits CJK text, which has no spaces between words. */
const WORDS = new Intl.Segmenter(undefined, { granularity: 'word' })

/**
 * Joined text blocks of one message.
 * @param message - durable message.
 * @returns the message text, or an empty string for a message without text.
 */
export function messageText(message: Pick<Message, 'content'>): string {
  return message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
}

/**
 * Whether a source belongs to a revision notice.
 * @param source - any message source.
 * @returns true for a `message-edit` source.
 */
function isEditSource(source: Message['source']): source is MessageEditSource {
  return source.kind === 'message-edit'
}

/**
 * Current text of one human message: the latest revision notice for it, or its own text.
 * @param history - derived history of the current branch, oldest first.
 * @param pending - inbox messages not yet admitted to history, oldest first.
 * @param messageId - durable identity of the human message.
 * @returns the current text, or undefined when the history holds no human message with that id.
 */
export function currentMessageText(
  history: readonly Message[],
  pending: readonly UserMessage[],
  messageId: MessageId,
): string | undefined {
  const original = history.find(message => message.id === messageId)
  if (original?.role !== 'user' || original.source.kind !== 'user') return undefined
  let text = messageText(original)
  for (const message of [...history, ...pending]) {
    if (isEditSource(message.source) && message.source.messageId === messageId) text = message.source.text
  }
  return text
}

/**
 * Word diff of a revision, with `[-removed-]` and `{+added+}` markers and long unchanged runs elided.
 * @param before - current text.
 * @param after - revised text.
 * @returns the marked diff, and whether the revision keeps more characters than it changes.
 */
export function revisionDiff(before: string, after: string): { readonly text: string; readonly mostlyKept: boolean } {
  const changes = diffWords(before, after, { intlSegmenter: WORDS })
  let kept = 0
  let changed = 0
  const text = changes.map((change, index) => {
    if (change.added || change.removed) changed += change.value.length
    else kept += change.value.length
    if (change.added) return `{+${change.value}+}`
    if (change.removed) return `[-${change.value}-]`
    const value = change.value
    const first = index === 0
    const last = index === changes.length - 1
    const keep = (first || last ? 1 : 2) * DIFF_CONTEXT_CHARS
    if (value.length <= keep) return value
    if (first) return `…${value.slice(-DIFF_CONTEXT_CHARS)}`
    if (last) return `${value.slice(0, DIFF_CONTEXT_CHARS)}…`
    return `${value.slice(0, DIFF_CONTEXT_CHARS)}…${value.slice(-DIFF_CONTEXT_CHARS)}`
  }).join('')
  return { text, mostlyKept: kept > changed }
}

/**
 * Build the notice that tells the model one sent message was revised.
 * @param messageId - durable identity of the revised human message.
 * @param before - the message's current text.
 * @param after - complete revised text.
 * @param editedAt - wall-clock time of the revision.
 * @returns the notice to inject into the Agent inbox.
 */
export function revisionNotice(messageId: MessageId, before: string, after: string, editedAt: Date): UserMessage {
  const diff = revisionDiff(before, after)
  const header = `The user edited one of their earlier messages at ${editedAt.toISOString()}. `
    + 'The revised message replaces the earlier wording; follow the revised version from now on.'
  const body = diff.mostlyKept
    ? `Changes, with [-removed-] and {+added+} text:\n${diff.text}`
    : `Revised message:\n${after}`
  return createUserMessage({
    content: [{ type: 'text', text: `<message-edit>\n${header}\n${body}\n</message-edit>` }],
    source: {
      kind: 'message-edit',
      form: 'notice',
      summary: boundContextSummary(`Edited message: ${after.replace(/\s+/gu, ' ').trim()}`),
      messageId,
      text: after,
    },
  })
}
