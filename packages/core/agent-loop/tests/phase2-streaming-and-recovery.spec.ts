import { createTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime, {
  createUserMessage,
  type GenerateOptions,
  type StreamChunk,
  type ToolCallId,
} from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { MockAdapter, maxTokensResponse, textResponse, toolCallResponse } from './mock-adapter.ts'

class AsyncStreamAdapter extends MockAdapter {
  constructor(private readonly handler: (req: GenerateOptions) => AsyncIterable<StreamChunk>) {
    super([])
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    yield* this.handler(options)
  }
}

async function createHarness(
  adapter: MockAdapter,
  loopConfig: {
    enableStreamingToolExecution?: boolean
    maxOutputTokensRecoveryAttempts?: number
  } = {},
) {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { ...loopConfig })
  ctx.llm.registerAdapter(['mock'], adapter)
  onTestFinished(() => ctx.fiber.dispose())
  return ctx
}

function send(agent: Agent, text: string) {
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
}

describe('Phase 2A (#1): streaming tool execution', () => {
  it('dispatches parallel tool calls while the model stream is still open and commits in model order', async () => {
    const timeline: string[] = []
    const toolStarted = Promise.withResolvers<undefined>()
    const releaseStream = Promise.withResolvers<undefined>()
    let turnCallCount = 0

    const adapter = new AsyncStreamAdapter(async function* () {
      turnCallCount++
      if (turnCallCount === 1) {
        const id1 = brandString<ToolCallId>('call-p1')
        const id2 = brandString<ToolCallId>('call-p2')
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield {
          type: 'block-end',
          index: 0,
          block: { type: 'tool-call', id: id1, name: 'fast_read', arguments: JSON.stringify({ id: 'first' }) },
        }
        // Hold the stream open until the parallel tool actually begins executing.
        await toolStarted.promise
        timeline.push('stream-saw-tool-start')
        yield { type: 'block-start', index: 1, blockType: 'tool-call' }
        yield {
          type: 'block-end',
          index: 1,
          block: { type: 'tool-call', id: id2, name: 'fast_read', arguments: JSON.stringify({ id: 'second' }) },
        }
        await releaseStream.promise
        timeline.push('stream-finish')
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }
      for (const chunk of textResponse('all done')) yield chunk
    })

    const ctx = await createHarness(adapter, { enableStreamingToolExecution: true })
    ctx.tools.register(defineContentToolFixture({
      name: 'fast_read',
      description: 'Read-only parallel fixture',
      parameters: {
        id: { type: 'string', required: true },
      },
      isConcurrencySafe: () => true,
      async execute(args) {
        timeline.push(`tool-start:${args.id}`)
        if (args.id === 'first') toolStarted.resolve(undefined)
        if (args.id === 'second') releaseStream.resolve(undefined)
        return [{ type: 'text', text: `ok:${args.id}` }]
      },
    }))

    const agent = await createTestAgent(ctx, brandString<SessionId>('streaming-parallel'), {
      provider: 'mock',
      model: 'mock',
    })
    send(agent, 'run parallel reads')
    await agent.whenIdle()

    expect(timeline.indexOf('tool-start:first')).toBeGreaterThanOrEqual(0)
    expect(timeline.indexOf('tool-start:first')).toBeLessThan(timeline.indexOf('stream-finish'))
    expect(timeline.indexOf('stream-saw-tool-start')).toBeLessThan(timeline.indexOf('stream-finish'))

    // Session log must remain strictly ordered: assistant/message -> tool/call(p1) -> tool/result(p1) -> tool/call(p2) -> tool/result(p2)
    const types = agent.session.snapshotEvents()
      .filter(e => e.type === 'assistant/message' || e.type === 'tool/call' || e.type === 'tool/result')
      .map((e) => {
        if (e.type === 'tool/call') return `call:${e.data.callId}`
        if (e.type === 'tool/result') return `result:${e.data.message.toolCallId}`
        return 'assistant'
      })
    expect(types.slice(0, 5)).toEqual([
      'assistant',
      'call:call-p1',
      'result:call-p1',
      'call:call-p2',
      'result:call-p2',
    ])
  })

  it('stops speculative dispatch at an exclusive barrier until the stream completes', async () => {
    const startedDuringStream: string[] = []
    let streamClosed = false
    let turnCallCount = 0

    const adapter = new AsyncStreamAdapter(async function* () {
      turnCallCount++
      if (turnCallCount === 1) {
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield {
          type: 'block-end',
          index: 0,
          block: { type: 'tool-call', id: brandString<ToolCallId>('call-ex'), name: 'write_tool', arguments: '{}' },
        }
        yield { type: 'block-start', index: 1, blockType: 'tool-call' }
        yield {
          type: 'block-end',
          index: 1,
          block: { type: 'tool-call', id: brandString<ToolCallId>('call-after'), name: 'read_tool', arguments: '{}' },
        }
        await new Promise(resolve => setTimeout(resolve, 25))
        streamClosed = true
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }
      for (const chunk of textResponse('done')) yield chunk
    })

    const ctx = await createHarness(adapter, { enableStreamingToolExecution: true })
    ctx.tools.register(defineContentToolFixture({
      name: 'write_tool',
      description: 'Exclusive write fixture',
      parameters: {},
      async execute() {
        if (!streamClosed) startedDuringStream.push('write_tool')
        return [{ type: 'text', text: 'written' }]
      },
    }))
    ctx.tools.register(defineContentToolFixture({
      name: 'read_tool',
      description: 'Parallel read fixture',
      parameters: {},
      isConcurrencySafe: () => true,
      async execute() {
        if (!streamClosed) startedDuringStream.push('read_tool')
        return [{ type: 'text', text: 'read' }]
      },
    }))

    const agent = await createTestAgent(ctx, brandString<SessionId>('streaming-barrier'), {
      provider: 'mock',
      model: 'mock',
    })
    send(agent, 'write then read')
    await agent.whenIdle()

    expect(startedDuringStream).toEqual([])
  })

  it('aborts and discards speculative tool calls cleanly without orphan events when the stream hits max-tokens', async () => {
    const toolStarted = Promise.withResolvers<undefined>()
    let toolSignalAborted = false

    const adapter = new AsyncStreamAdapter(async function* () {
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield {
        type: 'block-end',
        index: 0,
        block: { type: 'tool-call', id: brandString<ToolCallId>('call-spec'), name: 'slow_read', arguments: '{}' },
      }
      await toolStarted.promise
      yield { type: 'finish', reason: { kind: 'max-tokens' } }
    })

    const ctx = await createHarness(adapter, { enableStreamingToolExecution: true })
    ctx.tools.register(defineContentToolFixture({
      name: 'slow_read',
      description: 'Slow parallel read fixture',
      parameters: {},
      isConcurrencySafe: () => true,
      async execute(_args, exec) {
        toolStarted.resolve(undefined)
        await new Promise<void>((resolve) => {
          if (exec.signal.aborted) {
            toolSignalAborted = true
            resolve()
            return
          }
          exec.signal.addEventListener('abort', () => {
            toolSignalAborted = true
            resolve()
          }, { once: true })
        })
        return [{ type: 'text', text: 'never committed' }]
      },
    }))

    const agent = await createTestAgent(ctx, brandString<SessionId>('streaming-discard'), {
      provider: 'mock',
      model: 'mock',
    })
    send(agent, 'trigger truncation')
    await agent.whenIdle()

    expect(toolSignalAborted).toBe(true)
    const events = agent.session.snapshotEvents()
    expect(events.filter(e => e.type === 'tool/call')).toHaveLength(0)
    expect(events.filter(e => e.type === 'tool/result')).toHaveLength(0)
    const turnEnd = events.findLast(e => e.type === 'turn/end')
    expect(turnEnd?.type === 'turn/end' && turnEnd.data.reason).toEqual({ kind: 'max-tokens' })
  })
})

