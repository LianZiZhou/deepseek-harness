import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime, {
  createAssistantMessage,
  LlmAdapter,
  type GenerateOptions,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import TurnSummaryService from '../src/index.ts'

class ControlledTurnSummaryAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  readonly gates: Array<ReturnType<typeof Promise.withResolvers<string>>> = []

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const gate = Promise.withResolvers<string>()
    this.gates.push(gate)
    const text = await new Promise<string>((resolve, reject) => {
      options.signal?.addEventListener('abort', () =>{  reject(new Error('aborted')) }, { once: true })
      void gate.promise.then(resolve, reject)
    })
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

describe('Phase 3C (#17): turn-summary plugin', () => {
  it('classifies completed, needs-action, error, and aborted turns via heuristic fast-path', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(TurnSummaryService, { useLlmFallback: false })
    onTestFinished(() => ctx.fiber.dispose())

    const session = await createLiveSession(ctx, { id: brandString<SessionId>('ts-heuristic') })

    // Turn 1: completed with a question -> needs-action
    session.append('turn/start', { turn: 1 })
    session.append('assistant/message', {
      turn: 1,
      step: 1,
      stream: [],
      message: createAssistantMessage({
        content: [{ type: 'text', text: 'Would you like me to deploy this change?' }],
        source: { provider: 'mock', model: 'mock' },
      }),
    }, { surfaceOp: 'append' })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await ctx.turnSummary.drain()

    const s1 = await ctx.turnSummary.current(session)
    expect(s1).toMatchObject({
      turn: 1,
      statusCategory: 'needs-action',
      needsAction: true,
      source: 'heuristic',
    })

    // Turn 2: error
    session.append('turn/start', { turn: 2 })
    session.append('turn/end', {
      turn: 2,
      reason: { kind: 'error', error: { code: 'RATE_LIMIT', message: 'rate limited' } },
    })
    await ctx.turnSummary.drain()
    const s2 = await ctx.turnSummary.current(session)
    expect(s2).toMatchObject({
      turn: 2,
      statusCategory: 'error',
      needsAction: true,
      statusDetail: 'rate limited',
    })
  })

  it('uses supersede sequence guard to abort stale LLM summary when a new turn starts', async () => {
    const adapter = new ControlledTurnSummaryAdapter()
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(TurnSummaryService, { useLlmFallback: true, provider: 'mock', model: 'fast' })
    ctx.llm.registerAdapter(['mock'], adapter)
    onTestFinished(() => ctx.fiber.dispose())

    const session = await createLiveSession(ctx, { id: brandString<SessionId>('ts-supersede') })

    // End turn 1 -> kicks off async LLM summary #1
    session.append('turn/start', { turn: 1 })
    session.append('assistant/message', {
      turn: 1,
      step: 1,
      stream: [],
      message: createAssistantMessage({ content: [{ type: 'text', text: 'Done step 1.' }], source: { provider: 'mock', model: 'mock' } }),
    }, { surfaceOp: 'append' })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await new Promise(resolve => setTimeout(resolve, 5))

    // Before #1 resolves, turn 2 starts and completes -> #1 must be aborted and never overwrite turn 2!
    session.append('turn/start', { turn: 2 })
    session.append('assistant/message', {
      turn: 2,
      step: 1,
      stream: [],
      message: createAssistantMessage({ content: [{ type: 'text', text: 'Done step 2.' }], source: { provider: 'mock', model: 'mock' } }),
    }, { surfaceOp: 'append' })
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    await new Promise(resolve => setTimeout(resolve, 5))

    expect(adapter.requests).toHaveLength(2)
    expect(adapter.requests[0]?.signal?.aborted).toBe(true)

    adapter.gates[0]?.resolve(JSON.stringify({
      statusCategory: 'completed',
      statusDetail: 'STALE TURN 1',
      needsAction: false,
      recentAction: 'stale',
    }))
    adapter.gates[1]?.resolve(JSON.stringify({
      statusCategory: 'completed',
      statusDetail: 'Finished turn 2 cleanly',
      needsAction: false,
      recentAction: 'Updated modules',
    }))
    await ctx.turnSummary.drain()

    const latest = await ctx.turnSummary.current(session)
    expect(latest).toMatchObject({
      turn: 2,
      statusCategory: 'completed',
      statusDetail: 'Finished turn 2 cleanly',
      source: 'llm',
    })
  })

  it('rejects malformed or out-of-vocabulary LLM JSON in parseLlmTurnSummary', () => {
    expect(TurnSummaryService.parseLlmSummary('not json', 1)).toBeNull()
    expect(TurnSummaryService.parseLlmSummary('{"statusCategory":"invalid","statusDetail":"x","needsAction":false,"recentAction":"y"}', 1)).toBeNull()
    const ok = TurnSummaryService.parseLlmSummary('```json\n{"statusCategory":"completed","statusDetail":"All tests green","needsAction":false,"recentAction":"Ran vitest"}\n```', 3)
    expect(ok).toMatchObject({ turn: 3, statusCategory: 'completed', statusDetail: 'All tests green', source: 'llm' })
  })
})
