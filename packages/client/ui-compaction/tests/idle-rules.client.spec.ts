/** Rules, checks, estimates, and texts of the idle surfaces. */

import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_IDLE_RULE } from '@deepseek-ai/dsh-idle-context/plan'
import type { IdleStatus, IdleStatusFrame } from '@deepseek-ai/dsh-idle-context/types'
import { IdleSettingsController } from '../src/client/settings/idle/controller.ts'
import { planAway, priceReturn } from '../src/client/settings/idle/estimate.ts'
import { durationLabel, elapsedLabel, PRESETS, valueLabel, type ValueField } from '../src/client/settings/idle/labels.ts'
import { valueProblem } from '../src/client/settings/idle/limits.ts'
import * as locales from '../src/client/settings/idle/locales.ts'
import { scopeModel } from '../src/client/settings/idle/preview-facts.ts'
import { clearWrite, effectiveRule, fieldWrite, ownScopes } from '../src/client/settings/idle/rules.ts'
import { createIdleSource, type IdleStream } from '../src/client/settings/idle/status-source.ts'
import { statusText } from '../src/client/settings/idle/status-text.ts'
import { idleForm, t } from './idle-harness.client.tsx'

const MINUTE = 60_000
const HOUR = 60 * MINUTE

describe('dictionaries', () => {
  const { zh, en, ja, es, fr, de, ru, pt } = locales
  const others: Readonly<Record<string, Readonly<Record<string, string>>>> = { en, ja, es, fr, de, ru, pt }
  const placeholders = (text: string | undefined) => [...(text ?? '').matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort()

  it.each(Object.keys(others))('%s has the keys and placeholders of zh', (language) => {
    const dictionary = others[language] ?? {}
    expect(Object.keys(dictionary)).toEqual(Object.keys(zh))
    for (const [key, text] of Object.entries(zh)) {
      expect(dictionary[key]?.trim(), key).toBeTruthy()
      expect(placeholders(dictionary[key]), key).toEqual(placeholders(text))
    }
  })
})

describe('rules', () => {
  const rules = {
    rule: { refresh: true },
    providers: { openai: { rule: { compact: true }, models: { 'a.b': { refresh: false } } }, empty: {}, 'constructor': { models: {} } },
  }

  it('takes each field from the most specific level that sets it', () => {
    expect(effectiveRule(rules, { provider: 'openai', model: 'a.b' })).toMatchObject({ refresh: false, compact: true })
    expect(effectiveRule(rules, { provider: 'openai', model: 'constructor' })).toMatchObject({ refresh: true, compact: true })
    expect(effectiveRule(rules, { provider: 'toString' })).toMatchObject({ refresh: true, compact: false })
  })

  it('lists the levels that set a field', () => {
    expect(ownScopes(rules)).toEqual([{ provider: 'openai' }, { provider: 'openai', model: 'a.b' }])
  })

  it('writes one field by path and removes a whole level', () => {
    const scope = { provider: 'openai', model: 'a.b' }
    expect(fieldWrite(rules, scope, 'refresh', false)).toEqual([])
    expect(fieldWrite(rules, scope, 'compactAfter', '1h'))
      .toEqual([{ op: 'set', path: ['providers', 'openai', 'models', 'a.b', 'compactAfter'], value: '1h' }])
    expect(fieldWrite(rules, scope, 'refresh', undefined))
      .toEqual([{ op: 'unset', path: ['providers', 'openai', 'models', 'a.b', 'refresh'] }])
    expect(clearWrite(rules, { provider: 'openai' })).toEqual([{ op: 'unset', path: ['providers', 'openai', 'rule', 'compact'] }])
    expect(clearWrite(rules, { provider: 'empty' })).toEqual([])
  })
})

describe('IdleSettingsController', () => {
  it('builds each write from the rules the one before it left', async () => {
    const form = idleForm()
    const { actions, store } = new IdleSettingsController(form.scope)
    actions.setField({ provider: 'openai' }, 'refresh', true)
    actions.setField({ provider: 'openai' }, 'refresh', true)
    actions.setField({ provider: 'openai' }, 'compact', false)
    actions.clearScope({ provider: 'openai' })
    actions.setMaxSessions(0)
    actions.setShowStatus(false)
    await vi.waitFor(() => { expect(store.getSnapshot().showStatus).toBe(false) })
    expect(form.mutate).toHaveBeenCalledTimes(5)
    expect(ownScopes(store.getSnapshot())).toEqual([])
    expect(store.getSnapshot().maxRefreshedSessions).toBe(0)
  })

  it.each([
    ['refused', () => Promise.resolve(false)],
    ['lost', () => Promise.reject(new Error('offline'))],
  ])('reports a write that was %s', async (_name, answer) => {
    const form = idleForm()
    const controller = new IdleSettingsController(form.scope)
    form.mutate.mockImplementationOnce(answer)
    controller.actions.setShowStatus(false)
    await vi.waitFor(() => { expect(controller.store.getSnapshot().failed).toBe(true) })
    controller.actions.setShowStatus(false)
    await vi.waitFor(() => { expect(controller.store.getSnapshot().failed).toBe(false) })
    controller[Symbol.dispose]()
  })
})

describe('typed values', () => {
  it('accepts every offered value', () => {
    for (const [field, values] of Object.entries(PRESETS)) {
      for (const value of values) {
        if (value !== 'unlimited') expect(valueProblem(field as ValueField, value, t), `${field} ${value}`).toBeUndefined()
      }
    }
  })

  it.each([
    ['cacheLifetime', '30s'], ['cacheLifetime', '8d'], ['refreshLead', '4s'], ['refreshFor', 'soon'], ['compactAfter', '10'],
    ['refreshLimit', '1001'], ['refreshLimit', '1.5'], ['refreshMinContext', '2k'], ['compactMinContext', '120%'],
  ] as const)('refuses %s %s', (field, value) => {
    expect(valueProblem(field, value, t)).toBeTruthy()
  })

  it('names the accepted range', () => {
    expect(valueProblem('compactAfter', '10', t)).toBe('Write a time such as 45m or 2h, from 1 min to 7 d')
    expect(valueProblem('compactAfter', ' ', t)).toBeUndefined()
  })

  it('spells values and times', () => {
    expect(valueLabel('refreshFor', 'unlimited', t)).toBe('No limit')
    expect(valueLabel('compactAfter', '', t)).toBe('Automatic')
    expect(valueLabel('compactMinContext', '0', t)).toBe('Any size')
    expect(valueLabel('refreshLimit', 3, t)).toBe('3')
    expect(valueLabel('afterMiss', 'continue', t)).toBe('Continue')
    expect(valueLabel('refresh', true, t)).toBe('On')
    expect(durationLabel(1.5 * HOUR, t)).toBe('90 min')
    expect(elapsedLabel(1.5 * HOUR, t)).toBe('1 h 30 min')
    expect(elapsedLabel(-5, t)).toBe('0 s')
  })
})

describe('preview estimate', () => {
  const facts = { lifetimeMs: HOUR, writeCost: 2, repeatable: true, contextTokens: 200_000, contextWindow: 1_000_000 }

  it('pays the full price for a cache that expired when both features are off', () => {
    const plan = planAway(DEFAULT_IDLE_RULE, facts)
    expect(plan).toMatchObject({ steps: [], cached: [{ fromMs: 0, toMs: HOUR }], spanMs: 2 * HOUR })
    expect(priceReturn(plan, facts, 30 * MINUTE))
      .toMatchObject({ cached: true, expiresInMs: 30 * MINUTE, cost: 20_000, costOff: 20_000 })
    expect(priceReturn(plan, facts, 90 * MINUTE)).toMatchObject({ cached: false, cost: 400_000, costOff: 400_000 })
  })

  it('counts the refreshes that were sent', () => {
    const plan = planAway({ ...DEFAULT_IDLE_RULE, refresh: true }, facts)
    const back = priceReturn(plan, facts, 2 * HOUR)
    expect(back).toMatchObject({ refreshes: 2, cached: true, expiresInMs: 56 * MINUTE, costOff: 400_000 })
    expect(back.cost).toBeCloseTo(60_000)
  })

  it('charges the summary when the conversation was compacted', () => {
    const plan = planAway({ ...DEFAULT_IDLE_RULE, compact: true }, facts)
    expect(plan.compactMs).toBe(58 * MINUTE)
    expect(plan.cached.at(-1)?.toMs).toBe(58 * MINUTE)
    expect(priceReturn(plan, facts, 2 * HOUR)).toMatchObject({ compacted: true, cached: false, cost: 20_000 + 15_000 + 36_000 })
  })

  it('draws no cache for a route that turns it off', () => {
    expect(planAway({ ...DEFAULT_IDLE_RULE, compact: true }, { ...facts, cacheOff: true }))
      .toMatchObject({ cached: [], lifetimeMs: undefined })
  })
})

describe('scopeModel', () => {
  const models = [
    { model: 'plain' },
    { model: 'opus', name: 'Opus', contextWindow: 1_000_000, promptCache: { kind: 'timed' as const, duration: '1h', writeCost: 2 } },
    { model: 'budget', promptCache: { kind: 'timed' as const, duration: '5m', reasoningBudget: true as const } },
    { model: 'off', promptCache: { kind: 'off' as const } },
  ]

  it('finds the model, or the first one of the provider with a known cache', () => {
    expect(scopeModel({}, models)).toBeUndefined()
    expect(scopeModel({ provider: 'a', model: 'gone' }, models)).toBeUndefined()
    expect(scopeModel({ provider: 'a' }, models)).toEqual({
      id: 'scope', name: 'Opus', facts: { repeatable: true, lifetimeMs: HOUR, writeCost: 2, contextWindow: 1_000_000 },
    })
    expect(scopeModel({ provider: 'a', model: 'plain' }, models)?.facts).toEqual({ repeatable: true })
    expect(scopeModel({ provider: 'a', model: 'budget' }, models)?.facts).toEqual({ repeatable: false, lifetimeMs: 5 * MINUTE })
    expect(scopeModel({ provider: 'a', model: 'off' }, models)?.facts).toEqual({ repeatable: true, cacheOff: true })
  })
})

describe('statusText', () => {
  const base: IdleStatus = { provider: 'a', model: 'b', answeredAt: 0, cache: { lifetimeMs: HOUR, expiresAt: HOUR } }

  it('counts down to the end of the cache, the next refresh, and the compaction', () => {
    const status: IdleStatus = {
      ...base,
      refresh: { running: false, sent: 2, cachedTokens: 400_000, nextAt: 50 * MINUTE },
      compact: { running: false, done: false, at: 3 * HOUR },
    }
    expect(statusText(status, 30 * MINUTE, t)).toEqual({
      parts: ['Cached for 30 min', 'Refreshed 2×', 'Compacts in 2 h 30 min'],
      details: ['Refreshes the cache in 20 min', 'Refreshes read 400K cached tokens'],
    })
  })

  it('names running work, results, and each reason once', () => {
    const running = { ...base, refresh: { running: true, sent: 0, cachedTokens: 0 }, compact: { running: true, done: false } }
    expect(statusText(running, 0, t).parts).toEqual(['Refreshing cache', 'Compacting'])
    expect(statusText({ ...base, compact: { running: false, done: true } }, 0, t).parts).toEqual(['Compacted while idle'])
    const stopped: IdleStatus = {
      ...base,
      refresh: { running: false, sent: 0, cachedTokens: 0, stop: 'small-context' },
      compact: { running: false, done: false, stop: 'small-context' },
    }
    expect(statusText(stopped, 2 * HOUR, t)).toEqual({
      parts: ['Cache expired'], details: ['The conversation is smaller than the size you set'],
    })
  })
})

describe('createIdleSource', () => {
  const FRAME: IdleStatusFrame = { kind: 'status', now: Date.now() + 5_000, status: { provider: 'a', model: 'b', answeredAt: 0 } }

  /** Yield frames, then fail or stay open until the source lets go. */
  function stream(frames: readonly IdleStatusFrame[], failure?: Error) {
    const closed = Promise.withResolvers<undefined>()
    return {
      async * [Symbol.asyncIterator]() {
        for (const value of frames) yield { value, accept: () => {} }
        if (failure !== undefined) throw failure
        await closed.promise
      },
      dispose: vi.fn<() => Promise<void>>(() => {
        closed.resolve(undefined)
        return Promise.resolve()
      }),
    } satisfies IdleStream
  }

  it('opens one stream for every reader and closes it with the last', async () => {
    const opened = stream([FRAME])
    const open = vi.fn(() => opened)
    const source = createIdleSource(open, vi.fn())
    const first = source.subscribe(() => {})
    const second = source.subscribe(() => {})
    await vi.waitFor(() => { expect(source.getSnapshot()?.skewMs).toBeGreaterThan(3_000) })
    first()
    first()
    expect(opened.dispose).not.toHaveBeenCalled()
    second()
    expect(open).toHaveBeenCalledTimes(1)
    expect(opened.dispose).toHaveBeenCalledTimes(1)
    expect(source.getSnapshot()).toBeNull()
  })

  it('shows nothing after an empty frame or a failed stream', async () => {
    const failed = vi.fn()
    const source = createIdleSource(() => stream([FRAME, { kind: 'none' }], new Error('forbidden')), failed)
    const stop = source.subscribe(() => {})
    await vi.waitFor(() => { expect(failed).toHaveBeenCalledTimes(1) })
    expect(source.getSnapshot()).toBeNull()
    stop()
  })
})
