import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime, {
  CONTEXT_WINDOW_EXCEEDED_CODE,
  createAssistantMessage,
  createSystemMessage,
  createToolResultMessage,
  createUserMessage,
  LlmAdapter,
  type GenerateOptions,
  type LlmResolvedModelInfo,
  type StreamChunk,
  type ToolCallId,
} from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import BasicCompactionEngine from '../src/index.ts'
import { CompactionCircuitBreaker, CompactionPause } from '../src/breakers.ts'
import { CompactionPrecomputer } from '../src/precompute.ts'

class ScriptedCompactionAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []

  constructor(
    private readonly contextWindow: number,
    private readonly handler: (req: GenerateOptions, index: number) => AsyncIterable<StreamChunk>,
  ) {
    super()
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({
      provider,
      id: model,
      name: model,
      context: { contextWindow: this.contextWindow },
    })
  }

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const idx = this.requests.length
    this.requests.push(options)
    yield* this.handler(options, idx)
  }
}

async function setupCompaction(
  adapter: ScriptedCompactionAdapter,
  config: ConstructorParameters<typeof BasicCompactionEngine>[1] = {},
) {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(TokenMeter)
  ctx.llm.registerAdapter(['mock'], adapter)
  await ctx.plugin(BasicCompactionEngine, config)
  onTestFinished(() => ctx.fiber.dispose())
  return ctx
}

