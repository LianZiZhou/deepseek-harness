import { createLiveSession, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime, {
  createAssistantMessage,
  createUserMessage,
  LlmAdapter,
  type GenerateOptions,
  type StreamChunk,
  type ToolCallBlock,
  type ToolCallId,
} from '@deepseek-ai/dsh-llm'
import PermissionPresetService, { AUTO_PRESET } from '@deepseek-ai/dsh-permission-presets'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ApprovalService from '@deepseek-ai/dsh-user-approval'
import * as AutoReview from '@deepseek-ai/dsh-experimental-auto-review'
import { ReviewReadAheadCache } from '../src/read-ahead.ts'

const PRESETS = {
  'read-only': { sandbox: 'read-only', approval: 'ask', name: 'Read only' },
  'workspace-write': { sandbox: 'workspace-write', approval: 'ask', name: 'Workspace write' },
  'danger-full-access': { sandbox: 'danger-full-access', approval: 'never', name: 'Full access' },
} as const

function allowChunks(): StreamChunk[] {
  return [
    { type: 'block-end', index: 0, block: { type: 'text', text: '{"risk":"low","decision":"allow"}' } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

class RecordingAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []

  constructor(
    private readonly handler: (req: GenerateOptions, index: number) => AsyncIterable<StreamChunk>,
  ) {
    super()
  }

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const idx = this.requests.length
    this.requests.push(options)
    yield* this.handler(options, idx)
  }
}

async function setupAutoReview(
  handler: (req: GenerateOptions, index: number) => AsyncIterable<StreamChunk>,
) {
  const ctx = new Context()
  provideWorkingDirectoryFixture(ctx, '/repo')
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  ctx.provide('shell', {
    sandboxMode: 'workspace-write',
    resolve() { throw new Error('not used') },
    run() { throw new Error('not used') },
    start() { throw new Error('not used') },
  })
  await ctx.plugin(ApprovalService, { policy: 'ask' })
  await ctx.plugin(PermissionPresetService, { presets: PRESETS, defaultPreset: 'workspace-write' })
  const adapter = new RecordingAdapter(handler)
  ctx.llm.registerAdapter(['mock'], adapter)
  await ctx.plugin(AutoReview)
  onTestFinished(() => ctx.fiber.dispose())
  return { ctx, adapter }
}

async function createAutoAgent(ctx: Context, id: string, calls: ToolCallBlock[]) {
  const session = await createLiveSession(ctx, { id: brandString<SessionId>(id), meta: { cwd: '/repo' } })
  ctx.permissionPresets.set(session, AUTO_PRESET)
  const agent = {
    id: session.id,
    session,
    options: { provider: 'mock', model: 'mock' },
  } as import('@deepseek-ai/dsh-agent').Agent
  session.append('request/header', {
    reason: 'initial',
    header: {
      config: { provider: 'mock', model: 'mock' },
      tools: [
        { name: 'step_a', description: 'exclusive step A', parameters: { type: 'object', properties: { fail: { type: 'boolean' } }, additionalProperties: false } },
        { name: 'step_b', description: 'exclusive step B', parameters: { type: 'object', properties: { tag: { type: 'string' } }, additionalProperties: false } },
      ],
    },
  })
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'run step_a then step_b' }],
    source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('assistant/message', {
    turn: 1,
    step: 1,
    stream: [],
    message: createAssistantMessage({
      content: calls,
      source: { provider: 'mock', model: 'mock' },
    }),
  }, { surfaceOp: 'append' })
  return { session, agent }
}

