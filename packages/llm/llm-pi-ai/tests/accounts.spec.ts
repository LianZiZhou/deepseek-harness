import { createServer, type Server } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AuthorizationService from '@deepseek-ai/dsh-authorization'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import LocalCredentialProvider from '@deepseek-ai/dsh-credentials-local'
import LlmRuntime, { createAssistantMessage } from '@deepseek-ai/dsh-llm'
import type { LlmAccountStatus, RequestMessage, StreamChunk } from '@deepseek-ai/dsh-llm'
import { credentialStoreFrom, recordKeyFor } from '../src/auth.ts'
import * as LlmPiAi from '../src/index.ts'
import type { Options } from '../src/config.ts'
import { proxyOptions } from '../src/proxy.ts'
import { replayableBy } from '../src/replay.ts'
import { closeMockServers, mockServer, textEvents } from './mock-server.ts'

/** A forward proxy that tunnels every host to the loopback port it was given, and records what it was asked for. */
let proxy: Server
let proxyPort = 0
let tunnelTo = 0
let tunnels: string[] = []
const dirs: string[] = []

beforeAll(async () => {
  proxy = createServer()
  proxy.on('connect', (request, socket) => {
    tunnels.push(`${request.url ?? ''} ${request.headers['proxy-authorization'] ?? '-'}`)
    socket.on('error', () => { socket.destroy() })
    if (tunnelTo === 0) {
      socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n')
      return
    }
    const upstream = connect(tunnelTo, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 OK\r\n\r\n')
      socket.pipe(upstream).pipe(socket)
    })
    upstream.on('error', () => { socket.destroy() })
  })
  await new Promise<void>((resolve) => { proxy.listen(0, '127.0.0.1', resolve) })
  proxyPort = (proxy.address() as AddressInfo).port
})
afterAll(async () => { await new Promise<void>((resolve) => { proxy.close(() => { resolve() }) }) })
beforeEach(() => { tunnels = []; tunnelTo = 0 })
afterEach(async () => {
  vi.unstubAllEnvs()
  await closeMockServers()
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

/** The adapter over a real credential store holding `keys`. */
async function harness(providers: NonNullable<Options['providers']>, keys: Record<string, string> = {}): Promise<Context> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pi-accounts-'))
  dirs.push(dir)
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(LocalCredentialProvider, { path: join(dir, '.credentials.yaml'), watch: false })
  await ctx.plugin(AuthorizationService)
  for (const [ref, value] of Object.entries(keys)) await ctx.credentials.set(credentialRef(ref), value)
  await ctx.plugin(LlmPiAi, { providers })
  return ctx
}

const ask = async (ctx: Context, provider: string, model: string): Promise<StreamChunk[]> => {
  const chunks: StreamChunk[] = []
  for await (const chunk of ctx.llm.stream({ provider, model, messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })) {
    chunks.push(chunk)
  }
  return chunks
}
const finish = (chunks: readonly StreamChunk[]): StreamChunk | undefined => chunks.at(-1)
const bearer = (headers: Record<string, unknown>[]): unknown[] => headers.map(entry => entry['authorization'])

/** A hand-declared Chat Completions route. */
const gateway = (baseURL: string, extra: object = {}) => ({
  gateway: { api: 'openai-completions', baseURL, models: [{ id: 'm' }], apiKeyEnv: 'KEY_ONE', ...extra },
})

describe('several API keys on one provider', () => {
  it('answers with the next key when the first is rate limited, and reports the first as resting', async () => {
    const server = await mockServer([{ status: 429, body: '{"error":{"message":"slow down"}}', headers: { 'retry-after': '60' } }, { events: textEvents }])
    const ctx = await harness(gateway(server.url, { accounts: [{ id: 'key-2', apiKeyEnv: 'KEY_TWO' }] }), { KEY_ONE: 'one', KEY_TWO: 'two' })
    const changed: string[] = []
    ctx.on('llm/accounts-updated', (provider) => { changed.push(provider) })

    expect(finish(await ask(ctx, 'gateway', 'm'))).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })

    expect(bearer(server.headers)).toEqual(['Bearer one', 'Bearer two'])
    const [first, second] = ctx.llm.listAccountStatuses()
    expect(first).toMatchObject({ provider: 'gateway', account: 'main', failure: { code: 'RATE_LIMIT' } })
    expect((first?.restingUntil ?? 0) - Date.now()).toBeGreaterThan(50_000)
    expect(second).toMatchObject({ account: 'key-2' } satisfies Partial<LlmAccountStatus>)
    expect(second?.restingUntil).toBeUndefined()
    expect(new Set(changed)).toEqual(new Set(['gateway']))
  })

  it('tries a refused key again as soon as it is replaced', async () => {
    const server = await mockServer([{ status: 401, body: '{}' }, { events: textEvents }, { events: textEvents }])
    const ctx = await harness(gateway(server.url, { accounts: [{ id: 'key-2', apiKeyEnv: 'KEY_TWO' }] }), { KEY_ONE: 'one', KEY_TWO: 'two' })
    await ask(ctx, 'gateway', 'm')
    await ctx.credentials.set(credentialRef('KEY_ONE'), 'replaced')
    await ask(ctx, 'gateway', 'm')
    expect(bearer(server.headers)).toEqual(['Bearer one', 'Bearer two', 'Bearer replaced'])
  })

  it('offers models while any enabled key is stored', async () => {
    const providers = gateway('http://127.0.0.1:1', { accounts: [{ id: 'key-2', apiKeyEnv: 'KEY_TWO' }] })
    expect(await (await harness(providers, { KEY_TWO: 'two' })).llm.listModels('gateway')).toHaveLength(1)
    expect(await (await harness(providers)).llm.listModels('gateway')).toEqual([])
  })
})

