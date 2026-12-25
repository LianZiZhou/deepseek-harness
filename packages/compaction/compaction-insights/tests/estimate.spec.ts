/** The estimate of the settings page against simulations of the shipped backend with the same load. */

import { describe, expect, it } from 'vitest'
import { ESTIMATED_STEPS, estimateRun, keptTokens, TYPICAL_LOAD, type RunLoad, type RunPlan } from '@deepseek-ai/dsh-compaction-insights/estimate'
import type { CompactionBalance } from '@deepseek-ai/dsh-compaction'

const STANDARD: CompactionBalance = { keepRecent: 'standard', keepUserMessages: 'standard', background: true, trimToolResults: true }

/** The default choice on a 200K window. */
const PLAN: RunPlan = {
  ...STANDARD, contextWindow: 200_000, thresholdTokens: 151_200, defaultThresholdTokens: 151_200, prices: { cached: 0.1 },
}

function plan(contextWindow: number, thresholdTokens: number, choice: Partial<RunPlan> = {}): RunPlan {
  return { ...PLAN, contextWindow, thresholdTokens, defaultThresholdTokens: thresholdTokens, ...choice }
}

/** Price per request in thousands of plain input tokens. */
function perStep(choice: RunPlan): number {
  return estimateRun(choice).cost / ESTIMATED_STEPS / 1_000
}

/** Mean of two runs of the real backend: summaries, and the price per step with cached input at 2.5% and at 10%. */
const SIMULATED: readonly (readonly [name: string, plan: RunPlan, summaries: number, cheap: number, usual: number])[] = [
  ['1M', plan(1_000_000, 256_000), 2, 10.1, 22.6],
  ['256K', plan(256_000, 201_600), 3, 9.8, 20.3],
  ['200K', PLAN, 5, 9.8, 18.0],
  ['200K with a long reply', plan(200_000, 122_400), 7, 9.3, 16.1],
  ['128K', plan(128_000, 90_154), 11, 9.2, 14.3],
  ['1M at 400K', plan(1_000_000, 400_000), 1, 11.1, 28.9],
  ['1M untrimmed', plan(1_000_000, 256_000, { trimToolResults: false }), 4.5, 9.3, 21.0],
  ['200K untrimmed', { ...PLAN, trimToolResults: false }, 9.5, 8.7, 16.3],
  ['128K untrimmed', plan(128_000, 90_154, { trimToolResults: false }), 18.5, 8.8, 13.7],
  ['200K without recent steps', { ...PLAN, keepRecent: 'none' }, 3.3, 8.7, 16.4],
  ['128K without recent steps', plan(128_000, 90_000, { keepRecent: 'none' }), 7.3, 8.4, 13.2],
]

describe('estimateRun', () => {
  it.each(SIMULATED)('stays near the simulated backend: %s', (_name, choice, summaries, cheap, usual) => {
    expect(Math.abs(estimateRun(choice).summaries.length - summaries)).toBeLessThanOrEqual(Math.max(1, summaries * 0.15))
    for (const [cached, simulated] of [[0.025, cheap], [0.1, usual]] as const) {
      expect(Math.abs(perStep({ ...choice, prices: { cached } }) / simulated - 1)).toBeLessThan(0.15)
    }
  })

  it.each([
    ['no trimming on 1M', plan(1_000_000, 256_000), { trimToolResults: false }, 0.93],
    ['no trimming on 200K', PLAN, { trimToolResults: false }, 0.91],
    ['no recent steps on 200K', PLAN, { keepRecent: 'none' }, 0.94],
    ['fewer recent steps on 128K', plan(128_000, 90_154), { keepRecent: 'less' }, 0.94],
  ] as const)('differs from the default about as much as the simulated backend does: %s', (_name, usual, change, ratio) => {
    expect(Math.abs(perStep({ ...usual, ...change }) / perStep(usual) - ratio)).toBeLessThan(0.06)
  })

  it('returns one size for each request, and none above the threshold by more than a step', () => {
    const run = estimateRun(PLAN)
    expect(run.sizes).toHaveLength(ESTIMATED_STEPS)
    expect(run.largest).toBe(Math.max(...run.sizes))
    expect(run.largest).toBeLessThan(151_200)
    expect(run.summaries.every(step => (run.sizes[step] ?? 0) < (run.sizes[step - 1] ?? 0))).toBe(true)
  })

  it('charges the higher price only above a price step', () => {
    const flat = estimateRun(plan(1_000_000, 256_000)).cost
    const tiered = (above: number): number =>
      estimateRun(plan(1_000_000, 256_000, { prices: { cached: 0.1, tier: { above, factor: 2 } } })).cost
    expect(tiered(272_000)).toBe(flat)
    expect(tiered(200_000)).toBeGreaterThan(flat * 1.2)
    expect(tiered(200_000)).toBeLessThan(flat * 2)
  })

  it.each([[false, 200_000], [true, 400_000]] as const)('applies a tier at its boundary only when inclusive is %s', (inclusive, expected) => {
    const prices = { cached: 0.1, tier: { above: 200_000, factor: 2, inclusive } }
    const load = { fixed: 200_000, opening: 0, reread: 0, steps: [{ text: 0, trimmable: 0, words: 0 }] }
    expect(estimateRun(plan(1_000_000, 256_000, { prices }), load).cost).toBe(expected)
  })

  it('starts later where the prompt and the tools fill most of the size', () => {
    expect(estimateRun(plan(200_000, 20_000)).largest).toBeGreaterThan(20_000)
  })
})

