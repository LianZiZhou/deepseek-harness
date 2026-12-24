/** Scores and compared sizes of one model. */

import { describe, expect, it } from 'vitest'
import type { CompactionBalance } from '@deepseek-ai/dsh-compaction'
import { describeModel, type ModelSizes } from '../src/insights.ts'
import type { InsightScoreKind, ModelInsight } from '../src/types.ts'
import { historyOf, Log } from './log.ts'

const BALANCE: CompactionBalance = { keepRecent: 'standard', keepUserMessages: 'standard', background: true, trimToolResults: true }

const LARGE: ModelSizes = { contextWindow: 1_000_000, defaultTokens: 256_000, largestTokens: 850_000, currentTokens: 256_000 }

/** One Session that starts at `start` and grows by `growth` with each request, all but the new part cached. */
function session(requests: number, start: number, growth: number, cached = true): Log {
  const log = new Log()
  for (let index = 0; index < requests; index += 1) {
    const prompt = start + index * growth
    log.answer(prompt, cached ? { cached: index === 0 ? 0 : prompt - growth } : {})
  }
  return log
}

function describeSessions(logs: readonly Log[], sizes: ModelSizes | undefined = LARGE, model = 'test-model', balance = BALANCE): Promise<ModelInsight> {
  return describeModel({ provider: 'test', model, histories: logs.map(log => historyOf(log)) }, sizes, balance, 50)
}

function points(insight: ModelInsight, kind: InsightScoreKind): number | undefined {
  return insight.score?.parts.find(part => part.kind === kind)?.points
}

