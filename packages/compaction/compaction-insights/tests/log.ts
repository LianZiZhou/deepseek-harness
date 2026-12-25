/** Session logs that hold what the request history reads. */

import { brandString } from '@deepseek-ai/dsh-brand'
import type { CompactionId } from '@deepseek-ai/dsh-compaction'
import { createAssistantMessage, type TokenUsage } from '@deepseek-ai/dsh-llm'
import {
  SESSION_FORMAT_VERSION, SessionLogOffset, SessionSeq, type SessionEvent, type SessionHeader, type SessionId,
} from '@deepseek-ai/dsh-session'
import { requestHistoryDefinition, type RequestHistory, type SessionHistory } from '../src/history.ts'

/** Provider and model of the scripted requests. */
export const ROUTE = { provider: 'test', model: 'test-model' }

/** Writes events in order, one second apart. */
export class Log {
  readonly events: SessionEvent[] = []
  private step = 0

  /** @param time - time of the first event. */
  constructor(private time = 1_000) {}

  /** Append one event. */
  push(event: Pick<SessionEvent, 'type' | 'data'> & { surfaceOp?: SessionEvent['surfaceOp'] }, afterMs = 1_000): this {
    this.time += afterMs
    this.events.push({ ...event, seq: SessionSeq(this.events.length), time: this.time } as SessionEvent)
    return this
  }

  /** One answered request; `prompt` counts all of its input. */
  answer(prompt: number, options: { cached?: number; route?: typeof ROUTE; usage?: TokenUsage | null } = {}): this {
    const { cached, route = ROUTE } = options
    const usage = options.usage === undefined
      ? { inputTokens: prompt - (cached ?? 0), outputTokens: 10, ...cached === undefined ? {} : { cacheReadTokens: cached } }
      : options.usage
    this.step += 1
    return this.push({
      type: 'assistant/message',
      surfaceOp: 'append',
      data: {
        turn: 1, step: this.step, stream: [],
        message: createAssistantMessage({ content: [{ type: 'text', text: 'done' }], source: route }),
        ...usage === null ? {} : { usage },
      },
    })
  }

  /** One compaction of the newest message that takes `ms`. */
  compact(
    contextTokens: { before: number; after: number } | undefined,
    options: { ms?: number; error?: string; turn?: number } = {},
  ): this {
    const compactionId = brandString<CompactionId>('compaction')
    const { ms = 4_000, error, turn = null } = options
    const newest = this.events.findLast(event => event.type === 'assistant/message')?.seq ?? SessionSeq(0)
    this.push({ type: 'compaction/start', data: { compactionId, turn } })
    if (error === undefined) {
      this.push({
        type: 'compaction/summary',
        data: {
          compactionId, summary: [], shadowedSeqs: [newest], shadowedTokenCount: 0, ...ROUTE,
          shadowedRange: { start: newest, end: newest },
          ...contextTokens === undefined ? {} : { contextTokens },
        },
      }, ms)
    }
    return this.push({ type: 'compaction/end', data: { compactionId, turn, ...error === undefined ? {} : { error } } }, 0)
  }
}

/** Header of a scripted Session. */
export function header(id: string, fields: Partial<SessionHeader> = {}): SessionHeader {
  return { version: SESSION_FORMAT_VERSION, id: brandString<SessionId>(id), createdAt: 1, isSeeded: false, ...fields }
}

/** 按会话投影规则折叠日志，保留所有入选路由。 */
export function sessionHistoryOf(log: Log, inherited = 0): SessionHistory {
  return log.events.reduce<SessionHistory>(
    requestHistoryDefinition.apply,
    requestHistoryDefinition.init(header('scripted'), SessionLogOffset(inherited)),
  )
}

/** 读取当前路由的统计。 */
export function historyOf(log: Log, inherited = 0): RequestHistory {
  return sessionHistoryOf(log, inherited).current
}