describe('estimateRun with a recorded task', () => {
  const task: RunLoad = {
    fixed: 20_000, opening: 0, reread: 0, steps: Array.from({ length: 60 }, () => ({ text: 1_000, trimmable: 1_000, words: 0 })),
  }

  it('prices a task that never compacts by its growing requests', () => {
    // Request i holds 20,000 + 2,000·i tokens, of which all but the newest 2,000 come from the cache.
    const run = estimateRun(plan(1_000_000, 256_000), task)
    expect(run.summaries).toEqual([])
    expect(run.sizes.slice(0, 3)).toEqual([20_000, 22_000, 24_000])
    expect(run.largest).toBe(20_000 + 59 * 2_000)
    const cached = run.sizes.slice(0, -1).reduce((sum, size) => sum + size, 0)
    expect(run.cost).toBeCloseTo(20_000 + 59 * 2_000 + cached * 0.1)
  })

  it('adds what the model reads again after each summary', () => {
    const small = plan(200_000, 60_000, { trimToolResults: false })
    const plain = estimateRun(small, task)
    const reread = estimateRun(small, { ...task, reread: 10_000 })
    expect(plain.summaries.length).toBeGreaterThan(0)
    expect(reread.summaries.length).toBeGreaterThanOrEqual(plain.summaries.length)
    expect(reread.cost - plain.cost).toBeGreaterThan(10_000)
  })

  it('stops cutting results once enough of the size is free', () => {
    const load: RunLoad = { ...TYPICAL_LOAD, steps: Array.from({ length: 120 }, () => ({ text: 100, trimmable: 4_000, words: 0 })) }
    const run = estimateRun(plan(1_000_000, 256_000), load)
    const drops = run.sizes.flatMap((size, index) => size < (run.sizes[index - 1] ?? 0) ? [(run.sizes[index - 1] ?? 0) - size] : [])
    expect(run.summaries).toEqual([])
    expect(drops.length).toBeGreaterThan(0)
    for (const drop of drops) expect(drop).toBeLessThan(200_000)
  })

  it('has no request without a step', () => {
    expect(estimateRun(PLAN, { ...TYPICAL_LOAD, steps: [] })).toEqual({ sizes: [], summaries: [], largest: 0, cost: 0 })
  })
})

describe('keptTokens', () => {
  it('gives the repeated messages the budgets of the backend', () => {
    expect(keptTokens(plan(1_000_000, 256_000))).toEqual({ fixed: 15_000, summary: 4_000, words: 16_384, recent: 32_768 })
    expect(keptTokens(plan(1_000_000, 256_000, { keepRecent: 'less', keepUserMessages: 'more' })))
      .toEqual({ fixed: 15_000, summary: 4_000, words: 32_768, recent: 8_192 })
    expect(keptTokens(plan(1_000_000, 256_000, { keepRecent: 'none' })).recent).toBe(0)
  })

  it('keeps the user message budget at 128K while halving the recent dialogue budget', () => {
    const half = plan(1_048_576, 128_000, { defaultThresholdTokens: 256_000 })
    expect(keptTokens(half)).toMatchObject({ words: 16_384, recent: 16_384 })
    expect(keptTokens({ ...half, keepUserMessages: 'more' }).words).toBe(32_768)
    expect(keptTokens({ ...half, thresholdTokens: 64_000 }).words).toBe(10_240)
  })

  it('repeats the previewed user messages in the simulated request after a summary', () => {
    const choice = plan(1_048_576, 128_000, { defaultThresholdTokens: 256_000, keepRecent: 'none' })
    const task = {
      fixed: 15_000, opening: 0, reread: 0,
      steps: [
        { text: 100_000, trimmable: 0, words: 20_000 },
        { text: 15_000, trimmable: 0, words: 0 },
        { text: 0, trimmable: 0, words: 0 },
      ],
    }
    expect(estimateRun(choice, task).sizes).toEqual([15_000, 115_000, 15_000 + 4_000 + 16_384 + 15_000])
  })

  it('limits the combined budgets to the room available after a summary', () => {
    const small = keptTokens(plan(64_000, 30_000))
    expect(small.words + small.recent).toBeLessThanOrEqual((30_000 - 19_000) / 2 + 1)
  })
})