describe('several sign-ins on one provider', () => {
  const signedIn = async (server: { url: string }, accounts: object[], records: Record<string, string>): Promise<Context> => {
    const ctx = await harness({ deepseek: { baseURL: server.url, accounts } } as NonNullable<Options['providers']>)
    for (const [account, key] of Object.entries(records)) {
      await credentialStoreFrom(ctx, account).modify('deepseek', () => Promise.resolve({ type: 'api_key', key }))
    }
    return ctx
  }

  it('stores each account separately and uses the next one when the first is refused', async () => {
    const server = await mockServer([{ status: 402, body: '{"error":{"message":"insufficient balance"}}' }, { events: textEvents }])
    const ctx = await signedIn(server, [{ id: 'account-2' }], { 'main': 'first', 'account-2': 'second' })
    await ask(ctx, 'deepseek', 'deepseek-flash')
    expect(bearer(server.headers)).toEqual(['Bearer first', 'Bearer second'])
    expect(await credentialStoreFrom(ctx).list()).toEqual([{ providerId: 'deepseek', type: 'api_key' }])
    expect(await credentialStoreFrom(ctx, 'account-2').list()).toEqual([{ providerId: 'deepseek', type: 'api_key' }])
  })

  it('passes over a signed-out account and never lends it the environment\'s key', async () => {
    vi.stubEnv('DEEPSEEK_API_KEY', 'ambient')
    const server = await mockServer([{ events: textEvents }])
    const ctx = await signedIn(server, [{ id: 'account-2' }, { id: 'account-3' }, { id: 'main', disabled: true }], { 'account-3': 'third' })
    await ask(ctx, 'deepseek', 'deepseek-flash')
    expect(bearer(server.headers)).toEqual(['Bearer third'])
  })

  it('refreshes an expired sign-in through the account\'s proxy, and moves on when the refresh fails', async () => {
    const server = await mockServer([{ events: textEvents }])
    const ctx = await harness({
      anthropic: {
        baseURL: server.url, api: 'openai-completions', models: [{ id: 'm' }],
        accounts: [{ id: 'main', proxy: `127.0.0.1:${String(proxyPort)}` }, { id: 'key-2', apiKeyEnv: 'KEY_TWO' }],
      },
    }, { KEY_TWO: 'two' })
    await ctx.credentials.modifyRecord(recordKeyFor('anthropic'), () => Promise.resolve({
      kind: 'grant', payload: { type: 'oauth', access: 'old', refresh: 'refresh', expires: 1 },
    }))
    const original = globalThis.fetch
    expect(finish(await ask(ctx, 'anthropic', 'm'))).toMatchObject({ reason: { kind: 'stop' } })
    expect(tunnels).toHaveLength(1)
    expect(tunnels[0]).toMatch(/^[a-z.]+:443 -$/)
    expect(globalThis.fetch).toBe(original)
    expect(bearer(server.headers)).toEqual(['Bearer two'])
    expect(ctx.llm.listAccountStatuses()[0]).toMatchObject({ account: 'main', failure: { code: 'AUTH' } })
  })

  it('offers a sign-in for every account that names no key, and withdraws it with the account', async () => {
    const ctx = await harness({ 'openai-codex': { accounts: [{ id: 'account-2', name: 'Work' }, { id: 'key-3', apiKeyEnv: 'KEY_THREE' }] } })
    const offered = ctx.authorization.list().filter(flow => flow.key.startsWith('llm-pi-ai/openai-codex'))
    expect(offered.map(flow => flow.key)).toEqual(['llm-pi-ai/openai-codex', 'llm-pi-ai/openai-codex--account-2'])
    expect(offered[1]?.label).toMatch(/\(Work\)$/)
  })
})

