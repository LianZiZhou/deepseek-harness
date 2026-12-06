import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { createUnpublishedSession, MemorySessionDataService, unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'

/** A fresh Memory-backed provider owned by the calling test. */
async function memoryFixtureContext(): Promise<Context> {
  const fixtureCtx = new Context()
  onTestFinished(() => fixtureCtx.fiber.dispose())
  await fixtureCtx.plugin(MemorySessionDataService)
  return fixtureCtx
}
import { brandString } from '@deepseek-ai/dsh-brand'
import { createToolResultMessage, type ToolCallId, type ToolSchema } from '@deepseek-ai/dsh-llm'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import { type SessionId, SessionSeq, SESSION_FORMAT_VERSION, type SessionEvent } from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { projectToolSchema } from '@deepseek-ai/dsh-tools'
import UserQuestionService, {
  isTimedAskUserQuestionSchema,
  type AskUserQuestionAnswer,
  type AskUserQuestionRequest,
} from '@deepseek-ai/dsh-user-questions'
// The fold is the projection's own reader of a recorded result, not a service method.
import { foldUserQuestions } from '@deepseek-ai/dsh-user-questions/src/projection.ts'
import * as toolAskUser from '@deepseek-ai/dsh-tool-ask-user'
import { effectiveTimeout } from '@deepseek-ai/dsh-tool-ask-user/src/timed.ts'

const testToolSignal = new AbortController().signal

/** The `request/header` event that records the exact tool schemas the model saw. */
function headerEvent(seq: number, tools: ToolSchema[]): SessionEvent {
  return {
    type: 'request/header', seq: SessionSeq(seq), time: seq,
    data: { header: { config: { provider: 'deepseek-official', model: 'deepseek-v4-flash' }, tools }, reason: 'initial' },
  }
}

/** The `tool/call` event a recorded `ask_user_question` call appends. */
function askedEvent(seq: number, callId: string, argumentsText: string): SessionEvent {
  return {
    type: 'tool/call', seq: SessionSeq(seq), time: seq,
    data: { turn: 1, step: 1, callId: brandString<ToolCallId>(callId), name: 'ask_user_question', arguments: argumentsText },
  }
}

/** The `tool/result` event that records one rendered result text. */
function resultedEvent(seq: number, callId: string, text: string): SessionEvent {
  return {
    type: 'tool/result', seq: SessionSeq(seq), time: seq,
    data: {
      turn: 1, step: 1,
      message: createToolResultMessage({ callId: brandString<ToolCallId>(callId), content: [{ type: 'text', text }], isError: false }),
    },
  } as SessionEvent
}

interface QuestionAnswerer {
  ask(request: AskUserQuestionRequest): Promise<AskUserQuestionAnswer>
}

function registerQuestionAnswerer(ctx: Context, answerer: QuestionAnswerer): () => void {
  return ctx.on('user-questions/request', request => answerer.ask(request))
}

interface OptionSchemaShape {
  properties: {
    questions: {
      items: {
        properties: {
          options: {
            items: {
              properties: Record<string, { type: string }>
            }
          }
        } & Record<string, unknown>
      }
    }
  }
}

async function setup(
  config: toolAskUser.Config = { mode: 'timed', timeout: -1 },
  settings: { timeout?: number; allowSubagentQuestions?: boolean } = {},
) {
  const ctx = new Context()
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(UserQuestionService, settings)
  await ctx.plugin(toolAskUser, config)
  return ctx
}

async function stubAgent(id: string, delegationDepth = 0, origin?: 'subagent'): Promise<Agent> {
  const agentId = brandString<SessionId>(id)
  const agent: Agent = {
    id: agentId,
    options: {},
    session: await createUnpublishedSession(await memoryFixtureContext(), {
      id: agentId, seed: [], header: {
        version: SESSION_FORMAT_VERSION, id: agentId, createdAt: 0, isSeeded: false, delegationDepth,
        ...origin === undefined ? {} : { origin },
      },
    }),
    model: unsupportedModel(),
    inbox: {
      nextTurn: [], nextStep: [], clear() {}, append() {}, prepend() {},
      replace: () => false, remove: () => false, splice: () => [],
    },
    status: 'idle',
    ctx: new Context(),
    send() {}, followup() {}, steer() {}, inject() {}, cancel() {},
    runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
  return agent
}

describe('ask_user_question tool', () => {
  it('keeps the blocking legacy tool when apply receives no config', async () => {
    const ctx = new Context()
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    await ctx.plugin(UserQuestionService)

    toolAskUser.apply(ctx)

    const schema = ctx.tools.getAll().find(tool => tool.name === 'ask_user_question')
    expect(schema?.parameters).not.toHaveProperty('properties.timeout')
    expect(schema?.description).toContain('Ask the user a concise question')
  })

  it('registers the timed tool only when the Cordis row opts in', async () => {
    const ctx = await setup({ mode: 'timed' })

    const schema = ctx.tools.getAll().find(tool => tool.name === 'ask_user_question')

    expect(schema?.parameters).toHaveProperty('properties.timeout')
    expect(JSON.stringify(schema)).toContain('pending')
    expect(JSON.stringify(schema)).toContain('Wait seconds for the entire batch (default 120)')
  })

  it('falls back to the 120 second wait when apply receives a row without a timeout', async () => {
    const ctx = new Context()
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    await ctx.plugin(UserQuestionService)

    toolAskUser.apply(ctx, { mode: 'timed' })

    expect(JSON.stringify(ctx.tools.getAll().find(tool => tool.name === 'ask_user_question'))).toContain('Wait seconds for the entire batch (default 120)')
  })

  it('returns the answer batch when the Client answers inside the configured wait', async () => {
    const ctx = await setup({ mode: 'timed', timeout: 30 })
    registerQuestionAnswerer(ctx, {
      async ask() {
        return { answers: [{ id: 'continue', selected: ['yes'] }] }
      },
    })
    const agent = { ...await stubAgent('timed-in-time'), steer: vi.fn() } as Agent
    ctx.agents.enter(agent)

    const result = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('ask-in-time'),
      name: 'ask_user_question',
      arguments: { questions: [{ id: 'continue', question: 'Continue?' }] },
      agent,
    })

    expect(result).toMatchObject({
      isError: false,
      content: [{ type: 'text', text: '{"answers":[{"id":"continue","selected":["yes"]}]}' }],
    })
    await ctx.fiber.dispose()
  })

  it('describes the configured default timeout to the model', async () => {
    const ctx = await setup({ mode: 'timed', timeout: 45 })

    const schema = ctx.tools.getAll().find(tool => tool.name === 'ask_user_question')

    expect(ctx.tools.get('ask_user_question')?.environment).toBe('independent')
    expect(JSON.stringify(schema)).toContain('Wait seconds for the entire batch (default 45); omit unless the user specifies a duration. Use -1 only when an answer is required before proceeding.')
    expect(JSON.stringify(schema)).not.toContain('Wait seconds for the entire batch (default 120)')
  })

  it('registers a model-facing tool schema', async () => {
    const ctx = await setup()
    const schema = ctx.tools.getAll().find(tool => tool.name === 'ask_user_question')

    expect(schema).toMatchObject({
      name: 'ask_user_question',
      parameters: {
        type: 'object',
        properties: {
          questions: { type: 'array' },
          timeout: { type: 'integer' },
        },
        required: ['questions'],
      },
    })
    const parameters = schema?.parameters as unknown as OptionSchemaShape
    expect(parameters.properties.questions.items.properties).toMatchObject({
      id: { type: 'string' },
      question: { type: 'string' },
      header: { type: 'string' },
      options: { type: 'array' },
      multi_select: { type: 'boolean' },
    })
    expect(parameters.properties.questions.items.properties.options.items.properties).toMatchObject({
      label: { type: 'string' },
      description: { type: 'string' },
    })
    expect(parameters.properties.questions.items.properties.options.items.properties).not.toHaveProperty('value')
    expect(parameters.properties.questions.items.properties.options.items.properties).not.toHaveProperty('recommended')
    expect(parameters.properties.questions.items.properties.options.items.properties).not.toHaveProperty('preview')
    expect(schema?.description).toContain('An answer item with empty selected and no custom means the user skipped that question: '
      + 'continue without it, do not ask it again, and do not treat the skip as permission.')
  })

  it('lets Cordis select the exact legacy blocking tool instead of the timed tool', async () => {
    const ctx = await setup({ mode: 'legacy' })
    const seen: AskUserQuestionRequest[] = []
    const firstAnswerer = registerQuestionAnswerer(ctx, {
      async ask(request) {
        seen.push(request)
        return { answers: [{ id: 'continue', selected: ['yes'] }] }
      },
    })
    const schemas = ctx.tools.getAll().filter(tool => tool.name === 'ask_user_question')

    expect(schemas).toHaveLength(1)
    expect(schemas[0]).toMatchObject({
      description: 'Ask the user a concise question when you need confirmation, a choice, or missing information before proceeding. '
        + 'An answer item with empty selected and no custom means the user skipped that question: continue without it, do not ask it again, and do not treat the skip as permission.',
      parameters: { properties: { questions: { description: 'Questions to ask the user before continuing.' } } },
    })
    expect(schemas[0]?.parameters.properties).not.toHaveProperty('timeout')
    // The projection tells the two tools apart by this schema alone, so a
    // legacy Session never folds into a question card or a transcript pill.
    expect(isTimedAskUserQuestionSchema(schemas[0]!)).toBe(false)
    expect(foldUserQuestions([
      headerEvent(0, ctx.tools.getAll().map(tool => projectToolSchema(tool, true))),
      askedEvent(1, 'ask-legacy', '{"questions":[{"id":"continue","question":"Continue?"}]}'),
    ])).toEqual({ active: [], settled: [] })

    const result = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('ask-legacy'),
      name: 'ask_user_question',
      arguments: { questions: [{ id: 'continue', question: 'Continue?' }] },
    })
    expect(result).toMatchObject({
      isError: false,
      value: { answers: [{ id: 'continue', selected: ['yes'] }] },
      content: [{ type: 'text', text: '{"answers":[{"id":"continue","selected":["yes"]}]}' }],
    })
    // The legacy request stays unkeyed: its Client card has no tool call row to
    // reopen from, so closing that card still cancels the whole request.
    expect(seen[0]?.wait).toBeUndefined()
    expect(seen[0]?.agent).toBeUndefined()
    expect(seen[0]?.questions).toEqual([{ id: 'continue', question: 'Continue?' }])

    // Every optional field crosses the seam exactly as the original tool
    // carried it, and a custom answer comes back verbatim.
    firstAnswerer()
    registerQuestionAnswerer(ctx, {
      async ask(request) {
        seen.push(request)
        return { answers: [{ id: 'pkg', selected: [], custom: 'bun' }] }
      },
    })
    const agent = await stubAgent('legacy-agent')
    ctx.agents.enter(agent)
    const detailed = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('ask-legacy-detailed'),
      name: 'ask_user_question',
      arguments: { questions: [{
        id: 'pkg', question: 'Which package manager?', header: 'Setup', multi_select: false,
        options: [{ label: 'pnpm (Recommended)', description: 'Workspace default.' }, { label: 'npm' }],
      }] },
      agent,
    })
    expect(seen[1]?.agent).toBe(agent)
    expect(seen[1]?.questions).toEqual([{
      id: 'pkg', question: 'Which package manager?', header: 'Setup', multiSelect: false,
      options: [{ label: 'pnpm (Recommended)', description: 'Workspace default.' }, { label: 'npm' }],
    }])
    expect(detailed).toMatchObject({
      isError: false,
      content: [{ type: 'text', text: '{"answers":[{"id":"pkg","selected":[],"custom":"bun"}]}' }],
    })
  })

  it('asks the registered user-questions provider and projects structured answers to text', async () => {
    const ctx = await setup()
    const seen: AskUserQuestionRequest[] = []
    registerQuestionAnswerer(ctx, {
      async ask(request) {
        seen.push(request)
        return { answers: [{ id: 'pkg', selected: ['pnpm'] }] }
      },
    })

    const result = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('ask-1'),
      name: 'ask_user_question',
      arguments: {
        questions: [{
          id: 'pkg',
          question: 'Which package manager should I use?',
          options: [{ label: 'pnpm', description: 'Use pnpm workspaces.' }],
        }],
      },
    })

    expect(result).toMatchObject({
      isError: false,
      content: [{ type: 'text', text: '{"answers":[{"id":"pkg","selected":["pnpm"]}]}' }],
    })
    expect(seen).toMatchObject([{
      questions: [{
        id: 'pkg',
        question: 'Which package manager should I use?',
        options: [{ label: 'pnpm', description: 'Use pnpm workspaces.' }],
      }],
      // Keyed by the call with no deadline: the Client card is reopenable from
      // the tool call row, and the wait itself stays indefinite.
      wait: { callId: 'ask-1' },
    }])
    expect(seen[0]?.wait?.timed).toBeUndefined()
  })

  it('passes recommended option labels through without adding schema fields', async () => {
    const ctx = await setup()
    const seen: AskUserQuestionRequest[] = []
    registerQuestionAnswerer(ctx, {
      async ask(request) {
        seen.push(request)
        return { answers: [{ id: 'pkg', selected: ['pnpm (Recommended)'] }] }
      },
    })

    await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('ask-recommended'),
      name: 'ask_user_question',
      arguments: {
        questions: [{
          id: 'pkg',
          question: 'Which package manager should I use?',
          options: [
            { label: 'pnpm (Recommended)' },
            { label: 'npm' },
          ],
        }],
      },
    })

    expect(seen[0]?.questions[0]?.options).toEqual([
      { label: 'pnpm (Recommended)' },
      { label: 'npm' },
    ])
  })

  it('projects custom answers and multi-select choices', async () => {
    const ctx = await setup()
    registerQuestionAnswerer(ctx, {
      async ask() {
        return {
          answers: [
            { id: 'targets', selected: ['tests', 'docs'], custom: 'release notes' },
            { id: 'labels-only', selected: ['tests'] },
            { id: 'notes', selected: [], custom: 'ship today' },
            { id: 'optional', selected: [] },
          ],
        }
      },
    })

    const result = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('ask-multi'),
      name: 'ask_user_question',
      arguments: {
        questions: [
          {
            id: 'targets',
            question: 'What should I update?',
            options: [{ label: 'tests' }, { label: 'docs' }],
            multi_select: true,
          },
          {
            id: 'labels-only',
            question: 'Which labels should I keep?',
            options: [{ label: 'tests' }, { label: 'docs' }],
            multi_select: true,
          },
          { id: 'notes', question: 'Any note?' },
          { id: 'optional', question: 'Anything else?' },
        ],
      },
    })

    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected ask_user_question success')
    expect(result.value).toEqual({
      answers: [
        { id: 'targets', selected: ['tests', 'docs'], custom: 'release notes' },
        { id: 'labels-only', selected: ['tests'] },
        { id: 'notes', selected: [], custom: 'ship today' },
        { id: 'optional', selected: [] },
      ],
    })
    expect(result.content).toEqual([{
      type: 'text',
      text: '{"answers":[{"id":"targets","selected":["tests","docs"],"custom":"release notes"},{"id":"labels-only","selected":["tests"]},{"id":"notes","selected":[],"custom":"ship today"},{"id":"optional","selected":[]}]}',
    }])
  })

  it('passes the tool abort signal to the user-questions request', async () => {
    const ctx = await setup()
    const seen: AskUserQuestionRequest[] = []
    registerQuestionAnswerer(ctx, {
      async ask(request) {
        seen.push(request)
        return { answers: [{ id: 'continue', selected: ['ok'] }] }
      },
    })
    const controller = new AbortController()

    await executeToolFixture(ctx, {
      callId: brandString<ToolCallId>('ask-2'),
      name: 'ask_user_question',
      arguments: { questions: [{ id: 'continue', question: 'Continue?' }] },
      signal: controller.signal,
    })

    expect(seen[0]?.signal).toBe(controller.signal)
  })

  it('passes optional header and a resumed runtime root through to the user-questions request', async () => {
    const ctx = await setup()
    const seen: AskUserQuestionRequest[] = []
    registerQuestionAnswerer(ctx, {
      async ask(request) {
        seen.push(request)
        return { answers: [{ id: 'continue', selected: ['ok'] }] }
      },
    })
    const agent = await stubAgent('resumed-root', 1)
    ctx.agents.enter(agent)

    const result = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('ask-3'),
      name: 'ask_user_question',
      arguments: { questions: [{ id: 'continue', header: 'Confirm', question: 'Continue?' }] },
      agent,
    })

    expect(result.content).toEqual([{ type: 'text', text: '{"answers":[{"id":"continue","selected":["ok"]}]}' }])
    expect(seen[0]).toMatchObject({
      questions: [{ id: 'continue', header: 'Confirm', question: 'Continue?' }],
      agent: { id: agent.id },
    })
  })

  it('reports a pending question when the Client settles the configured deadline', async () => {
    const ctx = await setup({ mode: 'timed', timeout: 1 })
    const seen: AskUserQuestionRequest[] = []
    registerQuestionAnswerer(ctx, {
      ask: (request) => {
        seen.push(request)
        const timedOut = new Error('client countdown ended') as Error & { code: string }
        timedOut.name = 'UserQuestionError'
        timedOut.code = 'ASK_TIMED_OUT'
        return Promise.reject(timedOut)
      },
    })
    const agent = { ...await stubAgent('timed-root'), steer: vi.fn() } as Agent
    ctx.agents.enter(agent)
    const settled = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('ask-timeout'),
      name: 'ask_user_question',
      arguments: { questions: [{ id: 'continue', question: 'Continue?' }] },
      agent,
    })

    expect(seen[0]?.wait?.callId).toBe('ask-timeout')
    expect(seen[0]?.wait?.timed).toBe(true)
    expect(settled).toMatchObject({
      isError: false,
      value: { pending: true, callId: 'ask-timeout' },
    })
    const content = settled.content[0]
    expect(content?.type).toBe('text')
    if (content?.type !== 'text') throw new Error('expected a text tool result')
    // One JSON object, instruction included: the `userQuestions` projection and
    // the Client question row both read this recorded text back as JSON, and a
    // prose prefix would make them read a timed-out call as a closed one.
    const payload: unknown = JSON.parse(content.text)
    expect(payload).toEqual({
      pending: true,
      callId: 'ask-timeout',
      message: expect.stringContaining('This is pending, not a skipped answer.') as string,
    })
    expect(content.text).toContain('No answer batch arrived before the timeout.')
    expect(content.text).toContain('Do not treat this as permission.')
    // The question the model timed out on stays answerable: the projection
    // reads the same recorded text, so this pins the two readings together.
    expect(isTimedAskUserQuestionSchema(ctx.tools.getAll().find(tool => tool.name === 'ask_user_question')!)).toBe(true)
    expect(foldUserQuestions([
      headerEvent(0, ctx.tools.getAll().map(tool => projectToolSchema(tool, true))),
      askedEvent(1, 'ask-timeout', '{"questions":[{"id":"continue","question":"Continue?"}]}'),
      resultedEvent(2, 'ask-timeout', content.text),
    ]).active).toEqual([{
      callId: 'ask-timeout',
      questions: [{ id: 'continue', question: 'Continue?' }],
      state: 'continued',
    }])
    await ctx.fiber.dispose()
  })

  it('holds an unclaimed timed question until the deadline and then reports it pending', async () => {
    vi.useFakeTimers()
    try {
      const ctx = await setup({ mode: 'timed', timeout: 1 })
      const agent = { ...await stubAgent('timed-unclaimed'), steer: vi.fn() } as Agent
      ctx.agents.enter(agent)
      const result = executeToolFixture(ctx, {
        signal: testToolSignal,
        callId: brandString<ToolCallId>('ask-unclaimed'),
        name: 'ask_user_question',
        arguments: { questions: [{ id: 'continue', question: 'Continue?' }] },
        agent,
      })

      await vi.advanceTimersByTimeAsync(1_000)

      await expect(result).resolves.toMatchObject({ isError: false, value: { pending: true, callId: 'ask-unclaimed' } })
      await ctx.fiber.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('requires a live agent for the timed path', async () => {
    const ctx = await setup({ mode: 'timed' })

    const result = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('ask-no-agent'),
      name: 'ask_user_question',
      arguments: { questions: [{ id: 'continue', question: 'Continue?' }] },
    })

    expect(result).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: 'Error: timed questions require a live agent' }],
      error: { info: { name: 'ToolContextUnavailableError', code: 'TOOL_CONTEXT_UNAVAILABLE' } },
    })
  })

  it.each([0, 1.5, 2_147_484])('rejects invalid timeout %s', async (timeout) => {
    const ctx = await setup({ mode: 'timed', timeout: -1 })

    const result = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>(`ask-invalid-${timeout}`),
      name: 'ask_user_question',
      arguments: { questions: [{ id: 'continue', question: 'Continue?' }], timeout },
    })

    expect(result.isError).toBe(true)
    expect(result.content[0]).toMatchObject({ type: 'text' })
    expect(result.content[0]?.type === 'text' ? result.content[0].text : '').toMatch(/timeout.*integer/i)
    expect(result.error?.info).toEqual({ name: 'ToolArgsError', code: 'INVALID_ARGS' })
  })

  it('rejects duplicate question ids before dispatching a timed call', async () => {
    const ctx = await setup({ mode: 'timed', timeout: -1 })
    const answerer = vi.fn(async (): Promise<AskUserQuestionAnswer> => ({ answers: [] }))
    registerQuestionAnswerer(ctx, { ask: answerer })

    const result = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('ask-duplicate-ids'),
      name: 'ask_user_question',
      arguments: { questions: [
        { id: 'scope', question: 'Choose a scope.' },
        { id: 'scope', question: 'Confirm the scope.' },
      ], timeout: -1 },
    })

    expect(result).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: 'Error: invalid arguments: question id "scope" must be unique within this call' }],
      error: { info: { name: 'ToolArgsError', code: 'INVALID_ARGS' } },
    })
    expect(answerer).not.toHaveBeenCalled()
  })

  it('allows separate timed calls to reuse a question id', async () => {
    const ctx = await setup({ mode: 'timed', timeout: -1 })
    const answerer = vi.fn(async (): Promise<AskUserQuestionAnswer> => ({
      answers: [{ id: 'scope', selected: ['Tools'] }],
    }))
    registerQuestionAnswerer(ctx, { ask: answerer })

    for (const callId of ['first-scope', 'second-scope']) {
      const result = await executeToolFixture(ctx, {
        signal: testToolSignal,
        callId: brandString<ToolCallId>(callId),
        name: 'ask_user_question',
        arguments: { questions: [{ id: 'scope', question: 'Choose a scope.' }], timeout: -1 },
      })
      expect(result.isError).toBe(false)
    }
    expect(answerer).toHaveBeenCalledTimes(2)
  })

  it('returns structured user-questions errors through tool execution', async () => {
    const ctx = await setup()

    const result = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('ask-no-provider'),
      name: 'ask_user_question',
      arguments: { questions: [{ id: 'continue', question: 'Continue?' }] },
    })

    expect(result).toMatchObject({
      isError: true,
      error: { info: { name: 'UserQuestionError', code: 'NO_PROVIDER' } },
    })
  })

  it('rejects a live subagent with a structured DELEGATED_CALLER error', async () => {
    const ctx = await setup()
    const seen: AskUserQuestionRequest[] = []
    registerQuestionAnswerer(ctx, {
      async ask(request) {
        seen.push(request)
        return { answers: [{ id: 'continue', selected: ['ok'] }] }
      },
    })
    const root = await stubAgent('root', 0)
    const child = await stubAgent('child', 0, 'subagent')
    ctx.agents.enter(root)
    ctx.agents.enter(child)

    const result = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('ask-delegated'),
      name: 'ask_user_question',
      arguments: { questions: [{ id: 'continue', question: 'Continue?' }] },
      agent: child,
    })

    expect(result).toMatchObject({
      isError: true,
      error: { info: { name: 'UserQuestionError', code: 'DELEGATED_CALLER' } },
      content: [{
        type: 'text',
        text: "Error: human interaction is unavailable while the calling agent is owned by another live agent; include the unresolved question or decision in the child agent's final result",
      }],
    })
    expect(seen).toHaveLength(0)
  })

  it('returns a structured error for empty question batches', async () => {
    const ctx = await setup()

    const result = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('ask-empty'),
      name: 'ask_user_question',
      arguments: { questions: [] },
    })

    expect(result).toMatchObject({
      isError: true,
      error: { info: { name: 'UserQuestionError', code: 'EMPTY_QUESTIONS' } },
    })
  })

  it('unregisters the tool when its plugin fiber is disposed', async () => {
    const ctx = new Context()
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    await ctx.plugin(UserQuestionService)
    const fiber = await ctx.plugin(toolAskUser)
    expect(ctx.tools.get('ask_user_question')).toBeDefined()
    expect(ctx.tools.get('ask_user_question')?.environment).toBe('independent')

    await fiber.dispose()

    expect(ctx.tools.get('ask_user_question')).toBeUndefined()
  })
})

