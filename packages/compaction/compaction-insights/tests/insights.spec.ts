/** Scores and compared sizes of one model. */

import { describe, expect, it } from 'vitest'
import type { CompactionBalance } from '@deepseek-ai/dsh-compaction'
import { describeModel, type ModelSizes } from '../src/insights.ts'
import type { InsightScoreKind, ModelInsight } from '../src/types.ts'
import { historyOf, Log } from './log.ts'

const BALANCE: CompactionBalance = { keepRecent: 'standard', keepUserMessages: 'standard', background: true, trimToolResults: true }

const LARGE: ModelSizes = { contextWindow: 1_000_000, defaultTokens: 256_000, largestTokens: 850_000, currentTokens: 256_000 }
const WIDE = { ...LARGE, contextWindow: 1_048_576, largestTokens: 900_000, currentTokens: 900_000 }
const UNTRIMMED = { ...BALANCE, trimToolResults: false }

/** 按可复用前缀的命中比例记录缓存，null 表示供应商未上报。 */
function session(requests: number, start: number, growth: number, hit: number | null = 1): Log {
  const log = new Log()
  for (let index = 0; index < requests; index += 1) {
    const prompt = start + index * growth
    const prefix = index === 0 ? 0 : prompt - growth
    log.answer(prompt, hit === null ? {} : { cached: prefix * hit })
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
    const insight = await describeSessions([session(60, 20_000, 500)])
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
    const insight = await describeSessions([session(60, 20_000, 500, null)])
    expect(insight.cachedShare).toBeUndefined()
    expect(insight.score?.parts.map(part => part.kind)).toEqual(['start', 'pace', 'size'])
    expect(insight.score?.total).toBe(100)
  })

  it('allows a smaller size when trimming alone saves more than 5%', async () => {
    const { sizes } = await describeSessions([session(60, 20_000, 1_000)])
    expect(sizes?.betterTokens).toBe(65_000)
    const best = sizes?.compared.find(size => size.tokens === sizes.betterTokens)
    expect(best?.cost).toBeLessThan(0.95)
    expect(best?.summaries).toBe(0)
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

  it.each([
    [0, 0.3839], [0.5, 0.4089], [1, 0.5934], [null, 0.5934],
  ] as const)('prices the reusable prefix at a measured hit rate of %s', async (hit, expected) => {
    const { sizes } = await describeSessions([session(50, 15_000, 17_000, hit)], WIDE, 'test-model', UNTRIMMED)
    expect(sizes?.compared.find(size => size.tokens === 256_000)?.cost).toBeCloseTo(expected, 4)
  })

  it.each([['zhipuai', 0.4685], ['zai', 0.5016]] as const)('prices the same model through its %s route', async (provider, expected) => {
    const route = { provider, model: 'glm-5.4' }
    const histories = [{ ...historyOf(session(50, 15_000, 17_000)), route }]
    const { sizes } = await describeModel({ ...route, histories }, WIDE, UNTRIMMED, 50)
    expect(sizes?.compared.find(size => size.tokens === 256_000)?.cost).toBeCloseTo(expected, 4)
  })

  it('does not count missing cache reports as misses', async () => {
    const log = new Log().answer(15_000).answer(32_000, { cached: 15_000 })
    for (let i = 2; i < 50; i += 1) log.answer(15_000 + 17_000 * i)
    const insight = await describeSessions([log], WIDE, 'test-model', UNTRIMMED)
    expect(insight.cachedShare).toBeCloseTo(15_000 / 32_000)
    expect(insight.sizes?.compared.find(size => size.tokens === 256_000)?.cost).toBeCloseTo(0.5934, 4)
  })

  it('accepts a 20-request gap and prefers the largest size within 5% of the cheapest eligible size', async () => {
    const { sizes } = await describeSessions([session(400, 20_000, 4_000)])
    expect(sizes?.roomyTokens).toBe(70_000)
    expect(sizes?.betterTokens).toBe(75_000)
    expect(sizes?.compared[0]?.cost).toBeLessThan(sizes?.compared.find(size => size.tokens === 70_000)?.cost ?? 0)
  })

  it('does not recommend a cheaper default with summaries only 12 requests apart', async () => {
    const { sizes } = await describeSessions([session(50, 15_000, 17_000)], WIDE, 'test-model', UNTRIMMED)
    // 256K 在第 15、27、39 步写摘要，400K 在第 23、43 步写摘要。
    expect(sizes?.compared.find(size => size.tokens === 256_000)?.summaries).toBe(3)
    expect(sizes?.roomyTokens).toBe(400_000)
    expect(sizes?.betterTokens).toBeGreaterThanOrEqual(400_000)
  })

  it('checks each candidate even when the next larger size leaves a shorter gap', async () => {
    const log = new Log()
    let prompt = 15_000
    for (let i = 0; i < 60; i += 1) {
      log.answer(prompt, { cached: 0 })
      prompt += i === 35 || i === 45 ? 20_000 : 2_000
    }
    // 65K 的摘要间隔为 23 步，70K 的摘要间隔为 10 步。
    const { sizes } = await describeSessions([log], { ...LARGE, currentTokens: 850_000 })
    expect(sizes?.betterTokens).toBe(65_000)
  })

  it('offers no recommendation if every size triggers summaries too close together', async () => {
    const medium: ModelSizes = { contextWindow: 128_000, defaultTokens: 90_154, largestTokens: 100_000, currentTokens: 100_000 }
    const { sizes } = await describeSessions([session(400, 20_000, 4_000)], medium, 'test-model', UNTRIMMED)
    expect(sizes?.compared.length).toBeGreaterThan(1)
    expect(sizes?.roomyTokens).toBeUndefined()
    expect(sizes?.betterTokens).toBeUndefined()
  })

  it.each([true, false])('recommends a larger size for short bursts with trimming set to %s', async (trimToolResults) => {
    const logs = Array.from({ length: 10 }, () => session(6, 15_000, 50_000))
    const { sizes } = await describeSessions(logs, LARGE, 'test-model', { ...BALANCE, trimToolResults })
    expect(sizes?.betterTokens).toBe(275_000)
    const best = sizes?.compared.find(size => size.tokens === sizes.betterTokens)
    expect(best?.cost).toBeCloseTo(trimToolResults ? 0.9081 : 0.8681, 4)
    expect(best?.summaries).toBe(0)
    expect(sizes?.compared.at(-1)).toEqual({ tokens: 850_000, cost: best?.cost, summaries: 0 })
  })

  it.each([[76_000, 400_000], [156_000, 800_000]] as const)(
    'recommends the first size covering the full replay with %d tokens added per request', async (growth, expected) => {
      const logs = Array.from({ length: 10 }, () => session(6, 15_000, growth))
      const { sizes } = await describeSessions(logs, LARGE, 'test-model', UNTRIMMED)
      expect(sizes?.betterTokens).toBe(expected)
    },
  )

  it('does not recommend a larger size when the saving falls below 5%', async () => {
    const logs = [session(6, 15_000, 50_000), ...Array.from({ length: 44 }, () => session(1, 15_000, 0))]
    const { sizes } = await describeSessions(logs)
    expect(sizes?.compared.at(-1)?.cost).toBeCloseTo(0.9679, 4)
    expect(sizes?.betterTokens).toBeUndefined()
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
    expect(compared).toEqual(expect.arrayContaining([123_456, 256_000, 400_000, 800_000]))
    expect(compared.at(-1)).toBe(850_000)
    expect(new Set(compared).size).toBe(compared.length)
  })

  it('bounds candidate count even on very large windows with a deployment-specific default', async () => {
    const wide = { ...LARGE, contextWindow: 1_000_000_000, largestTokens: 950_000_000, defaultTokens: 300_000, currentTokens: 500_000 }
    const { sizes } = await describeSessions([session(60, 15_000, 2_000)], wide)
    const compared = sizes?.compared.map(size => size.tokens) ?? []
    expect(compared.length).toBeLessThan(50)
    expect(compared).toEqual(expect.arrayContaining([256_000, 300_000, 400_000, 500_000, 800_000, 950_000_000]))
  })

  it('does not suggest a deployment default above the largest selectable size', async () => {
    const model = { ...LARGE, contextWindow: 320_000, defaultTokens: 285_000, largestTokens: 256_000 }
    const logs = Array.from({ length: 10 }, () => session(6, 15_000, 50_000))
    const { sizes } = await describeSessions(logs, model, 'test-model', UNTRIMMED)
    expect(sizes?.compared.at(-1)?.tokens).toBe(256_000)
    expect(sizes?.betterTokens).toBeUndefined()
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
