import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import z from '@deepseek-ai/schemastery'
import {
  LlmError, MAIN_ACCOUNT, PROVIDER_ACCOUNT_FIELDS, ProviderAccountPool, resolveProviderAccounts, streamAcrossAccounts,
} from '../src/index.ts'
import type { BuiltinLlmFailureCode, ProviderAccountsConfig, ProxyAddressCheck, ResolvedProviderAccounts } from '../src/index.ts'
import type { StreamChunk } from '../src/types.ts'

const NOW = 1_800_000_000_000
beforeEach(() => { vi.useFakeTimers({ now: NOW }) })
afterEach(() => { vi.useRealTimers() })

/** The adapters pass `proxyAddressIssue` of `dsh-http-proxy`; these addresses need no more than this. */
const addressIssue: ProxyAddressCheck = (address) => {
  if (address.startsWith('ftp:')) return 'scheme'
  if (/:\/\/[^@]+:[^@]+@/.test(address)) return 'password'
  return address.includes(' ') ? 'invalid' : undefined
}

const text = (value: string): StreamChunk[] => [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text: value },
  { type: 'finish', reason: { kind: 'stop' } },
]
const refused = (code: BuiltinLlmFailureCode, providerRetryAfterMs?: number): StreamChunk[] => [
  { type: 'usage', usage: { inputTokens: 0, outputTokens: 0 } },
  { type: 'finish', reason: { kind: 'error', failure: { message: `refused: ${code}`, code, ...providerRetryAfterMs === undefined ? {} : { providerRetryAfterMs } } } },
]

/** Three accounts: the provider's own key, a second key, and a sign-in behind another proxy. */
const three = (extra: ProviderAccountsConfig = {}): ResolvedProviderAccounts => resolveProviderAccounts({
  apiKeyEnv: 'FIRST_KEY',
  accounts: [{ id: 'main' }, { id: 'key-2', apiKeyEnv: 'SECOND_KEY' }, { id: 'account-2', proxy: 'direct' }],
  ...extra,
}, 'provider "p"', addressIssue)

/** Dispatch one request; `answers` holds each account's chunks, or an error to throw. */
async function send(
  pool: ProviderAccountPool,
  accounts: ResolvedProviderAccounts,
  answers: Record<string, StreamChunk[] | Error>,
  options: { conversation?: string; signal?: AbortSignal } = {},
): Promise<{ tried: string[]; chunks: StreamChunk[]; error?: unknown }> {
  const tried: string[] = []
  const chunks: StreamChunk[] = []
  try {
    for await (const chunk of streamAcrossAccounts({
      pool, provider: 'p', accounts, ...options,
      async* attempt(account) {
        await Promise.resolve()
        tried.push(account.id)
        const answer = answers[account.id] ?? text(account.id)
        if (answer instanceof Error) throw answer
        yield* answer
      },
    })) chunks.push(chunk)
  } catch (error) {
    return { tried, chunks, error }
  }
  return { tried, chunks }
}

