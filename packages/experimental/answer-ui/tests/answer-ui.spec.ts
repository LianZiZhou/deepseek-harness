/** What the main model receives under each generator, and `render_ui` with a real subagent behind a scripted model. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, Fiber, LoggerLevel } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ReasoningEffortId, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import * as SubagentSpawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import SubagentModelSelectionConfig from '@deepseek-ai/dsh-tool-subagent/model-selection-settings'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { MockAdapter, maxTokensResponse, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { mountLocalActivations } from '../../../subagent/subagent/tests/local-activation.ts'
import AnswerUiService, { type Config } from '../src/index.ts'
import {
  ANSWER_UI_SECTION, GENERATOR_CHOICE, HARNESS_ACCESS, RENDER_UI_DESCRIPTION, RENDER_UI_HARNESS, RENDER_UI_SECTION, WRITER_INSTRUCTIONS,
} from '../src/prompt.ts'

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0)) await ctx.fiber.dispose() })

const PROGRAM = 'const n = 3\n<Card title="合计"><Stat label="Total" value={n} /></Card>'
const REPLY = `\`\`\`ui\n${PROGRAM}\n\`\`\``

type Script = ConstructorParameters<typeof MockAdapter>[0]
interface Options {
  readonly settings?: Partial<Record<keyof Config, string | boolean>>
  /** Replies of the scripted model, which only subagents call. */
  readonly script?: Script
  /** Omit the services that start subagents. */
  readonly subagents?: false
  /** Offer tools only inside `run_code`, whose program is this function. */
  readonly program?: (tools: Record<string, (args: object) => Promise<unknown>>) => Promise<unknown>
}

async function fixture({ settings = {}, script = [], subagents, program }: Options = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  const warnings: string[] = []
  ctx.logger.exporter({ levels: { default: LoggerLevel.WARN }, export: (message) => { if (message.type === 'warn') warnings.push(message.args.join(' ')) } })
  if (program !== undefined) {
    ctx.provide('ptcRuntime', {
      language: 'typescript', isolation: 'fake', resolve: (request: object) => request,
      run: async ({ bindings }: { bindings: readonly { functions: Parameters<typeof program>[0] }[] }) => {
        await program(bindings[0]?.functions ?? {})
        return { output: [] }
      },
    } as never)
  }
  await mountAgentLoopTestDependencies(ctx, program === undefined ? {} : { tools: { mode: 'ptc' } })
  await mountLocalActivations(ctx)
  await ctx.use(AgentLoop, {})
  if (subagents !== false) {
    await ctx.use(SubagentRuntime)
    await ctx.use(SubagentSpawn, { providerName: 'spawn' })
  }
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  ctx.provide('typert', {})
  const plugin = ctx.use(AnswerUiService, settings as never)
  await plugin
  const agent = async (id: string, origin?: 'subagent'): Promise<Agent> => (await ctx.agents.create({
    sessionId: brandString<SessionId>(id), agentOptions: { provider: 'mock', model: 'mock' }, meta: origin === undefined ? {} : { origin },
  })).agent
  const prompt = async (target: Agent) => {
    const { sections, contexts: entries } = await ctx.systemPrompt.assemble({ agent: target, session: target.session, scope: target })
    const read = (list: readonly { readonly name: string; readonly text: string }[]): string => list.find(entry => entry.name === 'answer-ui')?.text ?? ''
    return { section: read(sections), context: read(entries) }
  }
  const render = (target: Agent | undefined, args: object = {}, signal = new AbortController().signal, callId = 'call-1') =>
    executeModelToolFixture(ctx, {
      callId: brandString<ToolCallId>(callId), ...target === undefined ? {} : { agent: target }, signal,
      name: 'render_ui', arguments: { title: 'Totals', brief: 'Show the total.', ...args },
    })
  return { ctx, plugin, adapter, warnings, agent, prompt, render }
}

/** Text of a tool result. */
function textOf(result: { readonly content: readonly { readonly type: string; readonly text?: string }[] }): string {
  return result.content.map(block => block.text ?? '').join('')
}

