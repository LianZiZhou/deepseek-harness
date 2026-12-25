/**
 * 按提供方和模型统计会话请求。仅保留最近使用的有限条路由及其计数。
 */

import { z } from 'zod'
// Type-only: the compaction events in the Session event map.
import type {} from '@deepseek-ai/dsh-compaction'
import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'

/** Key of the Host-only Session state. */
export const REQUEST_HISTORY_KEY = 'compactionRequestHistory'

/** 每个会话最多保留的路由数，含当前路由。 */
const MAX_ROUTES = 8

/** Most entries of the growth record; a longer Session adds up more requests in each entry. */
const MAX_GROWTH_ENTRIES = 128

/** Requests after a compaction in which the model reads files again that the summary left out. */
export const REREAD_REQUESTS = 5

const count = z.number().int().nonnegative()

const requestHistorySchema = z.object({
  /** Events in front of the Session's own ones, which another Session already counts. */
  inheritedEvents: count,
  /** 尚无有效用量时为空。 */
  route: z.object({ provider: z.string(), model: z.string() }).strict().nullable(),
  /** Time of the newest request. */
  lastTime: z.number(),
  requests: count,
  /** All input tokens, including those read from the prompt cache. */
  inputTokens: count,
  /** Input tokens read from the prompt cache; `null` while no request reported any. */
  cachedTokens: count.nullable(),
  /** 明确报告缓存读取量的请求的输入总量，包括报告零命中的请求。 */
  cacheReportedInputTokens: count,
  /** 有缓存报告时估算的可复用前缀总量，逐次以实际命中量为下限。 */
  cacheReusableTokens: count,
  /** Input tokens of the first request. */
  firstTokens: count.nullable(),
  /** Input tokens of the newest request; `null` when what follows cannot be compared with it. */
  lastTokens: count.nullable(),
  /** 可比较的相邻请求对数。不可比较的步骤在增长序列中占位，但不参与平均。 */
  growthSamples: count,
  growth: z.object({
    /** Requests that each entry adds up. */
    requestsPerEntry: count,
    /** Tokens by which the context grew, oldest entry first. */
    entries: z.array(count).max(MAX_GROWTH_ENTRIES),
    /** The entry that is not complete yet. */
    openRequests: count,
    openTokens: count,
  }).strict(),
  compactions: z.object({
    count,
    /** Compactions that recorded their sizes, and the sums of those sizes. */
    sized: count,
    beforeTokens: count,
    afterTokens: count,
    /** Completed compactions with a known duration, and the sum of the durations. */
    timed: count,
    waitMs: count,
    startedAt: z.number().nullable(),
  }).strict(),
  /** Growth in the requests that follow a compaction. */
  reread: z.object({ requests: count, tokens: count, left: count }).strict(),
}).strict()

/** 同一会话中一条路由的请求统计。 */
export type RequestHistory = z.infer<typeof requestHistorySchema>

const sessionHistorySchema = z.object({
  current: requestHistorySchema,
  previous: z.array(requestHistorySchema).max(MAX_ROUTES - 1),
}).strict()

/** 当前路由及按最近使用时间倒序排列的其他路由。 */
export type SessionHistory = z.infer<typeof sessionHistorySchema>

/** Input tokens of one request, as the provider counted them. */
function promptTokens(usage: TokenUsage): number {
  return usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
}

/** Record the growth between two requests. */
function withGrowth(growth: RequestHistory['growth'], tokens: number): RequestHistory['growth'] {
  const openRequests = growth.openRequests + 1
  const openTokens = growth.openTokens + tokens
  if (openRequests < growth.requestsPerEntry) return { ...growth, openRequests, openTokens }
  const entries = [...growth.entries, openTokens]
  const closed = { openRequests: 0, openTokens: 0 }
  if (entries.length < MAX_GROWTH_ENTRIES) return { ...growth, entries, ...closed }
  return {
    requestsPerEntry: growth.requestsPerEntry * 2,
    entries: entries.flatMap((_, index) => index % 2 === 1 ? [] : [entries.slice(index, index + 2).reduce((sum, entry) => sum + entry, 0)]),
    ...closed,
  }
}