describe('a proxy per provider and per account', () => {
  it('sends each account through its own proxy, with the stored password', async () => {
    const server = await mockServer([{ status: 429, body: '{}' }, { events: textEvents }])
    tunnelTo = Number(new URL(server.url).port)
    const address = `http://me@127.0.0.1:${String(proxyPort)}`
    const ctx = await harness(gateway('http://provider.invalid/v1', {
      proxy: `127.0.0.1:${String(proxyPort)}`,
      accounts: [{ id: 'key-2', apiKeyEnv: 'KEY_TWO', proxy: address, proxyPasswordEnv: 'PROXY_PASSWORD' }],
    }), { KEY_ONE: 'one', KEY_TWO: 'two', PROXY_PASSWORD: 'secret' })
    expect(finish(await ask(ctx, 'gateway', 'm'))).toMatchObject({ reason: { kind: 'stop' } })
    expect(tunnels).toEqual(['provider.invalid:80 -', `provider.invalid:80 Basic ${Buffer.from('me:secret').toString('base64')}`])
  })

  it('fails with the reference to store when the proxy password is missing', async () => {
    const ctx = await harness(gateway('http://provider.invalid/v1', { proxy: 'socks5://me@127.0.0.1:1080', proxyPasswordEnv: 'PROXY_PASSWORD' }), { KEY_ONE: 'one' })
    expect(finish(await ask(ctx, 'gateway', 'm'))).toMatchObject({
      reason: { kind: 'error', failure: { code: 'MISSING_CREDENTIAL', message: expect.stringContaining('PROXY_PASSWORD') as string } },
    })
  })

  it('discovers models through the proxy of the draft', async () => {
    const server = await mockServer([{ body: '{"data":[{"id":"found"}]}' }])
    tunnelTo = Number(new URL(server.url).port)
    const ctx = await harness({})
    const models = await ctx.llm.discoverModels('llm-pi-ai', { baseURL: 'http://provider.invalid/v1', apiKey: 'k', proxy: `127.0.0.1:${String(proxyPort)}` })
    expect(models).toEqual([{ id: 'found', name: 'found' }])
    expect(tunnels).toEqual(['provider.invalid:80 -'])
  })

  it('adapts the clients that do not take a fetch', () => {
    const transport = { fetch: globalThis.fetch, url: 'http://127.0.0.1:7890/' }
    expect(proxyOptions(transport, 'openai-codex-responses')).toEqual({ fetch: transport.fetch, transport: 'sse' })
    expect(proxyOptions(transport, 'anthropic-messages')).toEqual({ fetch: transport.fetch })
    expect(proxyOptions(transport, 'bedrock-converse-stream')).toEqual({ env: { http_proxy: transport.url, https_proxy: transport.url, no_proxy: 'none.invalid' } })
    expect(proxyOptions({ ...transport, url: undefined }, 'bedrock-converse-stream')).toEqual({ env: { no_proxy: '*' } })
    expect(() => proxyOptions({ ...transport, url: 'socks5://127.0.0.1:1080' }, 'bedrock-converse-stream')).toThrow('HTTP and HTTPS proxies only')
  })
})

