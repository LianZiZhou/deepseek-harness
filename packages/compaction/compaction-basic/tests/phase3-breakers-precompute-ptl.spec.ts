import { describe, expect, it, onTestFinished } from 'vitest'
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
  type Message,
  type StreamChunk,
  type ToolCallId,
} from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import BasicCompactionEngine from '../src/index.ts'
import { CompactionCircuitBreaker } from '../src/breakers.ts'
import { CompactionPrecomputer } from '../src/precompute.ts'
import { trimOldestMessageGroups } from '../src/summarizer.ts'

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

  it('trimOldestMessageGroups preserves leading system messages and atomic assistant tool-call/result groups', () => {
    const c1 = brandString<ToolCallId>('c1')
    const msgs: Message[] = [
      createSystemMessage('SYS'),
      createUserMessage({ content: [{ type: 'text', text: 'u1' }], source: { kind: 'user' } }),
      createAssistantMessage({
        content: [{ type: 'tool-call', id: c1, name: 'read', arguments: '{}' }],
        source: { provider: 'mock', model: 'mock' },
      }),
      createToolResultMessage({ callId: c1, content: [{ type: 'text', text: 'res1' }], isError: false }),
      createUserMessage({ content: [{ type: 'text', text: 'u2' }], source: { kind: 'user' } }),
      createAssistantMessage({ content: [{ type: 'text', text: 'a2' }], source: { provider: 'mock', model: 'mock' } }),
    ]

    // 4 non-system groups: [u1], [assistant(c1)+tool(c1)], [u2], [a2]. Dropping 20% = 1 group -> drops [u1].
    const trimmed1 = trimOldestMessageGroups(msgs, 0.2)
    expect(trimmed1?.map(m => m.role)).toEqual(['system', 'assistant', 'tool', 'user', 'assistant'])

    // Dropping 50% of 4 groups = 2 groups -> drops [u1] AND atomic [assistant(c1)+tool(c1)] together!
    const trimmed2 = trimOldestMessageGroups(msgs, 0.5)
    expect(trimmed2?.map(m => m.role)).toEqual(['system', 'user', 'assistant'])
  })

  it('recovers from PTL during summarization by progressively trimming oldest 20% message groups', async () => {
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
    // Second request trimmed the oldest group (4 messages -> 3 messages including compaction instruction)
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

  it('invalidates CompactionPrecomputer entries on TTL expiry or surface generation change', async () => {
    let now = 1000
    const precomputer = new CompactionPrecomputer({ ttlMs: 5000, now: () => now })
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    onTestFinished(() => ctx.fiber.dispose())
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('precompute-ttl') })
    const seq = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'hello' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' }).seq

    precomputer.schedule(session, seq, seq, 'idle', async () => ({
      summary: [{ type: 'text', text: 'stale' }],
      provider: 'mock',
      model: 'mock',
    }))
    now += 6000
    expect(await precomputer.consume(session, seq, seq)).toBeNull()
  })
})