describe('Phase 2B (#7): max-tokens truncation recovery', () => {
  it('continues automatically up to maxOutputTokensRecoveryAttempts and completes cleanly', async () => {
    const adapter = new MockAdapter([
      maxTokensResponse('Part 1...'),
      maxTokensResponse('Part 2...'),
      textResponse('Part 3 complete.'),
    ])
    const ctx = await createHarness(adapter, { maxOutputTokensRecoveryAttempts: 3 })
    const agent = await createTestAgent(ctx, brandString<SessionId>('max-tokens-recover'), {
      provider: 'mock',
      model: 'mock',
    })

    send(agent, 'write a long response')
    await agent.whenIdle()

    const events = agent.session.snapshotEvents()
    const nudges = events
      .filter(e => e.type === 'user/message' && e.data.source.kind === 'truncation-recovery')
      .map(e => (e.type === 'user/message' ? e.data.source : undefined))
    expect(nudges).toEqual([
      { kind: 'truncation-recovery', attempt: 1 },
      { kind: 'truncation-recovery', attempt: 2 },
    ])
    const turnEnd = events.findLast(e => e.type === 'turn/end')
    expect(turnEnd?.type === 'turn/end' && turnEnd.data.reason).toEqual({ kind: 'completed' })
  })

  it('stops with max-tokens once recovery attempts are exhausted', async () => {
    const adapter = new MockAdapter([
      maxTokensResponse('Chunk 1'),
      maxTokensResponse('Chunk 2'),
      maxTokensResponse('Chunk 3'),
    ])
    const ctx = await createHarness(adapter, { maxOutputTokensRecoveryAttempts: 2 })
    const agent = await createTestAgent(ctx, brandString<SessionId>('max-tokens-exhausted'), {
      provider: 'mock',
      model: 'mock',
    })

    send(agent, 'never ends')
    await agent.whenIdle()

    const events = agent.session.snapshotEvents()
    const nudges = events.filter(e => e.type === 'user/message' && e.data.source.kind === 'truncation-recovery')
    expect(nudges).toHaveLength(2)
    const turnEnd = events.findLast(e => e.type === 'turn/end')
    expect(turnEnd?.type === 'turn/end' && turnEnd.data.reason).toEqual({ kind: 'max-tokens' })
  })

  it('tailors nudge when a tool call was cut off and resets recovery count after a normal tool step', async () => {
    let callNum = 0
    const adapter = new AsyncStreamAdapter(async function* () {
      callNum++
      if (callNum === 1) {
        // Cut off mid tool-call delta
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id: brandString<ToolCallId>('cut-1'), name: 'ping', argumentsDelta: '{"x":' }
        yield { type: 'finish', reason: { kind: 'max-tokens' } }
        return
      }
      if (callNum === 2) {
        for (const chunk of toolCallResponse('ok-1', 'ping', {})) yield chunk
        return
      }
      if (callNum === 3) {
        for (const chunk of maxTokensResponse('Cut again')) yield chunk
        return
      }
      for (const chunk of textResponse('Finished after reset')) yield chunk
    })

    const ctx = await createHarness(adapter, { maxOutputTokensRecoveryAttempts: 1 })
    ctx.tools.register(defineContentToolFixture({
      name: 'ping',
      description: 'Ping tool',
      parameters: {},
      async execute() {
        return [{ type: 'text', text: 'pong' }]
      },
    }))

    const agent = await createTestAgent(ctx, brandString<SessionId>('max-tokens-reset'), {
      provider: 'mock',
      model: 'mock',
    })
    send(agent, 'run ping')
    await agent.whenIdle()

    const nudges = agent.session.snapshotEvents()
      .filter(e => e.type === 'user/message' && e.data.source.kind === 'truncation-recovery')
      .map((e) => {
        if (e.type !== 'user/message') return undefined
        const text = e.data.content.find(b => b.type === 'text')?.text ?? ''
        return { source: e.data.source, text }
      })
    expect(nudges).toHaveLength(2)
    expect(nudges[0]?.source).toEqual({ kind: 'truncation-recovery', attempt: 1 })
    expect(nudges[0]?.text).toContain('tool call')
    expect(nudges[1]?.source).toEqual({ kind: 'truncation-recovery', attempt: 1 })
    const turnEnd = agent.session.snapshotEvents().findLast(e => e.type === 'turn/end')
    expect(turnEnd?.type === 'turn/end' && turnEnd.data.reason).toEqual({ kind: 'completed' })
  })

  it('allows an agent/max-tokens waterfall listener to override recovery behavior', async () => {
    const adapter = new MockAdapter([
      maxTokensResponse('Cut text'),
      textResponse('Resumed via custom nudge'),
    ])
    const ctx = await createHarness(adapter, { maxOutputTokensRecoveryAttempts: 0 })
    const observed: Array<{ attempt: number; maxAttempts: number; toolCallCut: boolean }> = []
    ctx.on('agent/max-tokens', async (payload) => {
      observed.push({
        attempt: payload.attempt,
        maxAttempts: payload.maxAttempts,
        toolCallCut: payload.toolCallCut,
      })
      return {
        kind: 'continue' as const,
        nudge: createUserMessage({
          content: [{ type: 'text', text: 'CUSTOM_CONTINUE' }],
          source: { kind: 'truncation-recovery', attempt: payload.attempt },
        }),
      }
    })

    const agent = await createTestAgent(ctx, brandString<SessionId>('max-tokens-custom'), {
      provider: 'mock',
      model: 'mock',
    })
    send(agent, 'custom hook test')
    await agent.whenIdle()

    expect(observed).toEqual([{ attempt: 1, maxAttempts: 0, toolCallCut: false }])
    const nudgeText = agent.session.snapshotEvents()
      .filter(e => e.type === 'user/message' && e.data.source.kind === 'truncation-recovery')
      .flatMap(e => e.type === 'user/message' ? e.data.content : [])
      .filter(b => b.type === 'text')
      .map(b => b.text)
    expect(nudgeText).toEqual(['CUSTOM_CONTINUE'])
  })
})
