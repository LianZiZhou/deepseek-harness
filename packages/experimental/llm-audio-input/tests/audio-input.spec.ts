/** Audio file attachments reach OpenAI Responses routes as `input_audio` parts next to their handle text. */

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { createUserMessage, fileHandleText } from '@deepseek-ai/dsh-llm'
import type { FinishReason, GenerateOptions } from '@deepseek-ai/dsh-llm'
import * as PiAi from '@deepseek-ai/dsh-llm-pi-ai'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { AttachmentId } from '@deepseek-ai/dsh-attachment/types'
import type { FileAttachmentRef } from '@deepseek-ai/dsh-attachment'
import * as AudioInput from '../src/index.ts'

const servers: Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve) => {
    server.close(() => { resolve() })
    server.closeAllConnections()
  })))
  vi.unstubAllEnvs()
})

const responsesFrames = [
  { type: 'response.created', response: { id: 'resp_1' } },
  { type: 'response.output_item.added', output_index: 0, item: { type: 'message', id: 'msg_1', role: 'assistant', content: [] } },
  { type: 'response.output_item.done', output_index: 0, item: { type: 'message', id: 'msg_1', role: 'assistant', content: [{ type: 'output_text', text: 'heard', annotations: [] }] } },
  { type: 'response.completed', response: { id: 'resp_1', status: 'completed', output: [], usage: { input_tokens: 3, output_tokens: 1, total_tokens: 4 } } },
]

const chatFrames = [
  '{"choices":[{"delta":{"role":"assistant","content":"hello"},"index":0,"finish_reason":null}]}',
  '{"choices":[{"delta":{},"index":0,"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":1}}',
  '[DONE]',
]

/** Local provider that records request bodies and answers with one scripted SSE stream per request. */
async function provider(frames: readonly string[]): Promise<{ url: string; bodies: unknown[] }> {
  const bodies: unknown[] = []
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    request.on('end', () => {
      bodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      for (const frame of frames) response.write(`data: ${frame}\n\n`)
      response.end()
    })
  })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no port')
  return { url: `http://127.0.0.1:${address.port}`, bodies }
}

interface Fixture {
  ctx: Context
  ref: FileAttachmentRef
  handle: string
  bytes: Buffer
  dispose: () => Promise<unknown>
}

