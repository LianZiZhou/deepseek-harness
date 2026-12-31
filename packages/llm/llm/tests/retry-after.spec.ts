/** 只接受本次拒绝响应中属于请求模型的可验证时间。 */
import { describe, expect, it } from 'vitest'
import { httpRetryAfterMs, providerRateLimit } from '@deepseek-ai/dsh-llm'

const NOW = Date.parse('2028-01-01T00:00:00Z')
const MODEL = 'fixture-model:free'
const limit = (headers: Record<string, string>, error?: unknown) => providerRateLimit(new Headers(headers), error, MODEL, NOW)

describe('HTTP retry delays', () => {
  it.each([
    ['retry-after', '0.75', 750],
    ['retry-after', new Date(NOW + 10_000).toUTCString(), 10_000],
    ['retry-after-ms', '125', 125],
    ['x-ms-retry-after-ms', '125', 125],
    ['llm_provider-retry-after-ms', '500', 500],
    ['llm_provider-retry-after', '12', 12_000],
  ] as const)('reads %s: %s', (name, value, ms) => {
    expect(httpRetryAfterMs(new Headers({ [name]: value }), NOW)).toBe(ms)
  })

  it.each(['0', '-2', '12ms', '1x', '1e3', 'Infinity', 'NaN', '2029-01-01', '1, 2', '9'.repeat(400)])('rejects %s as a duration', (value) => {
    for (const name of ['retry-after', 'retry-after-ms']) expect(limit({ [name]: value })).not.toHaveProperty('providerRetryAfterMs')
  })
})

