/** What the main model receives: the instructions, the Sessions that get them, and the tool with its live text. */
import { createServer, type IncomingMessage } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, Fiber, LoggerLevel } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import AnswerUiService, { type Config } from '../src/index.ts'
import { LocalModel } from '../src/local-model.ts'
import { ANSWER_UI_SECTION, HARNESS_ACCESS, LOCAL_MODEL_SYSTEM, RENDER_UI_DESCRIPTION, RENDER_UI_HARNESS } from '../src/prompt.ts'

const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).toReversed()) await cleanup() })

type Settings = Partial<Record<keyof Config, string | number | boolean>>

async function fixture(settings: Settings = {}) {
  const storageDir = await mkdtemp(join(tmpdir(), 'dsh-answer-ui-'))
  cleanups.push(() => rm(storageDir, { recursive: true, force: true }))
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  ctx.provide('typert', {})
  const plugin = ctx.plugin(AnswerUiService, { storageDir, ...settings } as never)
  await plugin
  const agent = async (id: string, origin?: 'subagent'): Promise<Agent> => {
    const session = await createUnpublishedSession(ctx, {
      id: brandString<SessionId>(id), ...origin === undefined ? {} : { meta: { origin } },
    })
    return { ctx, session } as never
  }
  const prompt = async (target: Agent) => {
    const { sections, contexts } = await ctx.systemPrompt.assemble({ agent: target, session: target.session })
    const read = (entries: readonly { readonly name: string; readonly text: string }[]): string =>
      entries.find(entry => entry.name === 'answer-ui')?.text ?? ''
    return { section: read(sections), context: read(contexts) }
  }
  return { ctx, plugin, agent, prompt }
}