describe('who writes interfaces', () => {
  it.each([
    ['auto', { section: `${ANSWER_UI_SECTION}\n\n${GENERATOR_CHOICE}`, tool: true }],
    ['agent', { section: ANSWER_UI_SECTION, tool: false }],
    ['subagent', { section: RENDER_UI_SECTION, tool: true }],
  ])('gives the main model the input of `%s`', async (generator, expected) => {
    const { ctx, plugin, agent, prompt } = await fixture({ settings: { generator } })
    const main = await agent('main')
    expect({ ...await prompt(main), tool: ctx.tools.get('render_ui') !== undefined }).toEqual({ ...expected, context: '' })
    await plugin.dispose()
    expect({ ...await prompt(main), tool: ctx.tools.get('render_ui') }).toEqual({ section: '', context: '', tool: undefined })
  })

  it('leaves the choice to the main model by default, and for a saved local model with one warning', async () => {
    const { agent, prompt, warnings } = await fixture()
    const { section } = await prompt(await agent('main'))
    expect(section).toContain(GENERATOR_CHOICE)
    expect(warnings).toEqual([])
    const saved = await fixture({ settings: { generator: 'local', localModel: 'owner/model:Q4', storageDir: '/data/answer-ui' } as never })
    expect(await saved.prompt(await saved.agent('main'))).toEqual({ section, context: '' })
    expect(saved.warnings).toEqual([expect.stringContaining('`generator: local` and its settings have no effect')])
  })

  it('does not mention a subagent where none can be started or the tool is hidden', async () => {
    const without = await fixture({ subagents: false })
    expect((await without.prompt(await without.agent('main'))).section).toBe(ANSWER_UI_SECTION)
    const { agent, prompt } = await fixture()
    const main = await agent('main')
    main.ctx.tools.restrict({ deny: ['render_ui'] })
    expect((await prompt(main)).section).toBe(ANSWER_UI_SECTION)
    const forced = await fixture({ settings: { generator: 'subagent' }, subagents: false })
    expect((await forced.prompt(await forced.agent('main'))).section).toBe('')
  })
})