describe('connection test', () => {
  const signal = new AbortController().signal

  it('reports the answer time and whether the endpoint refused the key', async () => {
    const server = await mockServer([{ body: '{"data":[]}' }, { status: 401, body: '{}' }])
    const ctx = await harness(gateway(server.url), { KEY_ONE: 'one' })
    const accepted = await ctx.llm.testConnection('llm-pi-ai', { provider: 'gateway' }, signal)
    expect(accepted).toMatchObject({ reachable: true, status: 200 })
    expect(accepted.credentialRejected).toBeUndefined()
    expect(await ctx.llm.testConnection('llm-pi-ai', { provider: 'gateway', apiKey: 'typed' }, signal)).toMatchObject({ status: 401, credentialRejected: true })
    expect(bearer(server.headers)).toEqual(['Bearer one', 'Bearer typed'])
    expect(server.paths).toEqual(['/models', '/models'])
  })

  it('reports an unreachable endpoint as a result, not an error', async () => {
    const server = await mockServer([])
    await closeMockServers()
    const ctx = await harness({})
    const result = await ctx.llm.testConnection('llm-pi-ai', { baseURL: server.url }, signal)
    expect(result).toMatchObject({ reachable: false })
    expect(result.message).toContain('ECONNREFUSED')
  })

  it('never sends the stored proxy password to another address', async () => {
    const server = await mockServer([{ body: '{"data":[]}' }, { body: '{"data":[]}' }])
    tunnelTo = Number(new URL(server.url).port)
    const stored = `http://me@127.0.0.1:${String(proxyPort)}`
    const ctx = await harness(gateway('http://provider.invalid/v1', { proxy: stored, proxyPasswordEnv: 'PROXY_PASSWORD' }), { KEY_ONE: 'one', PROXY_PASSWORD: 'secret' })
    await ctx.llm.testConnection('llm-pi-ai', { provider: 'gateway' }, signal)
    await ctx.llm.testConnection('llm-pi-ai', { provider: 'gateway', proxy: `http://me@localhost:${String(proxyPort)}` }, signal)
    expect(tunnels.map(line => line.endsWith(Buffer.from('me:secret').toString('base64')))).toEqual([true, false])
  })

  it('refuses a draft without an endpoint', async () => {
    const ctx = await harness({})
    await expect(ctx.llm.testConnection('llm-pi-ai', {}, signal)).rejects.toMatchObject({ code: 'llm/connection-test-rejected' })
  })
})

describe('replayableBy', () => {
  const answer = (api: string, account?: string): RequestMessage => createAssistantMessage({
    content: [{ type: 'reasoning', text: 'thought' }],
    source: { provider: 'openai', model: 'gpt', replayState: { response: { kind: 'pi-ai', api, ...account === undefined ? {} : { account } }, blocks: [] } },
  })

  it('drops native metadata only where another account cannot use it', () => {
    const own = [answer('openai-responses'), answer('anthropic-messages', 'key-2')]
    expect(replayableBy(own, 'main')).toBe(own)
    const [responses, anthropic] = replayableBy(own, 'key-2')
    expect(responses).toMatchObject({ source: { kind: 'model', provider: 'openai', model: 'gpt' } })
    expect(responses).not.toHaveProperty('source.replayState')
    expect(anthropic).toBe(own[1])
  })
})
