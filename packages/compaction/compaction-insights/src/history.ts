/**
 * Token counts of one Session's requests, folded from its log.
 *
 * The state holds counts only, and its size does not grow with the Session.
 */

import { z } from 'zod'
// Type-only: the compaction events in the Session event map.
import type {} from '@deepseek-ai/dsh-compaction'
import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'

/** Key of the Host-only Session state. */
export const REQUEST_HISTORY_KEY = 'compactionRequestHistory'

/** Most entries of the growth record; a longer Session adds up more requests in each entry. */
const MAX_GROWTH_ENTRIES = 128

/** Requests after a compaction in which the model reads files again that the summary left out. */
export const REREAD_REQUESTS = 5

const count = z.number().int().nonnegative()

const requestHistorySchema = z.object({
  /** Events in front of the Session's own ones, which another Session already counts. */
  inheritedEvents: count,
  /** Provider and model of the newest request. */
  route: z.object({ provider: z.string(), model: z.string() }).strict().nullable(),
  /** Time of the newest request. */
  lastTime: z.number(),
  requests: count,
  /** All input tokens, including those read from the prompt cache. */
  inputTokens: count,
  /** Input tokens read from the prompt cache; `null` while no request reported any. */
  cachedTokens: count.nullable(),
  /** Input tokens of the first request. */
  firstTokens: count.nullable(),
  /** Input tokens of the newest request; `null` when what follows cannot be compared with it. */
  lastTokens: count.nullable(),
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

/** Token counts of one Session's requests. */
export type RequestHistory = z.infer<typeof requestHistorySchema>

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

/** Count one answered request. */
function withRequest(
  state: RequestHistory, route: NonNullable<RequestHistory['route']>, usage: TokenUsage, time: number,
): RequestHistory {
  const prompt = promptTokens(usage)
  if (prompt === 0) return state
  const sameModel = state.route?.provider === route.provider && state.route.model === route.model
  const grown = sameModel && state.lastTokens !== null ? Math.max(0, prompt - state.lastTokens) : undefined
  const { reread } = state
  return {
    ...state,
    route: sameModel ? state.route : route,
    lastTime: time,
    requests: state.requests + 1,
    inputTokens: state.inputTokens + prompt,
    cachedTokens: usage.cacheReadTokens === undefined ? state.cachedTokens : (state.cachedTokens ?? 0) + usage.cacheReadTokens,
    firstTokens: state.firstTokens ?? prompt,
    lastTokens: prompt,
    growth: state.requests === 0 ? state.growth : withGrowth(state.growth, grown ?? 0),
    reread: grown === undefined || reread.left === 0
      ? reread
      : { requests: reread.requests + 1, tokens: reread.tokens + grown, left: reread.left - 1 },
  }
}

/** The Host-only `compactionRequestHistory` state. */
export const requestHistoryDefinition = {
  key: REQUEST_HISTORY_KEY,
  stateVersion: 1,
  stateSchema: requestHistorySchema,
  init: (_header, inheritedEventCount): RequestHistory => ({
    inheritedEvents: inheritedEventCount,
    route: null,
    lastTime: 0,
    requests: 0,
    inputTokens: 0,
    cachedTokens: null,
    firstTokens: null,
    lastTokens: null,
    growth: { requestsPerEntry: 1, entries: [], openRequests: 0, openTokens: 0 },
    compactions: { count: 0, sized: 0, beforeTokens: 0, afterTokens: 0, timed: 0, waitMs: 0, startedAt: null },
    reread: { requests: 0, tokens: 0, left: 0 },
  }),
  apply: (state, event) => {
    if (event.seq < state.inheritedEvents) return state
    const { compactions } = state
    switch (event.type) {
      case 'assistant/message': {
        const { usage, message: { source: { provider, model } } } = event.data
        return usage === undefined ? state : withRequest(state, { provider, model }, usage, event.time)
      }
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
  },
} satisfies ProjectionDefinition<typeof REQUEST_HISTORY_KEY, RequestHistory>