describe('user wait setting', () => {
  it.each([
    [undefined, 120, undefined, 120],
    [30, 120, undefined, 30],
    [-1, 120, undefined, -1],
    [undefined, 120, -1, -1],
    [30, 120, -1, -1],
    [undefined, 120, 300, 300],
    [600, 120, 300, 300],
    [-1, 120, 300, 300],
    [60, 120, 300, 60],
  ])('requested %s with row default %s and user setting %s waits %s', (requested, rowDefault, user, expected) => {
    expect(effectiveTimeout(requested, rowDefault, user)).toBe(expected)
  })

  it('waits until the user answers when the user setting has no limit', async () => {
    const ctx = await setup({ mode: 'timed', timeout: 1 }, { timeout: -1 })
    const askTimed = vi.spyOn(ctx.userQuestions, 'askTimed')
    const seen: AskUserQuestionRequest[] = []
    registerQuestionAnswerer(ctx, {
      async ask(request) {
        seen.push(request)
        return { answers: [{ id: 'continue', selected: ['yes'] }] }
      },
    })
    const agent = await stubAgent('unlimited-root')
    ctx.agents.enter(agent)

    const result = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('ask-unlimited'),
      name: 'ask_user_question',
      arguments: { questions: [{ id: 'continue', question: 'Continue?' }], timeout: 5 },
      agent,
    })

    expect(result).toMatchObject({ isError: false, value: { answers: [{ id: 'continue', selected: ['yes'] }] } })
    expect(askTimed).not.toHaveBeenCalled()
    expect(seen[0]?.wait).toEqual({ callId: 'ask-unlimited' })
    await ctx.fiber.dispose()
  })

  it('caps the timed wait at a positive user setting', async () => {
    const ctx = await setup({ mode: 'timed', timeout: 120 }, { timeout: 45 })
    const askTimed = vi.spyOn(ctx.userQuestions, 'askTimed')
      .mockResolvedValue({ answers: [{ id: 'continue', selected: ['yes'] }] })
    const agent = await stubAgent('capped-root')
    ctx.agents.enter(agent)

    for (const [callId, timeout] of [['ask-default', undefined], ['ask-long', 600], ['ask-short', 10]] as const) {
      await executeToolFixture(ctx, {
        signal: testToolSignal,
        callId: brandString<ToolCallId>(callId),
        name: 'ask_user_question',
        arguments: { questions: [{ id: 'continue', question: 'Continue?' }], ...timeout === undefined ? {} : { timeout } },
        agent,
      })
    }

    expect(askTimed.mock.calls.map(call => call[2])).toEqual([45_000, 45_000, 10_000])
    await ctx.fiber.dispose()
  })
})