describe('Phase 3A (#14): circuit breakers, precomputation, and PTL trimming', () => {
  it('trips consecutive-failure breaker after 3 failures while allowing context-overflow escape hatch', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    onTestFinished(() => ctx.fiber.dispose())
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('breaker-failures') })
    const breaker = new CompactionCircuitBreaker({ maxConsecutiveFailures: 3 })

    expect(breaker.canAttempt(session, 'pressure')).toEqual({ allowed: true })
    breaker.recordFailure(session)
    breaker.recordFailure(session)
    expect(breaker.canAttempt(session, 'pressure')).toEqual({ allowed: true })
    breaker.recordFailure(session)

    const tripped = breaker.canAttempt(session, 'pressure')
    expect(tripped.allowed).toBe(false)
    if (!tripped.allowed) expect(tripped.reason).toBe('consecutive_failures')
    expect(breaker.canAttempt(session, 'precompute').allowed).toBe(false)

    // Overflow escape hatch bypasses the failure breaker
    expect(breaker.canAttempt(session, 'context-overflow')).toEqual({ allowed: true })

    // Success resets consecutive failures
    breaker.recordSuccess(session, 1)
    expect(breaker.canAttempt(session, 'pressure')).toEqual({ allowed: true })
  })

  it('joins the breaker with the failure limit of one route and claims one log line per pause', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    onTestFinished(() => ctx.fiber.dispose())
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('pause') })
    const pause = new CompactionPause(new CompactionCircuitBreaker({ maxConsecutiveFailures: 3 }))
    for (let failure = 1; failure <= 3; failure += 1) pause.recordFailure(session, false)

    expect(pause.cause(session, 3)).toBe('after 3 consecutive failures')
    expect([pause.claimReport(session), pause.claimReport(session)]).toEqual([true, false])

    // The breaker counts across routes, so the same pause goes on.
    pause.clearFailures(session)
    expect(pause.cause(session, 3)).toBe('after 3 consecutive failures')
    expect(pause.claimReport(session)).toBe(false)

    pause.recordSuccess(session)
    expect(pause.cause(session, 3)).toBeUndefined()
    pause.recordFailure(session, true)
    expect(pause.cause(session, 3)).toBe('because the summary request does not fit the context window')
    pause.recordFailure(session, false)
    expect(pause.cause(session, 3)).toBe('because the summary request does not fit the context window')
    expect(pause.claimReport(session)).toBe(true)
  })

  it('trips rapid-refill thrash breaker after 3 consecutive back-to-back compactions within < 3 turns', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    onTestFinished(() => ctx.fiber.dispose())
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('breaker-thrash') })
    const breaker = new CompactionCircuitBreaker({ rapidRefillTurnWindow: 3, maxRapidRefills: 3 })

    breaker.recordSuccess(session, 1) // baseline (rapidRefills = 0)
    breaker.recordSuccess(session, 2) // gap 1 < 3 (rapidRefills = 1)
    breaker.recordSuccess(session, 3) // gap 1 < 3 (rapidRefills = 2)
    expect(breaker.canAttempt(session, 'pressure')).toEqual({ allowed: true })
    breaker.recordSuccess(session, 4) // gap 1 < 3 (rapidRefills = 3 -> trips!)

    const tripped = breaker.canAttempt(session, 'pressure')
    expect(tripped.allowed).toBe(false)
    if (!tripped.allowed) expect(tripped.reason).toBe('rapid_refill')
    // Overflow still bypasses
    expect(breaker.canAttempt(session, 'context-overflow')).toEqual({ allowed: true })

    // A later compaction separated by >= 3 turns clears the thrash counter
    breaker.recordSuccess(session, 8)
    expect(breaker.canAttempt(session, 'pressure')).toEqual({ allowed: true })
  })

  it('omits the oldest messages after a rejected summary request without splitting a tool call from its result', async () => {
    const adapter = new ScriptedCompactionAdapter(100_000, async function* (_req, idx) {
      if (idx === 0) {
        yield {
          type: 'finish',
          reason: { kind: 'error', failure: { code: CONTEXT_WINDOW_EXCEEDED_CODE, message: 'prompt too long' } },
        }
        return
      }
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Short summary.' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })
    const ctx = await setupCompaction(adapter, { headroomTokens: 100, auto: false })
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('ptl-tool-pair') })
    const source = { provider: 'mock', model: 'mock' }
    const callId = brandString<ToolCallId>('c1')
    session.append('request/header', { reason: 'initial', header: { config: source } })
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('system/message', { turn: 1, step: 1, message: createSystemMessage('SYS') }, { surfaceOp: 'append' })
    const first = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'A'.repeat(4000) }], source: { kind: 'user' },
    }), { surfaceOp: 'append' }).seq
    session.append('assistant/message', {
      turn: 1, step: 1, stream: [],
      message: createAssistantMessage({
        content: [{ type: 'text', text: 'B'.repeat(4000) }, { type: 'tool-call', id: callId, name: 'read', arguments: '{}' }],
        source,
      }),
    }, { surfaceOp: 'append' })
    session.append('tool/result', {
      turn: 1, step: 1, message: createToolResultMessage({ callId, content: [{ type: 'text', text: 'res1' }], isError: false }),
    }, { surfaceOp: 'append' })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'u2' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('step/end', { turn: 1, step: 1 })
    session.append('step/start', { turn: 1, step: 2 })
    const last = session.append('assistant/message', {
      turn: 1, step: 2, stream: [],
      message: createAssistantMessage({ content: [{ type: 'text', text: 'a2' }], source }),
    }, { surfaceOp: 'append' }).seq

    const agent = { id: session.id, session, options: source } as Agent
    await (ctx.compaction as BasicCompactionEngine).compactRegion(first, last, agent)

    // The tool result alone would fit; it leaves together with its call. The trailing user message is the instruction.
    expect(adapter.requests.map(request => request.messages.map(message => message.role))).toEqual([
      ['system', 'user', 'assistant', 'tool', 'user', 'assistant', 'user'],
      ['system', 'user', 'assistant', 'user'],
    ])
  })

  it('recovers from PTL during summarization by progressively omitting the oldest messages', async () => {
    const adapter = new ScriptedCompactionAdapter(1000, async function* (_req, idx) {
      if (idx === 0) {
        yield {
          type: 'finish',
          reason: {
            kind: 'error',
            failure: { code: CONTEXT_WINDOW_EXCEEDED_CODE, message: 'prompt too long' },
          },
        }
        return
      }
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Short summary.' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })

    const ctx = await setupCompaction(adapter, { headroomTokens: 100, auto: false })
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('ptl-trim') })
    session.append('request/header', { reason: 'initial', header: { config: { provider: 'mock', model: 'mock' } } })
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    const first = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'A'.repeat(400) }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' }).seq
    session.append('assistant/message', {
      turn: 1,
      step: 1,
      stream: [],
      message: createAssistantMessage({ content: [{ type: 'text', text: 'B'.repeat(400) }], source: { provider: 'mock', model: 'mock' } }),
    }, { surfaceOp: 'append' })
    const last = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'C'.repeat(400) }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' }).seq

    const agent = { id: session.id, session, options: { provider: 'mock', model: 'mock' } } as Agent
    const engine = ctx.compaction as BasicCompactionEngine
    const result = await engine.compactRegion(first, last, agent)

    expect(result.shadowedSeqs.length).toBe(3)
    expect(adapter.requests).toHaveLength(2)
    // The second request omits the oldest messages.
    expect(adapter.requests[1]!.messages.length).toBeLessThan(adapter.requests[0]!.messages.length)
  })

  it('precomputes summaries ahead of blocking threshold and consumes them without duplicate LLM calls', async () => {
    const adapter = new ScriptedCompactionAdapter(1000, async function* () {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Precomputed summary.' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })

    const ctx = await setupCompaction(adapter, {
      headroomTokens: 100,
      thresholdRatio: 0.85,
      enablePrecompute: true,
      precomputeThresholdRatio: 0.4,
      auto: false,
    })
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('precompute-hit') })
    session.append('request/header', { reason: 'initial', header: { config: { provider: 'mock', model: 'mock' } } })
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'X'.repeat(1200) }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('assistant/message', {
      turn: 1,
      step: 1,
      stream: [],
      message: createAssistantMessage({ content: [{ type: 'text', text: 'Y'.repeat(1200) }], source: { provider: 'mock', model: 'mock' } }),
    }, { surfaceOp: 'append' })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'keep recent tail' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })

    const agent = { id: session.id, session, options: { provider: 'mock', model: 'mock' } } as Agent
    const engine = ctx.compaction as BasicCompactionEngine

    const scheduled = await engine.maybeSchedulePrecompute(agent, 'api_response')
    expect(scheduled).toBe(true)
    const snapshot = engine.precomputer.peek(session)
    expect(snapshot?.trigger).toBe('api_response')

    // Now run blocking compactRegion on the exact precomputed span: must reuse the precomputed summary!
    const result = await engine.compactRegion(snapshot!.startSeq, snapshot!.endSeq, agent)
    expect(result.shadowedRange).toEqual({ start: snapshot!.startSeq, end: snapshot!.endSeq })
    // Only 1 LLM call total (from precompute; compactRegion consumed it cleanly!)
    expect(adapter.requests).toHaveLength(1)
  })

  it('keeps the summary of a prefix while the session grows and drops it when the surface is rewritten', async () => {
    const precomputer = new CompactionPrecomputer()
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    onTestFinished(() => ctx.fiber.dispose())
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('precompute-prefix') })
    const say = () => session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'hello' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' }).seq
    const first = say()
    const summarize = async () => ({ summary: [{ type: 'text' as const, text: 'prefix' }], provider: 'mock', model: 'mock' })

    expect(precomputer.schedule(session, first, first, 'plan', 'idle', summarize)).toBe(true)
    const second = say()
    expect(precomputer.schedule(session, first, second, 'plan', 'idle', summarize)).toBe(false)
    expect(precomputer.prepared(session, 'plan')).toEqual({ startSeq: first, endSeq: first })
    expect(precomputer.prepared(session, 'other plan')).toBeUndefined()

    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'rewritten' }], source: { kind: 'user' },
    }), { surfaceOp: { op: 'replace', startSeq: first, endSeq: first }, sourceEventSeqs: [first] })
    expect(precomputer.prepared(session, 'plan')).toBeUndefined()
    expect(await precomputer.consume(session, first, first, 'plan')).toBeNull()
  })

  it('does not repeat a background summary that failed until the surface changes', async () => {
    const precomputer = new CompactionPrecomputer()
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    onTestFinished(() => ctx.fiber.dispose())
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('precompute-failed') })
    const seq = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'hello' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' }).seq
    let requests = 0
    const down = async (): Promise<never> => { requests += 1; throw new Error('down') }

    precomputer.schedule(session, seq, seq, 'plan', 'idle', down)
    await vi.waitFor(() => { expect(precomputer.prepared(session, 'plan')).toBeUndefined() })
    expect(precomputer.schedule(session, seq, seq, 'plan', 'idle', down)).toBe(false)
    expect(requests).toBe(1)
  })
})