async function fixture(
  api: 'openai-responses' | 'openai-completions',
  baseURL: string,
  config: Partial<AudioInput.Config> = {},
  name = 'clip.WAV',
): Promise<Fixture> {
  vi.stubEnv('AUDIO_INPUT_KEY', 'fixture-key')
  const dir = await mkdtemp(join(tmpdir(), 'dsh-audio-input-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const bytes = Buffer.from('RIFF-fixture-audio')
  const hostPath = join(dir, name)
  await writeFile(hostPath, bytes)
  const ref: FileAttachmentRef = { attachmentId: brandString<AttachmentId>(`sha256:${'ab'.repeat(32)}`), name, bytes: bytes.byteLength }
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  ctx.provide('attachments', { fileHostPath: () => hostPath } as never)
  ctx.provide('fs', { processPathFromHostPath: () => `/sandbox/${name}` } as never)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(PiAi, { providers: { audio: {
    apiKeyEnv: 'AUDIO_INPUT_KEY', api, baseURL, models: [{ id: 'm' }],
  } } })
  const plugin = await ctx.plugin(AudioInput, { routes: [], formats: { wav: 'audio/wav', mp3: 'audio/mpeg' }, maxAudioBytes: 1024, ...config })
  return { ctx, ref, handle: fileHandleText(ref, `/sandbox/${name}`), bytes, dispose: () => plugin.dispose() }
}

async function finish(ctx: Context, options: Omit<GenerateOptions, 'provider' | 'model'>): Promise<FinishReason | undefined> {
  let reason: FinishReason | undefined
  for await (const chunk of ctx.llm.stream({ provider: 'audio', model: 'm', ...options })) {
    if (chunk.type === 'finish') reason = chunk.reason
  }
  return reason
}

function user(content: Parameters<typeof createUserMessage>[0]['content']): ReturnType<typeof createUserMessage> {
  return createUserMessage({ content, source: { kind: 'user' } })
}

function userInput(body: unknown): unknown[] {
  const input = (body as { input: { role?: string; content?: unknown[] }[] }).input
  return input.filter(item => item.role === 'user').flatMap(item => item.content ?? [])
}

it('sends a configured audio attachment as input_audio after its handle text, once per attachment', async () => {
  const server = await provider(responsesFrames.map(frame => JSON.stringify(frame)))
  const { ctx, ref, handle, bytes } = await fixture('openai-responses', server.url, { routes: ['audio'] })
  const message = user([{ type: 'text', text: 'transcribe' }, { type: 'file', attachment: ref }])
  expect(await finish(ctx, { messages: [message] })).toEqual({ kind: 'stop' })
  expect(userInput(server.bodies[0])).toEqual([
    { type: 'input_text', text: 'transcribe' },
    { type: 'input_text', text: handle },
    { type: 'input_audio', audio_url: `data:audio/wav;base64,${bytes.toString('base64')}` },
  ])
  // Held handles are released when the stream settles, so a later request without audio is unchanged.
  expect(await finish(ctx, { messages: [user([{ type: 'text', text: handle }])] })).toEqual({ kind: 'stop' })
  expect(userInput(server.bodies[1])).toEqual([{ type: 'input_text', text: handle }])
})

it('leaves unconfigured extensions and routes as file handle text', async () => {
  const server = await provider(responsesFrames.map(frame => JSON.stringify(frame)))
  const other = await fixture('openai-responses', server.url, { routes: ['audio'], formats: { mp3: 'audio/mpeg' } })
  const message = user([{ type: 'file', attachment: other.ref }])
  expect(await finish(other.ctx, { messages: [message] })).toEqual({ kind: 'stop' })
  expect(userInput(server.bodies[0])).toEqual([{ type: 'input_text', text: other.handle }])
})

it('sends audio on every Responses route when routes is omitted', async () => {
  const server = await provider(responsesFrames.map(frame => JSON.stringify(frame)))
  const { ctx, ref, handle, bytes } = await fixture('openai-responses', server.url)
  expect(await finish(ctx, { messages: [user([{ type: 'file', attachment: ref }])] })).toEqual({ kind: 'stop' })
  expect(userInput(server.bodies[0])).toEqual([
    { type: 'input_text', text: handle },
    { type: 'input_audio', audio_url: `data:audio/wav;base64,${bytes.toString('base64')}` },
  ])
})

it('leaves other pi-ai APIs as handle text when routes is omitted', async () => {
  const server = await provider(chatFrames)
  const { ctx, ref, handle } = await fixture('openai-completions', server.url)
  expect(await finish(ctx, { messages: [user([{ type: 'file', attachment: ref }])] })).toEqual({ kind: 'stop' })
  const messages = (server.bodies[0] as { messages: { role: string; content: unknown }[] }).messages
  expect(JSON.stringify(messages)).toContain(JSON.stringify(handle).slice(1, -1))
  expect(JSON.stringify(messages)).not.toContain('input_audio')
})

it('fails a request whose audio attachment exceeds maxAudioBytes before dispatch', async () => {
  const server = await provider(responsesFrames.map(frame => JSON.stringify(frame)))
  const { ctx, ref } = await fixture('openai-responses', server.url, { routes: ['audio'], maxAudioBytes: 4 })
  const reason = await finish(ctx, { messages: [user([{ type: 'file', attachment: ref }])] })
  expect(reason).toMatchObject({ kind: 'error', failure: { code: 'UNSUPPORTED_CONTENT' } })
  expect(reason?.kind === 'error' ? reason.failure.message : '').toContain('maxAudioBytes allows 4')
  expect(server.bodies).toEqual([])
})

it('fails a configured route whose pi-ai API cannot carry input_audio with REQUEST_EXTENSION', async () => {
  const server = await provider(chatFrames)
  const { ctx, ref } = await fixture('openai-completions', server.url, { routes: ['audio'] })
  const reason = await finish(ctx, { messages: [user([{ type: 'file', attachment: ref }])] })
  expect(reason).toMatchObject({ kind: 'error', failure: { code: 'REQUEST_EXTENSION' } })
  expect(reason?.kind === 'error' ? reason.failure.message : '').toContain('uses pi-ai API "openai-completions"')
  expect(server.bodies).toEqual([])
  // The same route without audio is unaffected.
  expect(await finish(ctx, { messages: [user([{ type: 'text', text: 'hi' }])] })).toEqual({ kind: 'stop' })
})

it('removes both listeners when the plugin is disposed', async () => {
  const server = await provider(responsesFrames.map(frame => JSON.stringify(frame)))
  const { ctx, ref, handle, dispose } = await fixture('openai-responses', server.url)
  await dispose()
  expect(await finish(ctx, { messages: [user([{ type: 'file', attachment: ref }])] })).toEqual({ kind: 'stop' })
  expect(userInput(server.bodies[0])).toEqual([{ type: 'input_text', text: handle }])
})

it('inserts audio only into user input_text parts that the lookup resolves', async () => {
  const lookup = (text: string): Promise<string | undefined> => Promise.resolve(text === '[handle]' ? 'data:audio/wav;base64,AA==' : undefined)
  const payload = { model: 'm', input: [
    { role: 'developer', content: [{ type: 'input_text', text: '[handle]' }] },
    { role: 'user', content: [{ type: 'input_text', text: 'other' }] },
    { role: 'user', content: [{ type: 'input_text', text: '[handle]' }] },
  ] }
  expect(await AudioInput.insertAudioParts(payload, lookup)).toEqual({ model: 'm', input: [
    payload.input[0],
    payload.input[1],
    { role: 'user', content: [{ type: 'input_text', text: '[handle]' }, { type: 'input_audio', audio_url: 'data:audio/wav;base64,AA==' }] },
  ] })
  expect(await AudioInput.insertAudioParts(payload, () => Promise.resolve(undefined))).toBe(payload)
})