describe('instructions', () => {
  it('reach a Session with a complete persona as context', async () => {
    const { ctx, agent, prompt } = await fixture({ settings: { generator: 'agent' } })
    ctx.systemPrompt.section({ name: 'persona', order: 0, complete: true, text: 'You are terse.' })
    expect(await prompt(await agent('chat'))).toEqual({ section: '', context: ANSWER_UI_SECTION })
  })

  it('describe the user\'s sessions and plugins only while access is on', async () => {
    const { ctx, agent, prompt } = await fixture({ settings: { harnessAccess: true } })
    expect((await prompt(await agent('main'))).section).toBe([ANSWER_UI_SECTION, GENERATOR_CHOICE, HARNESS_ACCESS].join('\n\n'))
    expect(ctx.tools.get('render_ui')?.description).toBe(`${RENDER_UI_DESCRIPTION} ${RENDER_UI_HARNESS}`)
  })

  it('return to the section when a Session leaves its complete persona, and need no Session', async () => {
    const { ctx, agent, prompt } = await fixture({ settings: { generator: 'agent' } })
    ctx.systemPrompt.context({ name: 'other', order: 1, required: true, text: 'Another fact.' })
    const main = await agent('main')
    const persona = ctx.effect(() => ctx.systemPrompt.section({ name: 'persona', order: 0, complete: true, text: 'You are terse.' }))
    expect((await prompt(main)).context).toBe(ANSWER_UI_SECTION)
    await persona()
    expect(await prompt(main)).toEqual({ section: ANSWER_UI_SECTION, context: '' })
    const { sections, contexts: entries } = await ctx.systemPrompt.assemble({})
    expect([sections, entries].map(list => list.find(entry => entry.name === 'answer-ui')?.text ?? '')).toEqual([ANSWER_UI_SECTION, ''])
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
  it('returns what the user sees, records the program, and streams it while the subagent writes', async () => {
    const reasoning = 'One figure is enough.'
    const { ctx, adapter, agent, render } = await fixture({ script: [[
      { type: 'block-start', index: 1, blockType: 'reasoning' },
      { type: 'reasoning-delta', index: 1, text: reasoning },
      { type: 'block-end', index: 1, block: { type: 'reasoning', text: reasoning } },
      ...textResponse(`Here it is:\n${REPLY}`),
    ]] })
    const main = await agent('main')
    const lifetime = new AbortController()
    const texts: string[] = []
    const following = (async () => {
      for await (const text of ctx.answerUi.follow(main.session.id, 'call-1', lifetime.signal)) texts.push(text)
    })()
    const result = await render(main, { data: '[1,2]' })
    await following
    expect(textOf(result)).toBe('The user sees "Totals" below your answer. It contains: 合计; Total.')
    expect(result.meta).toMatchObject({ answerUi: { source: PROGRAM, elapsedMs: expect.any(Number) as number } })
    expect(texts.length).toBeGreaterThan(1)
    expect(texts.every(text => PROGRAM.startsWith(text.replace(/\n`{0,2}$/, '')))).toBe(true)
    const [request] = adapter.requests
    expect(request?.tools ?? []).toEqual([])
    expect(JSON.stringify(request?.messages)).toContain(JSON.stringify(
      `${WRITER_INSTRUCTIONS}\n\nWrite this interface:\n\nTotals\n\nShow the total.\n\nData, which the program declares itself:\n[1,2]`,
    ).slice(1, -1))
    expect(ctx.agents.list()).toEqual([main])
  })

  it('names no labels when the interface has none, and accepts a program without a fence', async () => {
    const { agent, render } = await fixture({ script: [textResponse('<Text>{3}</Text>')] })
    const result = await render(await agent('main'))
    expect(textOf(result)).toBe('The user sees "Totals" below your answer.')
    expect(result.meta).toMatchObject({ answerUi: { source: '<Text>{3}</Text>' } })
  })

  it('writes several interfaces at the same time and streams each to its own call', async () => {
    const other = '<Stat label="Other" value={1} />'
    const { ctx, agent, render } = await fixture({ script: [textResponse(REPLY), textResponse(`\`\`\`ui\n${other}\n\`\`\``)] })
    const main = await agent('main')
    expect(ctx.tools.get('render_ui')?.isConcurrencySafe?.({ title: 'Totals', brief: 'Show the total.' })).toBe(true)
    const last = async (callId: string): Promise<string> => {
      let text = ''
      for await (const next of ctx.answerUi.follow(main.session.id, callId, new AbortController().signal)) text = next
      return text
    }
    const signal = new AbortController().signal
    const [first, second, ...texts] = await Promise.all([
      render(main, {}, signal, 'call-1'), render(main, {}, signal, 'call-2'), last('call-1'), last('call-2'),
    ])
    const sources = [first, second].map(result => (result.meta as { answerUi: { source: string } }).answerUi.source)
    expect(sources.toSorted()).toEqual([other, PROGRAM].toSorted())
    expect(texts).toEqual(sources)
  })

  it('records each program and streams its text when a `run_code` program makes the calls', async () => {
    const { ctx, agent } = await fixture({
      script: [textResponse(REPLY), textResponse(REPLY)],
      program: tools => Promise.all(['First', 'Second'].map(async title => tools.render_ui?.({ title, brief: 'Show the total.' }))),
    })
    const main = await agent('main')
    const following = (async () => {
      let text = ''
      for await (const next of ctx.answerUi.follow(main.session.id, 'run-1:ptc:2', new AbortController().signal)) text = next
      return text
    })()
    const run = await executeModelToolFixture(ctx, {
      callId: brandString<ToolCallId>('run-1'), agent: main, signal: new AbortController().signal,
      name: 'run_code', arguments: { code: 'program', description: 'Render' }, toolStep: ToolStep.capture(ctx.tools, main),
    })
    expect(run.isError).toBe(false)
    expect(await following).toBe(PROGRAM)
    const settled = main.session.snapshotEvents().filter(event => event.type === 'tool/ptc-dispatch')
    expect(settled.map(event => event.data.subCallId).toSorted()).toEqual(['run-1:ptc:1', 'run-1:ptc:2'])
    for (const event of settled) expect(event.data).toMatchObject({ name: 'render_ui', isError: false, meta: { answerUi: { source: PROGRAM } } })
  })

  it('runs the subagent with the least reasoning that its model offers, unless an effort is configured', async () => {
    const efforts = ['off', 'high'].map(id => ({ id: brandString<ReasoningEffortId>(id), name: id }))
    const run = async (settings: NonNullable<Options['settings']>, defaultModel?: { provider: string; model: string }) => {
      const { ctx, adapter, agent, render } = await fixture({ settings, script: [textResponse(REPLY)] })
      vi.spyOn(adapter, 'resolveModel').mockImplementation(async (provider, model) => ({ provider, id: model, name: model, reasoning: { efforts } }))
      if (defaultModel !== undefined) await ctx.use(SubagentModelSelectionConfig, { defaultModel })
      await render(await agent('main'))
      return adapter.requests.map(request => [request.model, request.reasoningEffort])
    }
    expect(await run({})).toEqual([['mock', 'off']])
    expect(await run({ subagentReasoningEffort: 'high' }, { provider: 'mock', model: 'small' })).toEqual([['small', 'high']])
  })

  it.each([
    ['auto', textResponse('I need more data.'), 'did not write the interface: its reply contains no interface. Write it yourself in a `ui` block, or answer without one.', 'ANSWER_UI_NO_PROGRAM'],
    ['subagent', maxTokensResponse('```ui\n<Card>'), 'did not write the interface: it stopped early: max-tokens. Answer without an interface.', 'ANSWER_UI_UNFINISHED'],
  ])('tells the main model what to do next under `%s`', async (generator, reply, message, code) => {
    const { ctx, agent, render } = await fixture({ settings: { generator }, script: Array.from({ length: 8 }, () => reply) })
    const main = await agent('main')
    const result = await render(main)
    expect(result).toMatchObject({ isError: true, error: { info: { code } } })
    expect(textOf(result)).toContain(message)
    expect(ctx.agents.list()).toEqual([main])
  })

  it('reports a subagent that cannot start', async () => {
    const { ctx, agent, render } = await fixture()
    const failure = vi.spyOn(ctx.subagents, 'startActivation').mockRejectedValueOnce(new Error('no space left'))
    const result = await render(await agent('main'))
    expect(result).toMatchObject({ isError: true, error: { info: { code: 'ANSWER_UI_UNFINISHED' } } })
    expect(textOf(result)).toContain('no space left. Write it yourself')
    failure.mockRestore()
  })

  it('has no writer that can call a tool', async () => {
    const { adapter, agent, render } = await fixture({ script: [toolCallResponse('t1', 'render_ui', { title: 'x', brief: 'y' }), textResponse(REPLY)] })
    const result = await render(await agent('main'))
    expect(result.isError).not.toBe(true)
    expect(adapter.requests).toHaveLength(2)
    expect(JSON.stringify(adapter.requests[1]?.messages.at(-1))).toContain('render_ui')
  })

  it.each(['the user stops the call', 'the plugin unloads'])('ends the subagent when %s', async (cause) => {
    const { ctx, plugin, adapter, agent, render } = await fixture({ script: ['hang'] })
    const main = await agent('main')
    const call = new AbortController()
    const running = render(main, {}, call.signal)
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    expect(ctx.agents.list()).toHaveLength(2)
    if (cause === 'the user stops the call') call.abort(new Error('stopped'))
    else await plugin.dispose()
    expect((await running).isError).toBe(true)
    expect(ctx.agents.list()).toEqual([main])
  })

  it('reports a subagent that does not release its resources, and still returns the program', async () => {
    const { ctx, warnings, agent, render } = await fixture({ script: [textResponse(REPLY)] })
    const start = ctx.subagents.startActivation.bind(ctx.subagents)
    vi.spyOn(ctx.subagents, 'startActivation').mockImplementationOnce(async (spec) => {
      const activation = await start(spec)
      return { ...activation, dispose: async () => { await activation.dispose(); throw new Error('still open') } }
    })
    expect((await render(await agent('main'))).isError).not.toBe(true)
    expect(warnings).toEqual([expect.stringContaining('still open')])
  })

  it('needs a brief and the main conversation', async () => {
    const { agent, render } = await fixture()
    expect(textOf(await render(await agent('main'), { brief: ' ' }))).toContain('brief must describe the interface')
    expect(textOf(await render(undefined))).toContain('needs the agent whose answer shows the interface')
    expect(await render(await agent('child', 'subagent'))).toMatchObject({ isError: true, error: { info: { code: 'ANSWER_UI_SUBAGENT_SESSION' } } })
  })

  it('stops an observer that leaves before its call starts', async () => {
    const { ctx, agent } = await fixture()
    const lifetime = new AbortController()
    const next = ctx.answerUi.follow((await agent('main')).session.id, 'never', lifetime.signal)[Symbol.asyncIterator]().next()
    lifetime.abort()
    expect(await next).toEqual({ done: true, value: undefined })
  })
})

it('owns its form and applies saved changes by starting again', async () => {
  const { ctx, plugin, agent, prompt } = await fixture({ settings: { generator: 'agent' } })
  const withdraw = vi.fn()
  const configure = vi.fn((_options: object, _owner: { readonly id: number }) => withdraw)
  ctx.provide('settings', { configure } as never)
  await vi.waitFor(() => { expect(configure).toHaveBeenCalledOnce() })
  expect(configure.mock.calls[0]?.[0]).toEqual({ auto: false })
  expect(configure.mock.calls[0]?.[1].id).toBe(plugin.id)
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

it('keeps the model-facing text stable', () => {
  expect({
    section: ANSWER_UI_SECTION, choice: GENERATOR_CHOICE, forced: RENDER_UI_SECTION, tool: RENDER_UI_DESCRIPTION,
    writer: WRITER_INSTRUCTIONS, harness: HARNESS_ACCESS, harnessTool: RENDER_UI_HARNESS,
  }).toMatchSnapshot()
})
