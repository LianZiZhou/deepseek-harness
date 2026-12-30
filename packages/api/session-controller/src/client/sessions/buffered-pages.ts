/** 根据主机的消息和轮次预算，切分客户端已持有的会话记录。 */
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { SessionPageRequest } from '../../types.ts'
import type { SessionEventLikeEntry, SessionLiveEventEntry } from '../contract/events.ts'

type PageRule = Pick<SessionPageRequest, 'maxMessages' | 'turnWindow'>

/** Event fields the page rule reads; Client events and validated wire events both carry them. */
interface PageEvent {
  readonly type: string
  readonly seq: number
  readonly surfaceOp?: JsonValue
  readonly sourceEventSeqs?: JsonValue
}

/** Message types the Host counts toward a page's message budget. */
const MESSAGE_TYPES = new Set(['user/message', 'assistant/message'])

/** Whether the Host counts `event` toward a page's message budget. */
function isCountedMessage(event: PageEvent): boolean {
  return MESSAGE_TYPES.has(event.type) && event.surfaceOp === 'append'
}

/** 消息和它引用的最早来源必须在同一页，来源在窗口外时保留整个窗口。 */
function messagePageStart(
  entries: readonly { readonly event: PageEvent }[], start: number, sources: JsonValue | undefined,
): number {
  if (!Array.isArray(sources)) return start
  for (const source of sources) {
    if (typeof source !== 'number') continue
    while (start > 0) {
      const earlier = entries[start - 1]?.event.seq
      if (earlier === undefined || earlier < source) break
      start--
    }
  }
  return start
}

/**
 * 与主机分页相同，优先按轮次切分，事件数超限时至少保留一组完整消息。内存中的记录不为字节预算重新序列化。
 * @param entries - 按序列号连续排列的窗口条目或历史记录。
 * @param rule - 请求的消息和轮次预算。
 * @returns 最后一页首条记录的下标。
 */
export function tailPageStart(
  entries: readonly { readonly event: PageEvent }[],
  rule: PageRule,
): number {
  const { turnWindow, maxMessages } = rule
  let groupStart: number | undefined
  let messages = 0
  let turns = 0
  for (let index = entries.length - 1; index >= 0; index--) {
    if (turnWindow?.maxEvents !== undefined && entries.length - index > turnWindow.maxEvents && groupStart !== undefined) {
      return groupStart
    }
    const event = entries[index]?.event
    if (event === undefined) continue
    if (event.type === 'turn/start') {
      turns++
      if (turnWindow !== undefined && messages >= turnWindow.minMessages && turns >= turnWindow.minTurns) return index
    } else if (isCountedMessage(event)) {
      groupStart = messagePageStart(entries, Math.min(groupStart ?? index, index), event.sourceEventSeqs)
      messages++
      if (maxMessages !== undefined && messages >= maxMessages) return groupStart
    }
  }
  return 0
}

/**
 * 从手动回看或跳转预算中扣除预读页。已满足最小消息数时，来源跨度可能覆盖了分页切点，交由主机重新切页。
 * @param entries - 紧邻当前窗口的连续预读记录。
 * @param rule - 完整的手动翻页预算。
 * @returns 剩余请求；无法用一次请求准确表达时返回 undefined。
 */
export function remainingPage(
  entries: readonly { readonly event: PageEvent }[], rule: PageRule,
): (PageRule & { beforeSeq: number }) | undefined {
  const first = entries[0]
  const { turnWindow, maxMessages } = rule
  if (first === undefined || turnWindow === undefined || maxMessages === undefined) return undefined
  let messages = 0
  let turns = 0
  for (const { event } of entries) {
    if (event.type === 'turn/start') turns++
    else if (isCountedMessage(event)) messages++
  }
  if (messages >= turnWindow.minMessages) return undefined
  return {
    beforeSeq: first.event.seq,
    maxMessages: maxMessages - messages,
    turnWindow: {
      minMessages: turnWindow.minMessages - messages,
      minTurns: Math.max(1, turnWindow.minTurns - turns),
    },
  }
}

/**
 * 窗口是否已达到一页手动回看的最小消息数和轮次数。
 * @param entries - 按序列号连续排列的窗口条目。
 * @param minimum - 一页的最小消息数和轮次数。
 * @returns 两项都达到时为 true。
 */
export function holdsMinimum(
  entries: readonly { readonly event: PageEvent }[],
  minimum: Pick<NonNullable<SessionPageRequest['turnWindow']>, 'minMessages' | 'minTurns'>,
): boolean {
  let messages = 0
  let turns = 0
  for (let index = entries.length - 1; index >= 0; index--) {
    const event = entries[index]?.event
    if (event === undefined) continue
    if (event.type === 'turn/start') turns++
    else if (isCountedMessage(event)) messages++
    if (messages >= minimum.minMessages && turns >= minimum.minTurns) return true
  }
  return false
}

/**
 * Whether a window entry is a durable event rather than a transient Assistant chunk.
 * @param entry - window entry.
 * @returns true for a durable event.
 */
export function isDurableEntry(entry: SessionEventLikeEntry): entry is SessionLiveEventEntry {
  return entry.type === 'event'
}
