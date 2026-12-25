/**
 * Recent dialogue and tool steps recorded as text inside a compaction checkpoint.
 *
 * @module @deepseek-ai/dsh-compaction-basic/recent-messages
 */

import type { ContentBlock, Message, MessageId, ToolResultMessage } from '@deepseek-ai/dsh-llm'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { ToolResultLimits } from './types.ts'

/** User-role sources that carry a person's or an external task's input. */
export const DIALOGUE_SOURCE_KINDS: ReadonlySet<string> = new Set([
  'user',
  'user-question-reply',
  'message-edit',
  'im',
  'agent-message',
  'team-message',
  'goal',
  'schedule',
  'webhook',
])

/** Renders one uploaded file as the handle text a model request sends for it. */
export type FileText = (ref: Extract<ContentBlock, { type: 'file' }>['attachment']) => string

/** A message other than a tool result; a result is recorded with the assistant message that called it. */
type SpokenMessage = Exclude<Message, { role: 'tool' }>

/** Id that ties a tool result to its call. */
type CallId = Extract<Message, { role: 'tool' }>['toolCallId']

/**
 * Text of one user message or tool result; an image leaves only its name, a file its handle text.
 * @param content - blocks of the message.
 * @param fileText - renders an uploaded file.
 * @returns the trimmed text.
 */
export function contentText(content: readonly ContentBlock[], fileText: FileText): string {
  const parts: string[] = []
  for (const block of content) {
    switch (block.type) {
      case 'text':
        parts.push(block.text)
        break
      case 'image':
        if (block.attachment.name === undefined) parts.push('[image]')
        else parts.push(`[image: ${block.attachment.name}]`)
        break
      case 'file':
        parts.push(fileText(block.attachment))
        break
      default:
        // ContentBlockMap is merge-extensible; other blocks are not dialogue text.
        break
    }
  }
  return parts.join('\n').trim()
}

/**
 * `text` with its middle replaced by the count of omitted characters when it
 * holds more than `limits.thresholdChars` Unicode code points.
 * @param text - text to cut.
 * @param limits - character budgets.
 * @returns the text, cut when it is over the budget.
 */
export function cutMiddle(text: string, limits: ToolResultLimits): string {
  if (text.length <= limits.thresholdChars) return text
  const points = Array.from(text)
  if (points.length <= limits.thresholdChars) return text
  const head = points.slice(0, limits.headChars).join('')
  const tail = points.slice(points.length - limits.tailChars).join('')
  return `${head}\n[... ${points.length - limits.headChars - limits.tailChars} characters omitted ...]\n${tail}`
}

/** 一条对话或一个工具步骤的引用。只有完整保留的用户消息和工具结果才能用于去重。 */
function recordMessage(
  message: SpokenMessage,
  fileText: FileText,
  limits: ToolResultLimits,
  results: ReadonlyMap<CallId, ToolResultMessage>,
  failedToolCalls: boolean,
): { text: string; wholeIds: MessageId[] } | undefined {
  switch (message.role) {
    case 'user': {
      if (!DIALOGUE_SOURCE_KINDS.has(message.source.kind)) return undefined
      const text = contentText(message.content, fileText)
      if (text.length === 0) return undefined
      return { text: `[User] ${text}`, wholeIds: [message.id] }
    }
    case 'assistant': {
      const entries: string[] = []
      const wholeIds: MessageId[] = []
      const text = message.content
        .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
        .map(block => block.text)
        .join('\n')
        .trim()
      if (text.length > 0) entries.push(`[Assistant] ${text}`)
      for (const block of message.content) {
        if (block.type !== 'tool-call') continue
        const result = results.get(block.id)
        const failed = result?.isError === true
        if (failed && !failedToolCalls) continue
        entries.push(`[Tool call] ${block.name}(${cutMiddle(block.arguments, limits)})`)
        if (result !== undefined) {
          const label = failed ? '[Tool error]' : '[Tool result]'
          const original = contentText(result.content, fileText)
          const quoted = cutMiddle(original, limits)
          entries.push(`${label} ${quoted}`.trimEnd())
          if (quoted === original) wholeIds.push(result.id)
        }
      }
      if (entries.length === 0) return undefined
      return { text: entries.join('\n'), wholeIds }
    }
    case 'system':
    case 'developer':
      return undefined
    /* v8 ignore next -- closed-union exhaustiveness guard */
    default:
      return assertNever(message, 'message role')
  }
}

/** Newest messages of a span as text. */
export interface RecentMessages {
  /** The recorded messages in conversation order. */
  readonly text: string
  /** 引用中完整保留的用户消息和工具结果的消息 ID。不同步骤可以复用工具调用 ID。 */
  readonly wholeIds: ReadonlySet<MessageId>
}

/**
 * Record the newest dialogue and tool steps of a compacted span as text:
 * whole messages from the newest backwards until the next one would exceed
 * the budget. An assistant message and the results of its tool calls are
 * taken or left together. A tool call whose result is an error is left out
 * with that result unless `failedToolCalls`, which records the result as
 * `[Tool error]`; a long tool argument string or result is cut to `limits`.
 * @param messages - derived messages of the span in conversation order.
 * @param budgetTokens - most tokens the recorded messages may cost.
 * @param price - token price of one message.
 * @param fileText - renders an uploaded file of a user message or tool result.
 * @param limits - character budgets of one tool argument string or tool result.
 * @param failedToolCalls - whether to record tool calls whose result is an error; left out when omitted.
 * @returns the recorded messages, or `undefined` when none fits.
 */
export function recentMessages(
  messages: readonly Message[],
  budgetTokens: number,
  price: (message: Message) => number,
  fileText: FileText,
  limits: ToolResultLimits,
  failedToolCalls = false,
): RecentMessages | undefined {
  const kept: string[] = []
  const wholeIds = new Set<MessageId>()
  const results = new Map<CallId, ToolResultMessage>()
  let usedTokens = 0
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    // oxlint-disable-next-line typescript/no-non-null-assertion
    const message = messages[index]!
    if (message.role === 'tool') {
      results.set(message.toolCallId, message)
      continue
    }
    const recorded = recordMessage(message, fileText, limits, results, failedToolCalls)
    // A provider may issue the same call id again in another step.
    if (message.role === 'assistant') results.clear()
    if (recorded === undefined) continue
    usedTokens += price({ ...message, content: [{ type: 'text', text: recorded.text }] })
    if (usedTokens > budgetTokens) break
    kept.push(recorded.text)
    for (const id of recorded.wholeIds) wholeIds.add(id)
  }
  if (kept.length === 0) return undefined
  return { text: kept.reverse().join('\n\n'), wholeIds }
}