describe('Phase 2C (#3): auto-review sibling context and speculative read-ahead', () => {
  it('prefetches call #2 while exclusive call #1 is running and reuses the decision without a duplicate LLM call', async () => {
    const timeline: string[] = []
    const prefetchStarted = Promise.withResolvers<undefined>()
    const releaseStepA = Promise.withResolvers<undefined>()

    const { ctx, adapter } = await setupAutoReview(async function* (_req, idx) {
      timeline.push(`review-start:${idx}`)
      if (idx === 1) {
        prefetchStarted.resolve(undefined)
      }
      for (const chunk of allowChunks()) yield chunk
      timeline.push(`review-end:${idx}`)
    })

    const prefetchObserved: string[] = []
    ctx.on('tools/prefetch', ({ calls: prefetched }) => {
      prefetchObserved.push(...prefetched.map(c => c.name))
    })

    ctx.tools.register(defineContentToolFixture({
      name: 'step_a',
      description: 'exclusive step A',
      parameters: { fail: { type: 'boolean' } },
      async execute() {
        timeline.push('step_a-start')
        // Wait for speculative prefetch of step_b to fire while step_a is still executing!
        await Promise.race([
          prefetchStarted.promise,
          new Promise<never>((_r, reject) => setTimeout(() => {
            const detail = `observed=${JSON.stringify(prefetchObserved)} `
              + `timeline=${JSON.stringify(timeline)} reqs=${adapter.requests.length}`
            reject(new Error(`prefetch did not fire; ${detail}`))
          }, 500)),
        ])
        releaseStepA.resolve(undefined)
        await releaseStepA.promise
        timeline.push('step_a-end')
        return [{ type: 'text', text: 'a-ok' }]
      },
    }))
    ctx.tools.register(defineContentToolFixture({
      name: 'step_b',
      description: 'exclusive step B',
      parameters: { tag: { type: 'string' } },
      async execute() {
        timeline.push('step_b-run')
        return [{ type: 'text', text: 'b-ok' }]
      },
    }))

    const calls: ToolCallBlock[] = [
      { type: 'tool-call', id: brandString<ToolCallId>('c1'), name: 'step_a', arguments: '{"fail":false}' },
      { type: 'tool-call', id: brandString<ToolCallId>('c2'), name: 'step_b', arguments: '{"tag":"two"}' },
    ]
    const { agent } = await createAutoAgent(ctx, 'auto-review-prefetch-hit', calls)

    const result = await ctx.tools.execute({
      calls,
      signal: new AbortController().signal,
      agent,
      log: { turn: 1, step: 1 },
    })

    expect(result.results.map(r => ({ isError: r.result.isError, msg: r.result.error?.message }))).toEqual([
      { isError: false, msg: undefined },
      { isError: false, msg: undefined },
    ])
    // Only 2 reviewer LLM calls total (1 for step_a, 1 prefetched & reused for step_b)
    expect(adapter.requests).toHaveLength(2)
    // Review for step_b started BEFORE step_a finished
    expect(timeline.indexOf('review-start:1')).toBeGreaterThan(timeline.indexOf('step_a-start'))
    expect(timeline.indexOf('review-start:1')).toBeLessThan(timeline.indexOf('step_a-end'))

    // Verify sibling-context entry was included ONLY on call #2
    type ReviewEntry = { kind: string; precedingSiblings?: Array<{ callId: string; errored: boolean }> }
    const parseEntries = (idx: number) => adapter.requests[idx]!.messages
      .slice(1)
      .map(m => JSON.parse((m.content[0] as { text: string }).text) as ReviewEntry)
    const req1Entries = parseEntries(0)
    const req2Entries = parseEntries(1)
    expect(req1Entries.some(e => e.kind === 'sibling-context')).toBe(false)
    const siblingEntry = req2Entries.find(e => e.kind === 'sibling-context')
    expect(siblingEntry?.precedingSiblings).toEqual([
      { callId: 'c1', name: 'step_a', errored: false },
    ])
    expect(req2Entries.at(-1)?.kind).toBe('tool-call')
  })

  it('invalidates speculative read-ahead and re-classifies with errored=true when preceding sibling errors', async () => {
    const prefetchStarted = Promise.withResolvers<undefined>()
    const { ctx, adapter } = await setupAutoReview(async function* (_req, idx) {
      if (idx === 1) prefetchStarted.resolve(undefined)
      for (const chunk of allowChunks()) yield chunk
    })

    ctx.tools.register(defineContentToolFixture({
      name: 'step_a',
      description: 'exclusive step A',
      parameters: { fail: { type: 'boolean' } },
      async execute() {
        await prefetchStarted.promise
        throw new Error('step_a exploded')
      },
    }))
    ctx.tools.register(defineContentToolFixture({
      name: 'step_b',
      description: 'exclusive step B',
      parameters: { tag: { type: 'string' } },
      async execute() {
        return [{ type: 'text', text: 'b-ok' }]
      },
    }))

    const calls: ToolCallBlock[] = [
      { type: 'tool-call', id: brandString<ToolCallId>('c1'), name: 'step_a', arguments: '{"fail":true}' },
      { type: 'tool-call', id: brandString<ToolCallId>('c2'), name: 'step_b', arguments: '{"tag":"after-error"}' },
    ]
    const { agent } = await createAutoAgent(ctx, 'auto-review-prefetch-inval', calls)

    const result = await ctx.tools.execute({
      calls,
      signal: new AbortController().signal,
      agent,
      log: { turn: 1, step: 1 },
    })

    expect(result.results[0]?.result.isError).toBe(true)
    expect(result.results[1]?.result.isError).toBe(false)
    // 3 reviewer requests: call #1, speculative call #2 (invalidated), and fresh call #2 with errored: true
    expect(adapter.requests).toHaveLength(3)
    type FreshEntry = { kind: string; precedingSiblings?: Array<{ callId: string; errored: boolean }> }
    const freshEntries = adapter.requests[2]!.messages
      .slice(1)
      .map(m => JSON.parse((m.content[0] as { text: string }).text) as FreshEntry)
    const siblingEntry = freshEntries.find(e => e.kind === 'sibling-context')
    expect(siblingEntry?.precedingSiblings).toEqual([
      { callId: 'c1', name: 'step_a', errored: true },
    ])
  })

  it('invalidates ReviewReadAheadCache on TTL expiry and originalArguments rewrite', async () => {
    let now = 1000
    const cache = new ReviewReadAheadCache<string, string>(() => now)
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    onTestFinished(() => ctx.fiber.dispose())
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('read-ahead-unit') })
    const parent = new AbortController()
    const lifecycle = new AbortController()
    const callId = brandString<ToolCallId>('u1')

    cache.schedule(
      session,
      { callId, name: 'step_b', arguments: { x: 1 }, erroredSiblingCount: 0 },
      parent.signal,
      lifecycle.signal,
      async () => ({ decision: 'allow', pendingKey: 'k', pendingSchema: 's' }),
    )
    // Expire TTL (> 5000ms)
    now += 5001
    const expired = cache.take(session, {
      callId,
      rootCallId: callId,
      name: 'step_b',
      arguments: { x: 1 },
      signal: parent.signal,
    } as never)
    expect(expired).toBeUndefined()

    // Re-schedule and invalidate via originalArguments (PreToolUse updatedInput)
    cache.schedule(
      session,
      { callId, name: 'step_b', arguments: { x: 1 }, erroredSiblingCount: 0 },
      parent.signal,
      lifecycle.signal,
      async () => ({ decision: 'allow', pendingKey: 'k', pendingSchema: 's' }),
    )
    const rewritten = cache.take(session, {
      callId,
      rootCallId: callId,
      name: 'step_b',
      arguments: { x: 1 },
      originalArguments: { x: 0 },
      signal: parent.signal,
    } as never)
    expect(rewritten).toBeUndefined()
  })
})
