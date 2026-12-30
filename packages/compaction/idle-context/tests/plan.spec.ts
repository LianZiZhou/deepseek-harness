import { describe, expect, it } from 'vitest'
import { DEFAULT_IDLE_RULE, idleTimeline, parseDuration, planIdle, resolveIdleRule } from '@deepseek-ai/dsh-idle-context/plan'
import type { IdleFacts } from '@deepseek-ai/dsh-idle-context/plan'
import type { IdleRule } from '@deepseek-ai/dsh-idle-context'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const CLAUDE_HOUR: IdleFacts = { lifetimeMs: HOUR, writeCost: 2, repeatable: true, contextTokens: 200_000, contextWindow: 1_000_000 }
const CLAUDE_SHORT: IdleFacts = { ...CLAUDE_HOUR, lifetimeMs: 5 * MINUTE, writeCost: 1.25 }
const FRESH = { answeredAt: 0, touchedAt: 0, refreshes: 0 }

const plan = (rule: IdleRule, facts = CLAUDE_HOUR) => planIdle(resolveIdleRule(rule), facts, FRESH)
/** Steps as `refresh@58`, with minutes after the answer. */
const steps = (rule: IdleRule, facts = CLAUDE_HOUR, untilMs = 24 * HOUR) =>
  idleTimeline(resolveIdleRule(rule), facts, untilMs).map(({ kind, atMs }) => `${kind}@${String(atMs / MINUTE)}`)

describe('parseDuration', () => {
  it.each([['90s', 90_000], ['5m', 5 * MINUTE], ['1.5h', 1.5 * HOUR], ['1 D', 24 * HOUR]])('reads %s', (text, ms) => {
    expect(parseDuration(text)).toBe(ms)
  })

  it.each(['', '5', 'm', '0m', '-5m', '5 minutes', '1e3m'])('refuses %j', (text) => {
    expect(parseDuration(text)).toBeUndefined()
  })
})

it('resolves every field on its own, from the model to the shipped default', () => {
  expect(resolveIdleRule({ refresh: false }, { refresh: true, refreshFor: '1h' }, { refreshFor: '2h', compact: true })).toEqual({
    ...DEFAULT_IDLE_RULE, refresh: false, refreshFor: '1h', compact: true,
  })
})

it('plans nothing while both features are off', () => {
  expect(steps({})).toEqual([])
  expect(plan({})).toEqual({ lifetimeMs: HOUR, expiresAt: HOUR })
})

describe('refreshes', () => {
  it('start two minutes before an hour ends and stop after four hours', () => {
    expect(steps({ refresh: true })).toEqual(['refresh@58', 'refresh@116', 'refresh@174', 'refresh@232'])
  })

  it('stop where they cost as much as writing a five-minute cache again', () => {
    // One write costs 1.25 of the input price and a read 0.1, so a twelfth refresh would cost more than it saves.
    const sent = steps({ refresh: true }, CLAUDE_SHORT)
    expect(sent).toHaveLength(11)
    expect(sent.slice(0, 2)).toEqual(['refresh@4', 'refresh@8'])
  })

  it('follow the lifetime, lead, window, and number the user sets', () => {
    expect(steps({ refresh: true, cacheLifetime: '30m', refreshLead: '5m', refreshFor: '2h' }))
      .toEqual(['refresh@25', 'refresh@50', 'refresh@75', 'refresh@100'])
    expect(steps({ refresh: true, refreshLimit: 2 })).toEqual(['refresh@58', 'refresh@116'])
    expect(steps({ refresh: true, refreshFor: '8h' })).toHaveLength(8)
    expect(steps({ refresh: true, refreshFor: 'unlimited' })).toHaveLength(24)
  })

  it('never wait for less than half of the lifetime', () => {
    expect(steps({ refresh: true, refreshLead: '30m', refreshLimit: 1 }, CLAUDE_SHORT)).toEqual(['refresh@2.5'])
  })

  it.each([
    ['cache-off', { ...CLAUDE_HOUR, cacheOff: true }, {}],
    ['not-repeatable', { ...CLAUDE_HOUR, repeatable: false }, {}],
    ['unknown-lifetime', { repeatable: true, contextTokens: 200_000 }, {}],
    ['small-context', { ...CLAUDE_HOUR, contextTokens: 19_999 }, {}],
    ['small-context', { lifetimeMs: HOUR, repeatable: true }, {}],
    ['small-context', CLAUDE_HOUR, { refreshMinContext: '50%' }],
  ] as const)('are left out with the reason %s', (skip, facts, rule) => {
    expect(plan({ refresh: true, ...rule }, facts).refresh).toMatchObject({ skip, left: 0 })
    expect(steps({ refresh: true, ...rule }, facts)).toEqual([])
  })

  it('run for a conversation of any size when the user sets no minimum', () => {
    expect(plan({ refresh: true, refreshMinContext: '0' }, { lifetimeMs: HOUR, repeatable: true }).refresh?.nextAt).toBe(58 * MINUTE)
  })
})

describe('idle compaction', () => {
  it('reads the history from the cache shortly before it expires', () => {
    expect(steps({ compact: true })).toEqual(['compact@58'])
  })

  it('waits for the last refresh', () => {
    expect(steps({ compact: true, refresh: true, refreshLimit: 2 })).toEqual(['refresh@58', 'refresh@116', 'compact@174'])
  })

  it('leaves at least 20 minutes and at most 6 hours, and 55 minutes for an unknown lifetime', () => {
    expect(steps({ compact: true }, CLAUDE_SHORT)).toEqual(['compact@20'])
    expect(steps({ compact: true }, { ...CLAUDE_HOUR, lifetimeMs: 24 * HOUR })).toEqual(['compact@360'])
    expect(steps({ compact: true }, { repeatable: true, contextTokens: 100_000 })).toEqual(['compact@55'])
  })

  it('ends the refreshes when the user chose an earlier time', () => {
    expect(steps({ compact: true, compactAfter: '1h', refresh: true })).toEqual(['refresh@58', 'compact@60'])
  })

  it('has no automatic time beside refreshes without an end', () => {
    expect(plan({ compact: true, refresh: true, refreshFor: 'unlimited' }).compact).toEqual({})
  })

  it('leaves a small conversation alone', () => {
    expect(plan({ compact: true }, { ...CLAUDE_HOUR, contextTokens: 99_999 }).compact).toEqual({ skip: 'small-context' })
    expect(steps({ compact: true, compactMinContext: '20%' })).toEqual(['compact@58'])
  })
})