describe('describeModel', () => {
  it('gives the plain figures without a score when there are few requests or no window', async () => {
    const few = await describeSessions([session(10, 20_000, 4_000)])
    expect(few).toMatchObject({ sessions: 1, requests: 10, startTokens: 20_000, growthTokens: 4_000, contextWindow: 1_000_000 })
    expect(few.score).toBeUndefined()
    expect(few.sizes).toBeUndefined()
    const unknown = await describeModel({ provider: 'test', model: 'gone', histories: [historyOf(session(60, 20_000, 4_000))] }, undefined, BALANCE, 50)
    expect(unknown.contextWindow).toBeUndefined()
    expect(unknown.score).toBeUndefined()
  })

  it('gives full points for a small start, a slow pace, and cached input', async () => {
    const insight = await describeSessions([session(60, 20_000, 1_000)])
    expect(insight.score).toEqual({
      total: 100,
      parts: [
        { kind: 'cache', points: 35, max: 35 }, { kind: 'start', points: 25, max: 25 },
        { kind: 'pace', points: 20, max: 20 }, { kind: 'size', points: 20, max: 20 },
      ],
    })
  })

  it('takes points for a large start, a fast pace, and input sent again', async () => {
    const small: ModelSizes = { contextWindow: 128_000, defaultTokens: 90_154, largestTokens: 100_000, currentTokens: 90_154 }
    const logs = Array.from({ length: 6 }, () => new Log())
    for (const log of logs) for (let index = 0; index < 10; index += 1) log.answer(40_000 + index * 4_480, { cached: 0 })
    const insight = await describeSessions(logs, small)
    expect(insight).toMatchObject({ cachedShare: 0, startTokens: 40_000, growthTokens: 4_480 })
    expect(points(insight, 'cache')).toBe(0)
    expect(points(insight, 'start')).toBe(0)
    // 3.5% of the window is halfway between 1% and 6%.
    expect(points(insight, 'pace')).toBe(10)
  })

  it('leaves the cache out of the score when the provider does not report it', async () => {
    const insight = await describeSessions([session(60, 20_000, 1_000, false)])
    expect(insight.cachedShare).toBeUndefined()
    expect(insight.score?.parts.map(part => part.kind)).toEqual(['start', 'pace', 'size'])
    expect(insight.score?.total).toBe(100)
  })

  it('finds a cheaper size for long Sessions and states what the size in use costs more', async () => {
    const insight = await describeSessions([session(400, 20_000, 4_000)], { ...LARGE, currentTokens: 850_000 })
    const { sizes } = insight
    expect(sizes?.compared.at(-1)).toEqual({ tokens: 850_000, cost: 1, summaries: 0 })
    expect(sizes?.betterTokens).toBeLessThanOrEqual(256_000)
    const better = sizes?.compared.find(size => size.tokens === sizes.betterTokens)
    expect(better?.cost).toBeLessThan(0.6)
    expect(better?.summaries).toBeGreaterThan(0)
    expect(points(insight, 'size')).toBe(0)
  })

  it('recommends no size that has to compact every few requests, even where that costs less', async () => {
    const { sizes } = await describeSessions([session(400, 20_000, 4_000)])
    // A compaction leaves about 57,000 tokens, and 20 requests add 80,000.
    expect(sizes?.roomyTokens).toBe(140_000)
    expect(sizes?.betterTokens).toBe(140_000)
    expect(sizes?.compared[0]?.cost).toBeLessThan(sizes?.compared.find(size => size.tokens === 140_000)?.cost ?? 0)
  })

  it('keeps the shipped size of a window without that much room', async () => {
    const medium: ModelSizes = { contextWindow: 128_000, defaultTokens: 90_154, largestTokens: 100_000, currentTokens: 100_000 }
    const { sizes } = await describeSessions([session(400, 20_000, 4_000)], medium)
    expect(sizes?.roomyTokens).toBe(90_154)
    expect([undefined, 90_154]).toContain(sizes?.betterTokens)
  })

  it('never recommends more than the shipped size', async () => {
    // Input from the cache costs next to nothing here, so the task is cheapest without any compaction.
    const { sizes } = await describeSessions([session(100, 20_000, 4_000)], { ...LARGE, currentTokens: 50_000 }, 'deepseek-flash')
    const cheapest = sizes?.compared.toSorted((left, right) => left.cost - right.cost)[0]
    expect(sizes?.compared.at(-1)?.tokens).toBeGreaterThan(256_000)
    expect(cheapest?.cost).toBeLessThan(1)
    expect(sizes?.betterTokens).toBeLessThanOrEqual(256_000)
  })

  it('recommends nothing when the Sessions never reach a size', async () => {
    const insight = await describeSessions([session(30, 10_000, 200), session(30, 10_000, 200)])
    expect(insight.sizes?.compared.every(size => size.cost === 1 && size.summaries === 0)).toBe(true)
    expect(insight.sizes?.betterTokens).toBeUndefined()
  })

  it('compares the size in use and the shipped one with others around them', async () => {
    const { sizes } = await describeSessions([session(60, 33_000, 1_000)], { ...LARGE, currentTokens: 123_456 })
    const compared = sizes?.compared.map(size => size.tokens) ?? []
    expect(compared).toEqual(compared.toSorted((left, right) => left - right))
    expect(compared[0]).toBe(85_000)
    expect(compared).toEqual(expect.arrayContaining([123_456, 256_000]))
    expect(compared.at(-1)).toBeLessThanOrEqual(384_000)
    expect(new Set(compared).size).toBe(compared.length)
  })

  it('compares up to the largest size of a model that has no shipped one', async () => {
    const small: ModelSizes = { contextWindow: 48_000, largestTokens: 30_000, currentTokens: 30_000 }
    const { sizes, score } = await describeSessions([session(60, 8_000, 500)], small)
    expect(sizes?.compared.map(size => size.tokens)).toEqual([20_000, 25_000, 30_000])
    expect(score?.parts).toHaveLength(4)
  })

  it('rates a model whose window has no room for a summary without comparing sizes', async () => {
    const insight = await describeSessions([session(60, 2_000, 10)], { contextWindow: 8_000, largestTokens: -500, currentTokens: 1 })
    expect(insight.sizes).toBeUndefined()
    expect(insight.score?.parts.map(part => part.kind)).toEqual(['cache', 'start', 'pace'])
  })

  it('takes no start from a Session without a request', async () => {
    const insight = await describeSessions([session(60, 20_000, 4_000), new Log()])
    expect(insight).toMatchObject({ requests: 60, startTokens: 20_000 })
    expect(insight.sizes?.compared.length).toBeGreaterThan(3)
  })

  it('averages compactions and what the model reads again', async () => {
    const log = new Log().answer(100_000)
    for (let round = 0; round < 3; round += 1) {
      log.compact({ before: 200_000 + round * 1_000, after: 30_000 }, { ms: 6_000 }).answer(32_000)
      for (let index = 1; index <= 25; index += 1) log.answer(32_000 + index * 2_000 + Math.min(index, 5) * 4_000)
    }
    const insight = await describeSessions([log])
    expect(insight.compactions).toEqual({ count: 3, beforeTokens: 201_000, afterTokens: 30_000, waitMs: 6_000 })
    expect(insight.sizes).toBeDefined()
  })

  it('counts a continued Session, but not its start', async () => {
    const inherited = new Log().answer(150_000).answer(152_000).answer(155_000)
    const fresh = session(60, 20_000, 2_000)
    const insight = await describeModel(
      { provider: 'test', model: 'test-model', histories: [historyOf(fresh), historyOf(inherited, 1)] }, LARGE, BALANCE, 50,
    )
    expect(insight).toMatchObject({ sessions: 2, requests: 62, startTokens: 20_000 })
    const alone = await describeModel({ provider: 'test', model: 'test-model', histories: [historyOf(inherited, 1)] }, LARGE, BALANCE, 1)
    expect(alone.startTokens).toBeUndefined()
    expect(alone.score?.parts.map(part => part.kind)).not.toContain('start')
  })
})
