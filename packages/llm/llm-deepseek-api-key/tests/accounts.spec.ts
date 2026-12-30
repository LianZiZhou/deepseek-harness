/** The API-key route moves between its keys and sends each through its own proxy. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import DeepSeekAuth from '@deepseek-ai/dsh-deepseek-auth'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { resolveAdapterOptions } from '../src/config.ts'
import * as ApiKey from '../src/index.ts'

const BASE = 'https://gateway.deepseek.test/anthropic'
const PROVIDER = 'deepseek-official'
const answer = [
  { type: 'message_start', message: { id: 'msg_1', model: 'm', usage: { input_tokens: 3, output_tokens: 0 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hello' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
  { type: 'message_stop' },
].map(event => `data: ${JSON.stringify(event)}\n\n`).join('')

const contexts: Context[] = []
/** Every request, with the key it carried and whether it named a dispatcher of its own. */
let requests: { url: string; key: string | null; proxied: boolean }[] = []
let refused: Record<string, number> = {}

beforeEach(() => {
  requests = []
  refused = {}
  vi.stubEnv('DEEPSEEK_API_KEY', 'one')
  vi.stubEnv('KEY_TWO', 'two')
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const request = new Request(input, { ...init, dispatcher: undefined } as RequestInit)
    const key = request.headers.get('x-api-key')
    requests.push({ url: request.url, key, proxied: 'dispatcher' in (init ?? {}) })
    const status = refused[key ?? '']
    return Promise.resolve(status === undefined
      ? new Response(answer, { headers: { 'content-type': 'text/event-stream' } })
      : new Response('{"error":{"message":"refused"}}', { status }))
  })
})
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

async function host(config: Parameters<typeof resolveAdapterOptions>[0]): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(DeepSeekAuth)
  await ctx.plugin(ApiKey, { baseURL: BASE, models: [{ id: 'm' }], ...config })
  return ctx
}
async function ask(ctx: Context): Promise<StreamChunk | undefined> {
  let last: StreamChunk | undefined
  for await (const chunk of ctx.llm.stream({ provider: PROVIDER, model: 'm', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })) last = chunk
  return last
}

it('answers with the next key when the first is out of balance, through that key\'s proxy', async () => {
  refused = { one: 402 }
  const ctx = await host({ accounts: [{ id: 'key-2', apiKeyEnv: 'KEY_TWO', proxy: '127.0.0.1:7890' }] })
  expect(await ask(ctx)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
  expect(requests).toEqual([
    { url: `${BASE}/v1/messages`, key: 'one', proxied: false }, { url: `${BASE}/v1/messages`, key: 'two', proxied: true },
  ])
  expect(ctx.llm.listAccountStatuses()).toMatchObject([
    { provider: PROVIDER, account: 'main', failure: { code: 'QUOTA' } }, { provider: PROVIDER, account: 'key-2' },
  ])
  await ask(ctx)
  expect(requests.at(-1)).toMatchObject({ key: 'two' })
})

it('lists models with any stored key', async () => {
  vi.stubEnv('DEEPSEEK_API_KEY', undefined)
  const ctx = await host({ accounts: [{ id: 'key-2', apiKeyEnv: 'KEY_TWO' }] })
  expect((await ctx.llm.listModels(PROVIDER)).map(model => model.id)).toEqual(['m'])
  await ask(ctx)
  expect(requests.map(request => request.key)).toEqual(['two'])
})

it('tests the connection of one key, or of a key that is not stored yet', async () => {
  refused = { typed: 401 }
  const ctx = await host({ accounts: [{ id: 'key-2', apiKeyEnv: 'KEY_TWO' }] })
  const { signal } = new AbortController()
  expect(await ctx.llm.testConnection('llm-deepseek-api-key', { account: 'key-2' }, signal)).toMatchObject({ reachable: true, status: 200 })
  expect(await ctx.llm.testConnection('llm-deepseek-api-key', { apiKey: 'typed', proxy: 'direct' }, signal)).toMatchObject({ credentialRejected: true })
  expect(requests).toEqual([
    { url: 'https://gateway.deepseek.test/models', key: 'two', proxied: false },
    { url: 'https://gateway.deepseek.test/models', key: 'typed', proxied: true },
  ])
})

it('refuses an account without a key, because this route has no sign-in', () => {
  expect(() => resolveAdapterOptions({ accounts: [{ id: 'account-2' }] })).toThrow('needs apiKeyEnv')
})
