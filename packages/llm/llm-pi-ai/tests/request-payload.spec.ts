/** Payload contributions replace the body pi-ai sends and report their failures as REQUEST_EXTENSION. */

import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { LlmError } from '@deepseek-ai/dsh-llm'
import * as PiAi from '../src/index.ts'
import { assemble } from './assemble.ts'
import { closeMockServers, mockServer, textEvents } from './mock-server.ts'

afterEach(async () => {
  await closeMockServers()
  vi.unstubAllEnvs()
})

async function harness(baseURL: string): Promise<Context> {
  vi.stubEnv('PI_PAYLOAD_KEY', 'fixture-key')
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(PiAi, { providers: { deepseek: { apiKeyEnv: 'PI_PAYLOAD_KEY', baseURL } } })
  return ctx
}

it('sends the payload contributors return and removes disposed listeners', async () => {
  const server = await mockServer([{ events: textEvents }, { events: textEvents }])
  const ctx = await harness(server.url)
  const seen: PiAi.PiAiPayloadContext[] = []
  const remove = ctx.on('llm-pi-ai/request-payload', async (request, _payload, next) => {
    seen.push(request)
    expect(Object.isFrozen(request)).toBe(true)
    const prepared = await next() as Record<string, unknown>
    await Promise.resolve()
    return { ...prepared, contributed: true }
  })
  await assemble(ctx, { model: 'deepseek-flash', messages: [] })
  expect(seen).toEqual([{ provider: 'deepseek', model: 'deepseek-flash', baseURL: server.url, api: 'openai-completions' }])
  expect(server.requests[0]).toMatchObject({ contributed: true })
  remove()
  await assemble(ctx, { model: 'deepseek-flash', messages: [] })
  expect(server.requests[1]).not.toHaveProperty('contributed')
})

it.each([
  [new Error('audio route misconfigured'), 'audio route misconfigured'],
  [new TypeError('secret-bearing detail'), 'TypeError during payload preparation'],
])('fails the call with REQUEST_EXTENSION when a contributor throws %s', async (error, expected) => {
  const server = await mockServer([{ events: textEvents }])
  const ctx = await harness(server.url)
  ctx.on('llm-pi-ai/request-payload', () => { throw error })
  const result = await assemble(ctx, { model: 'deepseek-flash', messages: [] })
  expect(result.finish).toMatchObject({ kind: 'error', failure: { code: 'REQUEST_EXTENSION' } })
  const message = result.finish.kind === 'error' ? result.finish.failure.message : ''
  expect(message).toContain('provider "deepseek"')
  expect(message).toContain(expected)
  expect(message).not.toContain('secret-bearing')
  expect(server.requests).toEqual([])
})

it('keeps the code of an LlmError a contributor throws', async () => {
  const server = await mockServer([{ events: textEvents }])
  const ctx = await harness(server.url)
  ctx.on('llm-pi-ai/request-payload', async () => { throw new LlmError('attachment too large', 'UNSUPPORTED_CONTENT') })
  const result = await assemble(ctx, { model: 'deepseek-flash', messages: [] })
  expect(result.finish).toMatchObject({ kind: 'error', failure: { code: 'UNSUPPORTED_CONTENT', message: 'attachment too large' } })
  expect(server.requests).toEqual([])
})