/** An OpenAI-compatible server that sends its second half only after `finish` is called. */
async function endpoint(rest = '<Card title="合计"><Stat label="Total" value={n} /></Card>') {
  const finish = Promise.withResolvers<undefined>()
  const requests: string[] = []
  const read = async (request: IncomingMessage): Promise<string> => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    return Buffer.concat(chunks).toString('utf8')
  }
  const server = createServer((request, response) => {
    void (async () => {
      requests.push(await read(request))
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (content: string) => response.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`)
      send('const n = 3\n')
      await finish.promise
      send(rest)
      response.end('data: [DONE]\n\n')
    })()
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  cleanups.push(() => new Promise((resolve) => { finish.resolve(undefined); server.close(resolve); server.closeAllConnections() }))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('The test server has no port')
  return { url: `http://127.0.0.1:${address.port}`, finish: () => { finish.resolve(undefined) }, requests }
}

describe('instructions', () => {
  it('reach an ordinary Session as a section and leave with the plugin', async () => {
    const { ctx, plugin, agent, prompt } = await fixture()
    const main = await agent('main')
    expect(await prompt(main)).toEqual({ section: ANSWER_UI_SECTION, context: '' })
    expect(ctx.tools.get('render_ui')).toBeUndefined()
    await plugin.dispose()
    expect(await prompt(main)).toEqual({ section: '', context: '' })
  })

  it('reach a Session with a complete persona as context', async () => {
    const { ctx, agent, prompt } = await fixture()
    ctx.systemPrompt.section({ name: 'persona', order: 0, complete: true, text: 'You are terse.' })
    expect(await prompt(await agent('chat'))).toEqual({ section: '', context: ANSWER_UI_SECTION })
  })

  it('describe the user\'s sessions and plugins only while access is on', async () => {
    const { agent, prompt } = await fixture({ harnessAccess: true })
    expect(await prompt(await agent('main'))).toEqual({ section: `${ANSWER_UI_SECTION}\n\n${HARNESS_ACCESS}`, context: '' })
    const local = await fixture({ harnessAccess: true, generator: 'local' })
    expect(local.ctx.tools.get('render_ui')?.description).toBe(`${RENDER_UI_DESCRIPTION} ${RENDER_UI_HARNESS}`)
  })

  it('return to the section when a Session leaves its complete persona, and need no Session', async () => {
    const { ctx, agent, prompt } = await fixture()
    ctx.systemPrompt.context({ name: 'other', order: 1, required: true, text: 'Another fact.' })
    const main = await agent('main')
    const persona = ctx.effect(() => ctx.systemPrompt.section({ name: 'persona', order: 0, complete: true, text: 'You are terse.' }))
    expect((await prompt(main)).context).toBe(ANSWER_UI_SECTION)
    await persona()
    expect(await prompt(main)).toEqual({ section: ANSWER_UI_SECTION, context: '' })
    const { sections, contexts } = await ctx.systemPrompt.assemble({})
    expect([sections, contexts].map(entries => entries.find(entry => entry.name === 'answer-ui')?.text ?? '')).toEqual([ANSWER_UI_SECTION, ''])
  })

  it('stay out of subagent Sessions', async () => {
    const { ctx, agent, prompt } = await fixture()
    const child = await agent('child', 'subagent')
    expect(await prompt(child)).toEqual({ section: '', context: '' })
    ctx.systemPrompt.section({ name: 'persona', order: 0, complete: true, text: 'You are terse.' })
    expect(await prompt(child)).toEqual({ section: '', context: '' })
  })
})

describe('render_ui', () => {
  it('returns what the user sees, records the program, and streams it while the call runs', async () => {
    const { url, finish, requests } = await endpoint()
    const { ctx, agent, prompt } = await fixture({ generator: 'local', localEndpoint: `${url}/` })
    const main = await agent('main')
    expect(await prompt(main)).toEqual({ section: '', context: '' })
    const lifetime = new AbortController()
    const texts: string[] = []
    const following = (async () => {
      for await (const text of ctx.answerUi.follow(main.session.id, 'call-1', lifetime.signal)) {
        texts.push(text)
        finish()
      }
    })()
    const result = await executeModelToolFixture(ctx, {
      callId: brandString<ToolCallId>('call-1'), agent: main, signal: lifetime.signal,
      name: 'render_ui', arguments: { title: 'Totals', brief: 'Show the total.', data: '[1,2]' },
    })
    await following
    const source = 'const n = 3\n<Card title="合计"><Stat label="Total" value={n} /></Card>'
    expect(result.content).toEqual([{ type: 'text', text: 'The user sees "Totals" below your answer. It contains: 合计; Total.' }])
    expect(result.meta).toMatchObject({ answerUi: { source, elapsedMs: expect.any(Number) as number } })
    expect(texts[0]).toBe('const n = 3\n')
    const [request] = requests.map(text => JSON.parse(text) as { messages: { role: string; content: string }[] })
    expect(request?.messages).toEqual([
      { role: 'system', content: LOCAL_MODEL_SYSTEM },
      { role: 'user', content: 'Totals\n\nShow the total.\n\nData:\n[1,2]' },
    ])
  })

  it('names no labels when the interface has none, also outside a Session', async () => {
    const { url, finish } = await endpoint('<Text>{n}</Text>')
    finish()
    const { ctx } = await fixture({ generator: 'local', localEndpoint: url })
    const result = await executeModelToolFixture(ctx, {
      callId: brandString<ToolCallId>('call-1'), signal: new AbortController().signal,
      name: 'render_ui', arguments: { title: 'Totals', brief: 'Show the total.' },
    })
    expect(result.content).toEqual([{ type: 'text', text: 'The user sees "Totals" below your answer.' }])
  })

  it('asks for a brief', async () => {
    const { ctx, agent } = await fixture({ generator: 'local' })
    const result = await executeModelToolFixture(ctx, {
      callId: brandString<ToolCallId>('call-1'), agent: await agent('main'), signal: new AbortController().signal,
      name: 'render_ui', arguments: { title: 'Totals', brief: ' ' },
    })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('brief must describe the interface')
  })

  it('stops an observer that leaves before its call starts', async () => {
    const { ctx, agent } = await fixture({ generator: 'local' })
    const lifetime = new AbortController()
    const next = ctx.answerUi.follow((await agent('main')).session.id, 'never', lifetime.signal)[Symbol.asyncIterator]().next()
    lifetime.abort()
    expect(await next).toEqual({ done: true, value: undefined })
  })

  it('tells the model to answer without an interface when the local model is not prepared', async () => {
    const { ctx, agent } = await fixture({ generator: 'local', localServer: process.execPath })
    const result = await executeModelToolFixture(ctx, {
      callId: brandString<ToolCallId>('call-1'), agent: await agent('main'), signal: new AbortController().signal,
      name: 'render_ui', arguments: { title: 'Totals', brief: 'Show the total.' },
    })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('Answer without an interface.')
  })
})

describe('the settings page', () => {
  it('reads, prepares, and stops the local model', async () => {
    const { ctx } = await fixture({ generator: 'local', localServer: 'no-such-llama-server', localModel: 'owner/model:Q4' })
    expect(await ctx.answerUi.localStatus()).toMatchObject({ phase: 'unprepared', choice: { model: 'owner/model:Q4' } })
    ctx.answerUi.prepareLocal()
    await vi.waitFor(async () => { expect(await ctx.answerUi.localStatus()).toMatchObject({ phase: 'failed' }) })
    await expect(ctx.answerUi.stopLocal()).resolves.toBeUndefined()
    vi.spyOn(LocalModel.prototype, 'stop').mockRejectedValueOnce(new Error('still running'))
    await expect(ctx.answerUi.stopLocal()).rejects.toMatchObject({ code: 'answerUi/local-model' })
  })

  it('owns its form and applies saved changes by starting again', async () => {
    const { ctx, plugin, agent, prompt } = await fixture({ localServer: ' ' })
    const withdraw = vi.fn()
    const configure = vi.fn((_options: object, _owner: { readonly uid: number | null }) => withdraw)
    ctx.provide('settings', { configure } as never)
    await vi.waitFor(() => { expect(configure).toHaveBeenCalledOnce() })
    expect(configure.mock.calls[0]?.[0]).toEqual({ auto: false })
    expect(configure.mock.calls[0]?.[1].uid).toBe(plugin.uid)
    const errors: unknown[] = []
    ctx.logger.exporter({ levels: { default: LoggerLevel.ERROR }, export: (message) => { if (message.type === 'error') errors.push(message.args[0]) } })
    plugin.ctx.emit('loader/volatile-update' as never)
    await vi.waitFor(() => { expect(configure).toHaveBeenCalledTimes(2) })
    expect(withdraw).toHaveBeenCalledOnce()
    expect((await prompt(await agent('main'))).section).toBe(ANSWER_UI_SECTION)
    const failure = new Error('cannot start')
    vi.spyOn(Fiber.prototype, 'restart').mockRejectedValueOnce(failure)
    plugin.ctx.emit('loader/volatile-update' as never)
    await vi.waitFor(() => { expect(errors).toEqual([failure]) })
  })
})

it.each([
  [{ storageDir: 'relative' }, 'storageDir must be an absolute path'],
  [{ localEndpoint: 'localhost:11434' }, 'localEndpoint must be an http or https URL'],
  [{ localEndpoint: 'not a url' }, 'localEndpoint must be an http or https URL'],
])('rejects an unusable configuration %j', async (settings, message) => {
  await expect(fixture(settings)).rejects.toThrow(message)
})

it('keeps the model-facing text stable', () => {
  expect({
    section: ANSWER_UI_SECTION, tool: RENDER_UI_DESCRIPTION, local: LOCAL_MODEL_SYSTEM,
    harness: HARNESS_ACCESS, harnessTool: RENDER_UI_HARNESS,
  }).toMatchSnapshot()
})