describe('subagent questions', () => {
  function stubSubagents(names: { self: string; parent?: string }) {
    const sendMessage = vi.fn((_sender: Agent, _target: SessionId, _content: unknown, _options: { signal: AbortSignal }) =>
      Promise.resolve('message-1'))
    const resolveName = vi.fn((_caller: Agent, name: string) => Promise.resolve(brandString<SessionId>(`${name}-session`)))
    return { namesOf: vi.fn((): { self: string; parent?: string } => names), resolveName, sendMessage }
  }

  async function subagentSetup(config: toolAskUser.Config, allowSubagentQuestions: boolean) {
    const ctx = await setup(config, { allowSubagentQuestions })
    const subagents = stubSubagents({ self: 'lead/researcher', parent: 'lead' })
    ctx.provide('subagents', subagents as never)
    const seen: AskUserQuestionRequest[] = []
    registerQuestionAnswerer(ctx, {
      async ask(request) {
        seen.push(request)
        return { answers: [{ id: 'scope', selected: ['all'] }] }
      },
    })
    const root = await stubAgent('root', 0)
    const child = await stubAgent('child', 0, 'subagent')
    ctx.agents.enter(root)
    ctx.agents.enter(child)
    return { ctx, subagents, seen, child }
  }

  const question = {
    id: 'scope', question: 'Which modules should change?', header: 'Scope',
    options: [{ label: 'all', description: 'Every module' }, { label: 'core' }], multi_select: false,
  }

  it.each([['legacy' as const], ['timed' as const]])('sends a %s subagent question to the delegating agent when allowed', async (mode) => {
    const { ctx, subagents, seen, child } = await subagentSetup({ mode, timeout: 30 }, true)

    const result = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('ask-forwarded'),
      name: 'ask_user_question',
      arguments: { questions: [question] },
      agent: child,
    })

    expect(seen).toHaveLength(0)
    expect(subagents.resolveName).toHaveBeenCalledWith(child, 'lead', testToolSignal)
    const [sender, target, content] = subagents.sendMessage.mock.calls[0]!
    expect(sender).toBe(child)
    expect(target).toBe('lead-session')
    expect(content).toEqual([{ type: 'text', text: expect.any(String) as string }])
    const text = (content as { text: string }[])[0]!.text
    expect(JSON.parse(text)).toEqual({
      kind: 'question_from_subagent',
      from: 'lead/researcher',
      callId: 'ask-forwarded',
      questions: [question],
      instructions: 'Agent "lead/researcher" needs these answers to continue its task. '
        + 'If you can answer them yourself, send the answers to "lead/researcher" with send_message. '
        + 'Otherwise ask the user with ask_user_question, then send the user\'s answers to "lead/researcher" with send_message. '
        + 'If no answer is available, tell "lead/researcher" so it can continue without one.',
    })
    expect(result).toMatchObject({ isError: false, value: { forwarded: true, to: 'lead' } })
    const rendered = result.content[0]
    if (rendered?.type !== 'text') throw new Error('expected a text tool result')
    expect(JSON.parse(rendered.text)).toEqual({
      forwarded: true,
      to: 'lead',
      message: 'The user is not reachable from here, so these questions went to agent "lead", '
        + 'which will answer them or ask the user. The answers will arrive as a message from that agent. '
        + 'Continue independent work meanwhile; if nothing else can proceed without the answers, end your turn, '
        + 'and that message will start a new turn. Do not treat this as permission.',
    })
    if (mode === 'timed') {
      // A forwarded call is neither answerable nor answered in the subagent's own Session.
      expect(foldUserQuestions([
        headerEvent(0, ctx.tools.getAll().map(tool => projectToolSchema(tool, true))),
        askedEvent(1, 'ask-forwarded', JSON.stringify({ questions: [question] })),
        resultedEvent(2, 'ask-forwarded', rendered.text),
      ])).toEqual({ active: [], settled: [] })
    }
    await ctx.fiber.dispose()
  })

  it('keeps refusing a subagent question while the setting is off', async () => {
    const { ctx, subagents, seen, child } = await subagentSetup({ mode: 'timed', timeout: 30 }, false)

    const result = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('ask-refused'),
      name: 'ask_user_question',
      arguments: { questions: [question] },
      agent: child,
    })

    expect(result).toMatchObject({ isError: true, error: { info: { name: 'UserQuestionError', code: 'DELEGATED_CALLER' } } })
    expect(subagents.sendMessage).not.toHaveBeenCalled()
    expect(seen).toHaveLength(0)
    await ctx.fiber.dispose()
  })

  it('forwards a question that carries only its required fields', async () => {
    const { ctx, subagents, child } = await subagentSetup({ mode: 'legacy' }, true)

    await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('ask-minimal'),
      name: 'ask_user_question',
      arguments: { questions: [{ id: 'go', question: 'Proceed?' }] },
      agent: child,
    })

    const text = (subagents.sendMessage.mock.calls[0]![2] as { text: string }[])[0]!.text
    expect((JSON.parse(text) as { questions: unknown }).questions).toEqual([{ id: 'go', question: 'Proceed?' }])
    await ctx.fiber.dispose()
  })

  it('refuses a subagent question when the subagent has no delegating agent name', async () => {
    const { ctx, subagents, child } = await subagentSetup({ mode: 'legacy' }, true)
    subagents.namesOf.mockReturnValue({ self: 'orphan' })

    const result = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('ask-orphan'),
      name: 'ask_user_question',
      arguments: { questions: [question] },
      agent: child,
    })

    expect(result).toMatchObject({ isError: true, error: { info: { name: 'UserQuestionError', code: 'DELEGATED_CALLER' } } })
    expect(subagents.sendMessage).not.toHaveBeenCalled()
    await ctx.fiber.dispose()
  })

  it('refuses a subagent question when the composition has no subagent service', async () => {
    const ctx = await setup({ mode: 'legacy' }, { allowSubagentQuestions: true })
    const child = await stubAgent('child', 0, 'subagent')
    ctx.agents.enter(child)

    const result = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('ask-no-service'),
      name: 'ask_user_question',
      arguments: { questions: [question] },
      agent: child,
    })

    expect(result).toMatchObject({ isError: true, error: { info: { name: 'UserQuestionError', code: 'DELEGATED_CALLER' } } })
    await ctx.fiber.dispose()
  })

  it('asks the user directly for a root agent even when the setting is on', async () => {
    const { ctx, subagents, seen } = await subagentSetup({ mode: 'legacy' }, true)
    const root = ctx.agents.get(brandString<SessionId>('root'))!

    const result = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('ask-root'),
      name: 'ask_user_question',
      arguments: { questions: [question] },
      agent: root,
    })

    expect(result).toMatchObject({ isError: false, value: { answers: [{ id: 'scope', selected: ['all'] }] } })
    expect(seen).toHaveLength(1)
    expect(subagents.sendMessage).not.toHaveBeenCalled()
    await ctx.fiber.dispose()
  })
})