function countRequest(
  state: RequestHistory, route: NonNullable<RequestHistory['route']>, usage: TokenUsage | undefined, time: number,
): RequestHistory {
  if (usage === undefined) return state
  const prompt = promptTokens(usage)
  if (prompt === 0) return state
  const grown = state.lastTokens === null ? undefined : Math.max(0, prompt - state.lastTokens)
  const cached = usage.cacheReadTokens
  const reusable = cached === undefined ? 0 : Math.max(cached, Math.min(prompt, state.lastTokens ?? 0))
  const { reread } = state
  return {
    ...state,
    route: state.route ?? route,
    lastTime: time,
    requests: state.requests + 1,
    inputTokens: state.inputTokens + prompt,
    cachedTokens: cached === undefined ? state.cachedTokens : (state.cachedTokens ?? 0) + cached,
    cacheReportedInputTokens: state.cacheReportedInputTokens + (cached === undefined ? 0 : prompt),
    cacheReusableTokens: state.cacheReusableTokens + reusable,
    firstTokens: state.firstTokens ?? prompt,
    lastTokens: prompt,
    growthSamples: state.growthSamples + (grown === undefined ? 0 : 1),
    growth: state.requests === 0 ? state.growth : withGrowth(state.growth, grown ?? 0),
    reread: grown === undefined || reread.left === 0
      ? reread
      : { requests: reread.requests + 1, tokens: reread.tokens + grown, left: reread.left - 1 },
  }
}

function emptyHistory(inheritedEvents: number): RequestHistory {
  return {
    inheritedEvents,
    route: null,
    lastTime: 0,
    requests: 0,
    inputTokens: 0,
    cachedTokens: null,
    cacheReportedInputTokens: 0,
    cacheReusableTokens: 0,
    firstTokens: null,
    lastTokens: null,
    growthSamples: 0,
    growth: { requestsPerEntry: 1, entries: [], openRequests: 0, openTokens: 0 },
    compactions: { count: 0, sized: 0, beforeTokens: 0, afterTokens: 0, timed: 0, waitMs: 0, startedAt: null },
    reread: { requests: 0, tokens: 0, left: 0 },
  }
}

function withRequest(state: SessionHistory, event: SessionEvent<'assistant/message'>): SessionHistory {
  const { current, previous } = state
  const { usage, message: { source: { provider, model } } } = event.data
  const matches = ({ route }: RequestHistory) => route?.provider === provider && route.model === model
  if (matches(current) || (current.route === null && previous.length === 0)) {
    const updated = countRequest(current, { provider, model }, usage, event.time)
    return updated === current ? state : { ...state, current: updated }
  }
  const selected = previous.find(matches) ?? emptyHistory(current.inheritedEvents)
  const older = previous.filter(history => history !== selected)
  if (current.route !== null) {
    // 离开路由即结束可比较的连续区间，即使下一条消息没有用量。
    older.unshift({
      ...current,
      lastTokens: null,
      compactions: { ...current.compactions, startedAt: null },
      reread: { ...current.reread, left: 0 },
    })
  }
  return {
    current: countRequest(selected, { provider, model }, usage, event.time),
    previous: older.slice(0, MAX_ROUTES - 1),
  }
}

/** 摘要事件中的模型负责写摘要；压缩前后的上下文用量归前一条主请求的路由。 */
function withCompaction(state: RequestHistory, event: SessionEvent): RequestHistory {
  if (state.route === null) return state
  const { compactions } = state
  switch (event.type) {
    case 'compaction/start':
      return { ...state, compactions: { ...compactions, startedAt: event.time } }
    case 'compaction/summary': {
      const { contextTokens } = event.data
      return {
        ...state,
        lastTokens: null,
        compactions: {
          ...compactions,
          count: compactions.count + 1,
          ...contextTokens === undefined ? {} : {
            sized: compactions.sized + 1,
            beforeTokens: compactions.beforeTokens + Math.round(contextTokens.before),
            afterTokens: compactions.afterTokens + Math.round(contextTokens.after),
          },
        },
        reread: { ...state.reread, left: REREAD_REQUESTS },
      }
    }
    case 'compaction/end': {
      const { startedAt } = compactions
      if (startedAt === null) return state
      const completed = event.data.error === undefined
        ? { timed: compactions.timed + 1, waitMs: compactions.waitMs + Math.max(0, Math.round(event.time - startedAt)) }
        : {}
      return { ...state, compactions: { ...compactions, ...completed, startedAt: null } }
    }
    case 'compaction/prune':
      return state.lastTokens === null ? state : { ...state, lastTokens: null }
    default:
      return state
  }
}

/** 仅宿主可读的会话统计；旧版本缺少逐路由计数，须从日志重建。 */
export const requestHistoryDefinition = {
  key: REQUEST_HISTORY_KEY,
  stateVersion: 2,
  stateSchema: sessionHistorySchema,
  init: (_header, inheritedEventCount): SessionHistory => ({
    current: emptyHistory(inheritedEventCount), previous: [],
  }),
  apply: (state, event) => {
    if (event.seq < state.current.inheritedEvents) return state
    if (event.type === 'assistant/message') return withRequest(state, event)
    const current = withCompaction(state.current, event)
    return current === state.current ? state : { ...state, current }
  },
} satisfies ProjectionDefinition<typeof REQUEST_HISTORY_KEY, SessionHistory>