describe('rate limit evidence', () => {
  it('uses explicit retry delays before the full refill of exhausted buckets', () => {
    const buckets = {
      'x-ratelimit-reset-requests': '1h2m3.5s', 'x-ratelimit-remaining-requests': '0',
      'x-ratelimit-reset-tokens': '2d', 'x-ratelimit-remaining-tokens': '1',
    }
    expect(limit(buckets).providerRetryAfterMs).toBe(3_723_500)
    expect(limit({ ...buckets, 'Retry-After': '5' }).providerRetryAfterMs).toBe(5000)
    expect(limit({ ...buckets, 'Retry-After': '5', 'retry-after-ms': '90' }).providerRetryAfterMs).toBe(90)
    expect(limit({ 'x-ratelimit-reset-tokens': '1m250ms', 'x-ratelimit-remaining-tokens': '0' }).providerRetryAfterMs).toBe(60_250)
  })

  it('accepts exhausted Anthropic windows with complete RFC3339 timestamps', () => {
    const headers = { 'anthropic-ratelimit-input-tokens-remaining': '0', 'anthropic-ratelimit-input-tokens-reset': '2028-01-01T01:00:10.250+01:00' }
    expect(limit(headers).providerRetryAfterMs).toBe(10_250)
    expect(limit({ ...headers, 'anthropic-ratelimit-input-tokens-remaining': '2' }).providerRetryAfterMs).toBeUndefined()
  })

  it.each([
    { 'x-ratelimit-reset-requests': '5s' },
    { 'x-ratelimit-reset-requests': '5', 'x-ratelimit-remaining-requests': '0' },
    { 'x-ratelimit-reset-requests': '5s_extra', 'x-ratelimit-remaining-requests': '0' },
    { 'x-ratelimit-reset': String(NOW - 1) },
    { 'x-ratelimit-reset': `${NOW / 1000}00` },
    { 'x-ratelimit-reset': String(NOW + 1000), 'x-should-retry': 'false' },
    { 'anthropic-ratelimit-tokens-remaining': '0', 'anthropic-ratelimit-tokens-reset': '2028-02-30T01:00:00Z' },
    { 'x-codex-primary-reset-after-seconds': '60' },
    { 'x-codex-primary-used-percent': '99.9', 'x-codex-primary-reset-after-seconds': '60' },
    { 'x-codex-active-limit': 'different', 'x-codex-primary-used-percent': '100', 'x-codex-primary-reset-after-seconds': '60' },
  ])('ignores ambiguous or expired reset data: %j', (headers) => {
    expect(limit(headers).providerRetryAfterMs).toBeUndefined()
  })

  it('distinguishes Unix seconds from milliseconds for a gateway rate reset', () => {
    for (const value of [NOW + 4000, NOW / 1000 + 4]) {
      expect(limit({ 'X-RateLimit-Reset': String(value) }).providerRetryAfterMs).toBe(4000)
    }
  })

  it('takes the last exhausted Codex window only from the active pool', () => {
    const headers = {
      'x-codex-active-limit': ' Extra_Pool ',
      'x-extra-pool-primary-used-percent': '100.0', 'x-extra-pool-primary-reset-after-seconds': '15',
      'x-extra-pool-secondary-used-percent': '100', 'x-extra-pool-secondary-reset-at': String(NOW / 1000 + 50),
      'x-codex-secondary-used-percent': '100', 'x-codex-secondary-reset-after-seconds': '500',
    }
    expect(limit(headers).providerRetryAfterMs).toBe(50_000)
    expect(limit({ ...headers, 'x-extra-pool-secondary-used-percent': '9' }).providerRetryAfterMs).toBe(15_000)
  })

  it('recognizes the precise Magpie reset despite a shortened retry delay or retry veto', () => {
    const headers = { 'x-should-retry': 'false', 'retry-after': '300' }
    const error = { code: 'insufficient_quota' }
    expect(limit(headers, error)).toEqual({ code: 'QUOTA' })
    expect(limit({ ...headers, 'X-Magpie-Resets-At': String(NOW / 1000 + 3600) }, error)).toEqual({ code: 'QUOTA', providerRetryAfterMs: 3_600_000 })
    expect(limit({ ...headers, 'X-Magpie-Limit-Reset': '2028-01-01T02:00:00Z' }, error).providerRetryAfterMs).toBe(7_200_000)
  })

  it.each(['insufficient_balance', 'insufficient_user_quota', 'insufficient_credits', 'out of budget', 'billing_hard_limit_reached'])('never schedules payment failure %s', (code) => {
    expect(limit({ 'retry-after': '7', 'x-magpie-resets-at': String(NOW / 1000 + 10) }, { code })).toEqual({ code: 'QUOTA' })
  })

  it('uses only structured model and usage resets', () => {
    const usage = { code: 'usage_limit_reached', resets_at: NOW / 1000 + 30 }
    expect(limit({ 'x-should-retry': 'false' }, usage)).toEqual({ code: 'QUOTA', providerRetryAfterMs: 30_000 })
    expect(limit({}, { ...usage, resets_at: NOW / 1000 - 1 })).toEqual({ code: 'QUOTA' })
    expect(limit({}, { message: 'usage limit reached; try again in 10 minutes', resets_in_seconds: 600 })).toEqual({ code: 'QUOTA' })
    expect(limit({ 'retry-after': '10' }, { code: 'insufficient_quota' })).toEqual({ code: 'QUOTA' })
    expect(limit({ 'retry-after': '10' }, { code: 'model_cooldown', reset_seconds: 9 }).providerRetryAfterMs).toBeUndefined()
    expect(limit({}, { code: 'model_cooldown', model: MODEL, reset_seconds: '9s' }).providerRetryAfterMs).toBeUndefined()
  })

  it('uses a fully dated plan reset, never the nominal five-hour or seven-day window', () => {
    const date = '2028-01-01T05:00:00Z'
    expect(limit({}, { code: '1308', message: `Your limit will reset at ${date}` }).providerRetryAfterMs).toBe(18_000_000)
    expect(limit({}, { code: 1310, message: `您的限额将在 ${date} 重置。` }).providerRetryAfterMs).toBe(18_000_000)
    expect(limit({}, { code: 1316, message: `Insufficient balance for extra usage. Resets at ${date}.` }).providerRetryAfterMs)
      .toBe(18_000_000)
    expect(limit({}, { code: '1308', message: '5 hours. Your limit will reset at 08:15' }).providerRetryAfterMs).toBeUndefined()
    expect(limit({}, { type: 'rate_limit_reached_error', reset_time: date }).providerRetryAfterMs).toBe(18_000_000)
    for (const code of ['1113', 1309, '1311', '1313', '1314', '1315']) {
      expect(limit({ 'retry-after': '60' }, { code })).toEqual({ code: 'QUOTA' })
    }
  })

  it('reads a nested gateway reset only for the exhausted matching route', () => {
    const headers = { 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': String(NOW + 7000) }
    const metadata = { model: MODEL, headers }
    expect(limit({}, { metadata }).providerRetryAfterMs).toBe(7000)
    expect(limit({ 'Retry-After': '2' }, { metadata }).providerRetryAfterMs).toBe(2000)
    expect(limit({}, { metadata: { ...metadata, model: 'other' } }).providerRetryAfterMs).toBeUndefined()
    expect(limit({}, { metadata: { headers: { ...headers, 'X-RateLimit-Remaining': 1 } } }).providerRetryAfterMs).toBeUndefined()
  })

  it('honors model-specific guardrail delays and explicit retry refusals', () => {
    const metadata = { limit_source: 'openrouter_guardrail_rate_limit', model: MODEL, retry_after_seconds: 6 }
    const headers = { 'retry-after': '1' }
    expect(limit({}, { metadata }).providerRetryAfterMs).toBe(6000)
    expect(limit(headers, { metadata: { ...metadata, model: 'fixture-model' } }).providerRetryAfterMs).toBeUndefined()
    expect(limit(headers, { metadata: { ...metadata, retry_after_seconds: null } }).providerRetryAfterMs).toBeUndefined()
    expect(limit(headers, { metadata: { ...metadata, headers: { 'X-Should-Retry': 'false' } } }).providerRetryAfterMs).toBeUndefined()
    expect(limit({}, { metadata: { ...metadata, retry_after_seconds: undefined, headers: { 'Retry-After': '9' } } }).providerRetryAfterMs).toBe(9000)
  })
})
