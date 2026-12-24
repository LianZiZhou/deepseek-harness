/** Token counts folded from a Session log. */

import { describe, expect, it } from 'vitest'
import { SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import { requestHistoryDefinition } from '../src/history.ts'
import { header, historyOf, Log, ROUTE } from './log.ts'

describe('request history', () => {
  it('counts all input, the cached part, and the growth between requests', () => {
    const history = historyOf(new Log().answer(10_000).answer(12_000, { cached: 10_000 }).answer(15_500, { cached: 12_000 }))
    expect(history).toMatchObject({
      route: ROUTE, requests: 3, inputTokens: 37_500, cachedTokens: 22_000, firstTokens: 10_000, lastTokens: 15_500, lastTime: 4_000,
      growth: { requestsPerEntry: 1, entries: [2_000, 3_500] },
    })
  })

  it('counts tokens written to the prompt cache as input', () => {
    const usage = { inputTokens: 100, outputTokens: 5, cacheReadTokens: 2_000, cacheWriteTokens: 900 }
    expect(historyOf(new Log().answer(0, { usage }))).toMatchObject({ inputTokens: 3_000, cachedTokens: 2_000, firstTokens: 3_000 })
  })

  it('says that no request reported the cache', () => {
    expect(historyOf(new Log().answer(10_000)).cachedTokens).toBeNull()
  })

  it('leaves out answers without a token count', () => {
    const history = historyOf(new Log().answer(0, { usage: null }).answer(0, { usage: { inputTokens: 0, outputTokens: 0 } }))
    expect(history).toMatchObject({ requests: 0, firstTokens: null, route: null })
  })

  it('leaves out events that another Session already counts', () => {
    const log = new Log().answer(10_000).answer(12_000).answer(20_000)
    expect(historyOf(log, 2)).toMatchObject({ requests: 1, firstTokens: 20_000, growth: { entries: [] } })
  })

  it('does not take a smaller request, another model, or a compaction for growth', () => {
    const other = { provider: 'test', model: 'other-model' }
    const smaller = historyOf(new Log().answer(10_000).answer(8_000).answer(9_000))
    expect(smaller.growth.entries).toEqual([0, 1_000])
    const switched = historyOf(new Log().answer(10_000).answer(14_000, { route: other }).answer(15_000, { route: other }))
    expect(switched).toMatchObject({ route: other, growth: { entries: [0, 1_000] } })
    const compacted = historyOf(new Log().answer(10_000).compact({ before: 11_000, after: 5_000 }).answer(6_000).answer(6_500))
    expect(compacted.growth.entries).toEqual([0, 500])
    const pruned = new Log().answer(10_000)
    pruned.push({ type: 'compaction/prune', data: { shadowedRange: { start: SessionSeq(0), end: SessionSeq(0) }, shadowedSeqs: [], shadowedTokenCount: 5 } })
    expect(historyOf(pruned.answer(12_000)).growth.entries).toEqual([0])
  })

  it('adds up more requests in each entry of a long Session', () => {
    const log = new Log()
    for (let index = 0; index <= 1_001; index += 1) log.answer(10_000 + index * 100)
    const { growth, requests } = historyOf(log)
    expect(requests).toBe(1_002)
    expect(growth.requestsPerEntry).toBe(8)
    expect(growth.entries.length).toBeLessThan(128)
    expect(growth.entries.every(tokens => tokens === 800)).toBe(true)
    expect(growth.entries.length * 8 + growth.openRequests).toBe(1_001)
    expect(growth.openTokens).toBe(growth.openRequests * 100)
  })

  it('records the sizes and the duration of compactions', () => {
    const history = historyOf(new Log().answer(100_000)
      .compact({ before: 100_400.4, after: 20_000 }, { ms: 4_000 })
      .compact(undefined, { ms: 1_000 })
      .compact(undefined, { error: 'failed' }))
    expect(history.compactions).toEqual({
      count: 2, sized: 1, beforeTokens: 100_400, afterTokens: 20_000, timed: 2, waitMs: 5_000, startedAt: null,
    })
  })

  it('keeps the growth of the five requests after a compaction apart', () => {
    const log = new Log().answer(50_000).answer(51_000).compact({ before: 51_000, after: 10_000 }).answer(12_000)
    for (let index = 1; index <= 7; index += 1) log.answer(12_000 + index * 3_000)
    expect(historyOf(log).reread).toEqual({ requests: 5, tokens: 15_000, left: 0 })
  })

  it('counts no growth across results that were cut, and nothing for a cut before the next request', () => {
    const cut = { type: 'compaction/prune', data: {} } as Parameters<Log['push']>[0]
    const log = new Log().answer(50_000).push(cut)
    const once = historyOf(log)
    expect(once.lastTokens).toBeNull()
    expect(requestHistoryDefinition.apply(once, log.push(cut).events.at(-1)!)).toBe(once)
    expect(historyOf(log.answer(52_000)).growth.entries).toEqual([0])
  })

  it('ignores an end without a start and returns the same state for other events', () => {
    const state = historyOf(new Log().answer(10_000))
    const [end] = new Log().compact(undefined, { error: 'failed' }).events.slice(-1)
    const [turn] = new Log().push({ type: 'turn/start', data: { turn: 1 } }).events
    for (const event of [end, turn]) {
      expect(requestHistoryDefinition.apply(state, event as NonNullable<typeof event>)).toBe(state)
    }
  })

  it('accepts its own states from a stored checkpoint', () => {
    const { stateSchema, init } = requestHistoryDefinition
    const empty = init(header('scripted'), SessionLogOffset(3))
    expect(stateSchema.parse(JSON.parse(JSON.stringify(empty)))).toEqual(empty)
    const state = historyOf(new Log().answer(10_000).compact({ before: 9, after: 3 }).answer(12_000, { cached: 5 }))
    expect(stateSchema.parse(JSON.parse(JSON.stringify(state)))).toEqual(state)
  })
})
