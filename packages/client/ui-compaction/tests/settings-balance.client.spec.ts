/** The presets, the published advice for single models, and how staged settings become an estimate. */

import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { RemoteError, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import type { CompactionModelFacts } from '@deepseek-ai/dsh-compaction-control/types'
import { costEffect } from '../src/client/settings/balance/effects.ts'
import { estimateRun } from '@deepseek-ai/dsh-compaction-insights/estimate'
import { inputPrices, sizeAdvice } from '@deepseek-ai/dsh-compaction-insights/model-advice'
import { ModelFactsReader } from '../src/client/settings/balance/model-facts.ts'
import { advisedModels, estimatedModel, EXAMPLE_MODEL, planOf, providersWithAdvice } from '../src/client/settings/balance/plan.ts'
import { BALANCE_PRESETS, presetOfBalance } from '../src/client/settings/balance/presets.ts'
import type { OwnSize } from '../src/client/settings/sizes.ts'
import { LARGE, MEDIUM, MINI, t, TINY, UNKNOWN } from './settings-harness.client.ts'

const ROUTE = { provider: 'openai', model: 'gpt-5.6' }

describe('presets', () => {
  it('finds the preset that every staged choice matches', () => {
    for (const [name, preset] of Object.entries(BALANCE_PRESETS)) expect(presetOfBalance({ ...preset })).toBe(name)
    expect(presetOfBalance({ ...BALANCE_PRESETS.cheaper, compactAt: '200k' })).toBeUndefined()
    expect(presetOfBalance({ ...BALANCE_PRESETS.balanced, trimToolResults: false })).toBeUndefined()
  })

  it.each([LARGE, MINI, MEDIUM])('the cheaper one costs less than the default on a window of $contextWindow', (facts) => {
    const cost = (name: keyof typeof BALANCE_PRESETS): number => estimateRun(planOf(ROUTE, facts, BALANCE_PRESETS[name], [])!).cost
    expect(cost('cheaper')).toBeLessThan(cost('balanced'))
  })
})

describe('sizeAdvice', () => {
  it('stays below a price step that the default would pass', () => {
    expect(sizeAdvice('grok-4.7', 256_000)).toMatchObject([{ size: '190k', reason: 'price', figures: { above: 200_000, factor: 2 } }])
    expect(sizeAdvice('claude-haiku-5-5-20261001', 256_000)).toMatchObject([{ size: '95k', figures: { above: 100_000, factor: 5 } }])
    expect(sizeAdvice('grok-4.7', 90_000)).toEqual([])
  })

  it('leaves the default alone where it stays below the step, or where nothing is published', () => {
    expect(sizeAdvice('gpt-5.6', 256_000)).toEqual([])
    expect(sizeAdvice('qwen3:8b', 256_000)).toEqual([])
    expect(inputPrices('qwen3:8b')).toEqual({ cached: 0.1 })
  })

  it('offers a size for accuracy where a paper measured it', () => {
    expect(sizeAdvice('deepseek-v4-pro', 256_000)).toMatchObject([{ size: '128k', reason: 'accuracy', figures: { short: 92, long: 82 } }])
    expect(sizeAdvice('deepseek-v4-pro', 128_000)).toEqual([])
  })

  it('reads the id of a router like the vendor\'s own, and the longer name first', () => {
    expect(sizeAdvice('x-ai/grok-4.7', 256_000)).toEqual(sizeAdvice('grok-4-7', 256_000))
    expect(inputPrices('openai/gpt-6.2-sol').cached).toBe(0.05)
    expect(inputPrices('gpt-6-sol').cached).toBe(0.1)
  })
})

describe('advisedModels', () => {
  const groups = [
    { id: 'router', name: 'Router', models: [
      { id: 'x-ai/grok-4.7', name: 'Grok 4.7' }, { id: 'x-ai/grok-4.6', name: 'Grok 4.6' }, { id: 'x-ai/grok-4.5', name: 'Grok 4.5' },
    ] },
    { id: 'openai', name: 'OpenAI', models: [{ id: 'gpt-5.6', name: 'GPT-5.6' }] },
  ]
  const facts = (model: string, defaultThresholdTokens: number): CompactionModelFacts => ({ ...LARGE, model, defaultThresholdTokens })

  it('asks for the providers with published advice and joins models that share a size', () => {
    // GPT-5.6 passes its price step only where a deployment raised the default.
    expect(providersWithAdvice(groups)).toEqual(['router', 'openai'])
    const read = new Map([['router', [facts('x-ai/grok-4.7', 256_000), facts('x-ai/grok-4.6', 256_000), facts('x-ai/grok-4.5', 90_000)]]])
    expect(advisedModels(groups, read)).toMatchObject([
      { provider: 'router', models: ['x-ai/grok-4.7', 'x-ai/grok-4.6'], advice: { size: '190k' } },
    ])
    expect(advisedModels(groups, new Map())).toEqual([])
  })
})

describe('planOf', () => {
  it('takes the size of the model before the one for every model', () => {
    const choice = { ...BALANCE_PRESETS.balanced, compactAt: '300k' }
    const threshold = (...sizes: readonly OwnSize[]): number | undefined => planOf(ROUTE, LARGE, choice, sizes)?.thresholdTokens
    expect(planOf(ROUTE, LARGE, choice, [])).toMatchObject({ defaultThresholdTokens: 256_000, contextWindow: 1_000_000 })
    expect(threshold()).toBe(300_000)
    expect(threshold({ provider: 'openai', value: '200k' })).toBe(200_000)
    expect(threshold({ provider: 'openai', value: '200k' }, { ...ROUTE, value: '100k' })).toBe(100_000)
    expect(threshold({ provider: 'other', value: '200k' })).toBe(300_000)
  })

  it('takes a chosen size for the usual one of a model without a default', () => {
    const { defaultThresholdTokens: _none, ...facts } = LARGE
    expect(planOf(ROUTE, facts, { ...BALANCE_PRESETS.balanced, compactAt: '200k' }, [])).toMatchObject({
      thresholdTokens: 200_000, defaultThresholdTokens: 200_000,
    })
  })

  it('has no plan for a model that does not compact by size', () => {
    expect(planOf(ROUTE, TINY, BALANCE_PRESETS.balanced, [])).toBeUndefined()
    expect(planOf(ROUTE, UNKNOWN, BALANCE_PRESETS.balanced, [])).toBeUndefined()
  })
})

describe('estimatedModel', () => {
  it('uses the example until the model\'s window is known', () => {
    expect(estimatedModel(undefined, new Map())).toEqual({ route: undefined, facts: EXAMPLE_MODEL, example: true })
    expect(estimatedModel(ROUTE, new Map())).toMatchObject({ facts: { model: 'gpt-5.6', contextWindow: 1_000_000 }, example: true })
    expect(estimatedModel(ROUTE, new Map([['openai', [MINI, LARGE]]]))).toEqual({ route: ROUTE, facts: LARGE, example: false })
    expect(estimatedModel({ provider: 'openai', model: 'unknown' }, new Map([['openai', [UNKNOWN]]])).example).toBe(true)
  })
})

describe('costEffect', () => {
  it('names the difference in steps of 5%', () => {
    expect([89, 102, 113].map(cost => costEffect(t, cost, 100))).toEqual(['about 10% less', 'unchanged', 'about 15% more'])
  })
})

describe('ModelFactsReader', () => {
  function reader() {
    const ctx = new Context()
    const describeProvider = vi.fn((provider: string) => Promise.resolve({ ok: true, value: { provider, models: [MINI] } } as object))
    void new TestRemote(ctx, { compactionControl: { describeProvider } })
    return { facts: new ModelFactsReader(ctx), describeProvider }
  }

  it('reads each provider once, and again after a change', async () => {
    const { facts, describeProvider } = reader()
    facts.ensure(['openai', 'openai'])
    facts.ensure(['openai'])
    await vi.waitFor(() => { expect(facts.store.getSnapshot().get('openai')).toEqual([MINI]) })
    expect(describeProvider).toHaveBeenCalledTimes(1)
    describeProvider.mockResolvedValueOnce({ ok: true, value: { provider: 'openai', models: [LARGE] } })
    facts.refresh()
    await vi.waitFor(() => { expect(facts.store.getSnapshot().get('openai')).toEqual([LARGE]) })
  })

  it('drops an answer that a later read replaced, and every answer after it ended', async () => {
    const { facts, describeProvider } = reader()
    const slow = Promise.withResolvers<object>()
    describeProvider.mockReturnValueOnce(slow.promise)
    facts.ensure(['openai'])
    facts.refresh()
    await vi.waitFor(() => { expect(facts.store.getSnapshot().size).toBe(1) })
    slow.resolve({ ok: true, value: { provider: 'openai', models: [LARGE] } })
    await slow.promise
    expect(facts.store.getSnapshot().get('openai')).toEqual([MINI])
    const before = facts.store.getSnapshot()
    facts.refresh()
    facts.dispose()
    await Promise.resolve()
    expect(facts.store.getSnapshot()).toBe(before)
  })

  it('keeps an empty list for a provider that cannot be described', async () => {
    const { facts, describeProvider } = reader()
    describeProvider.mockResolvedValueOnce({
      ok: false, error: new RemoteError('compaction-control/models-unavailable', 'down', { provider: 'gone' }),
    })
    facts.ensure(['gone'])
    await vi.waitFor(() => { expect(facts.store.getSnapshot().get('gone')).toEqual([]) })
  })
})