describe('resolveProviderAccounts', () => {
  it('puts the provider\'s own credential first unless the list places it', () => {
    expect(resolveProviderAccounts({ apiKeyEnv: 'A' }, 'p', addressIssue).accounts).toEqual([{ id: MAIN_ACCOUNT, apiKeyEnv: 'A', disabled: false }])
    const placed = resolveProviderAccounts({ apiKeyEnv: 'A', accounts: [{ id: 'key-2', apiKeyEnv: 'B' }, { id: 'main', disabled: true }] }, 'p', addressIssue)
    expect(placed.accounts).toEqual([
      { id: 'key-2', apiKeyEnv: 'B', disabled: false }, { id: 'main', apiKeyEnv: 'A', disabled: true },
    ])
  })

  it('gives an account its own proxy, else the provider\'s', () => {
    const { accounts } = resolveProviderAccounts({
      proxy: 'socks5://me@proxy.example:1080', proxyPasswordEnv: 'PROXY_PASSWORD',
      accounts: [{ id: 'key-2', apiKeyEnv: 'B', proxy: 'direct' }],
    }, 'p', addressIssue)
    expect(accounts.map(account => account.proxy)).toEqual([
      { address: 'socks5://me@proxy.example:1080', passwordEnv: 'PROXY_PASSWORD' }, { address: 'direct' },
    ])
  })

  it.each<[ProviderAccountsConfig, string]>([
    [{ accounts: [{ id: 'a' }, { id: 'a' }] }, 'listed twice'],
    [{ accounts: [{ id: 'main', apiKeyEnv: 'B' }] }, 'set apiKeyEnv on the provider instead'],
    [{ proxy: 'ftp://proxy.example' }, 'must use http, https, or socks5'],
    [{ accounts: [{ id: 'a', proxy: 'http://me:secret@proxy.example' }] }, 'must not contain a password'],
    [{ proxyPasswordEnv: 'PROXY_PASSWORD' }, 'needs a proxy'],
  ])('refuses %j', (config, message) => {
    expect(() => resolveProviderAccounts(config, 'p', addressIssue)).toThrow(message)
  })

  it('never quotes a refused address, which can hold a password', () => {
    expect(() => resolveProviderAccounts({ proxy: 'http://me:hunter2@proxy.example' }, 'p', addressIssue)).toThrow(/^(?!.*hunter2)/)
  })

  it('accepts and defaults the fields a provider schema embeds', () => {
    const schema = z.object(PROVIDER_ACCOUNT_FIELDS)
    expect(schema({ accounts: [{ id: 'key-2' }] })).toMatchObject({ accountRouting: 'in-order', accountRestMs: 300_000, accountStickyMs: 300_000 })
    expect(() => schema({ accounts: [{ id: 'Not An Id' }] })).toThrow()
  })
})

describe('streamAcrossAccounts', () => {
  it('moves to the next account when one is refused before any content', async () => {
    const pool = new ProviderAccountPool()
    const result = await send(pool, three(), { 'main': refused('RATE_LIMIT', 20_000), 'key-2': new LlmError('bad key', 'AUTH') })
    expect(result.tried).toEqual(['main', 'key-2', 'account-2'])
    expect(result.chunks).toEqual(text('account-2'))
    expect(pool.statuses('p', three())).toEqual([
      { provider: 'p', account: 'main', restingUntil: NOW + 20_000, failure: { code: 'RATE_LIMIT', message: 'refused: RATE_LIMIT' } },
      { provider: 'p', account: 'key-2', restingUntil: NOW + 300_000, failure: { code: 'AUTH', message: 'bad key' } },
      { provider: 'p', account: 'account-2', lastAnsweredAt: NOW },
    ])
  })

  it('passes over a resting account until its rest ends', async () => {
    const pool = new ProviderAccountPool()
    await send(pool, three(), { main: refused('QUOTA', 20_000) })
    expect((await send(pool, three(), {})).tried).toEqual(['key-2'])
    vi.setSystemTime(NOW + 20_000)
    expect((await send(pool, three(), {})).tried).toEqual(['main'])
  })

  it('leaves failures that every account would repeat alone', async () => {
    const result = await send(new ProviderAccountPool(), three(), { main: refused('INVALID_REQUEST') })
    expect(result).toEqual({ tried: ['main'], chunks: refused('INVALID_REQUEST') })
  })

  it('answers a connection failure only with an account behind another proxy', async () => {
    expect((await send(new ProviderAccountPool(), three(), { main: refused('TRANSPORT') })).tried).toEqual(['main', 'account-2'])
    const same = resolveProviderAccounts({ accounts: [{ id: 'key-2', apiKeyEnv: 'B' }] }, 'p', addressIssue)
    const pool = new ProviderAccountPool()
    expect(await send(pool, same, { main: refused('TRANSPORT') })).toEqual({ tried: ['main'], chunks: refused('TRANSPORT') })
    expect(pool.statuses('p', same)[0]).toEqual({ provider: 'p', account: 'main' })
  })

  it('never repeats a request that already produced content', async () => {
    const broken: StreamChunk[] = [{ type: 'block-start', index: 0, blockType: 'text' }, ...refused('RATE_LIMIT')]
    expect(await send(new ProviderAccountPool(), three(), { main: broken })).toEqual({ tried: ['main'], chunks: broken })
  })

  it('stops when the caller aborted', async () => {
    const result = await send(new ProviderAccountPool(), three(), { main: refused('RATE_LIMIT') }, { signal: AbortSignal.abort() })
    expect(result.tried).toEqual(['main'])
  })

  it('reports the failure of the account that is available first when all fail', async () => {
    const pool = new ProviderAccountPool()
    const missing = new LlmError('no key', 'MISSING_CREDENTIAL')
    const result = await send(pool, three(), { 'main': new LlmError('bad key', 'AUTH'), 'key-2': refused('RATE_LIMIT', 5_000), 'account-2': missing })
    expect(result).toEqual({ tried: ['main', 'key-2', 'account-2'], chunks: refused('RATE_LIMIT', 5_000) })
    // All but the unconfigured account are resting; the one that wakes first is tried before the other.
    expect((await send(pool, three(), { 'account-2': missing })).tried).toEqual(['account-2', 'key-2'])
  })

  it('raises the original error when it is the one to report', async () => {
    const missing = new LlmError('no key', 'MISSING_CREDENTIAL')
    const result = await send(new ProviderAccountPool(), three(), { 'main': missing, 'key-2': missing, 'account-2': missing })
    expect(result.error).toBe(missing)
  })

  it('sends a single account\'s failure through unchanged and does not rest it', async () => {
    const pool = new ProviderAccountPool()
    const one = resolveProviderAccounts({ apiKeyEnv: 'A' }, 'p', addressIssue)
    expect((await send(pool, one, { main: refused('RATE_LIMIT') })).chunks).toEqual(refused('RATE_LIMIT'))
    expect(pool.statuses('p', one)).toEqual([{ provider: 'p', account: 'main' }])
  })

  it('fails without a request when every account is off', async () => {
    const off = resolveProviderAccounts({ accounts: [{ id: 'main', disabled: true }] }, 'p', addressIssue)
    const result = await send(new ProviderAccountPool(), off, {})
    expect(result.tried).toEqual([])
    expect(result.error).toMatchObject({ code: 'MISSING_CREDENTIAL' })
  })
})

describe('ProviderAccountPool', () => {
  it('keeps a conversation on the account that answered it while the prompt cache is warm', async () => {
    const pool = new ProviderAccountPool()
    await send(pool, three(), { main: refused('RATE_LIMIT', 1_000) }, { conversation: 's1' })
    vi.setSystemTime(NOW + 2_000)
    expect((await send(pool, three(), {}, { conversation: 's1' })).tried).toEqual(['key-2'])
    expect((await send(pool, three(), {}, { conversation: 's2' })).tried).toEqual(['main'])
    vi.setSystemTime(NOW + 2_000 + 300_000)
    expect((await send(pool, three(), {}, { conversation: 's1' })).tried).toEqual(['main'])
  })

  it('starts each new conversation on the next account when it rotates', async () => {
    const pool = new ProviderAccountPool()
    const accounts = three({ accountRouting: 'rotate' })
    const started: (string | undefined)[] = []
    for (const conversation of ['a', 'b', 'c', 'd', 'a']) started.push((await send(pool, accounts, {}, { conversation })).tried[0])
    expect(started).toEqual(['main', 'key-2', 'account-2', 'main', 'main'])
  })

  it('tries resting accounts again after a wake, and announces every visible change', async () => {
    const changes: string[] = []
    const pool = new ProviderAccountPool((provider) => { changes.push(provider) })
    await send(pool, three(), { main: refused('AUTH') })
    expect(changes).toHaveLength(2)
    pool.wake('p', 'main')
    expect(changes).toHaveLength(3)
    pool.wake('p', 'main')
    expect(changes).toHaveLength(3)
    expect((await send(pool, three(), {})).tried).toEqual(['main'])
  })

  it('forgets a rest once the account has another credential or proxy', async () => {
    const pool = new ProviderAccountPool()
    await send(pool, three(), { main: refused('AUTH') })
    expect((await send(pool, three(), {})).tried).toEqual(['key-2'])
    expect((await send(pool, three({ apiKeyEnv: 'REPLACED_KEY' } as ProviderAccountsConfig), {})).tried).toEqual(['main'])
  })

  it('skips disabled accounts', async () => {
    const accounts = three({ accounts: [{ id: 'main', disabled: true }, { id: 'key-2', apiKeyEnv: 'SECOND_KEY' }] })
    expect((await send(new ProviderAccountPool(), accounts, {})).tried).toEqual(['key-2'])
  })
})
