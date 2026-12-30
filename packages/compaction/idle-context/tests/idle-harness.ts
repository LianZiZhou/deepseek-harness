/** Real Agents on a scripted provider, with a clock the test moves. */

import { onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { CompactionResult } from '@deepseek-ai/dsh-compaction'
import { createUserMessage, LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelPromptCache, LlmResolvedModelInfo, ReasoningEffortId, StreamChunk, TokenUsage } from '@deepseek-ai/dsh-llm'
import type { SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import IdleContextService from '@deepseek-ai/dsh-idle-context'
import type { IdleContextSettings, IdleStatus } from '@deepseek-ai/dsh-idle-context'

export const MINUTE = 60_000
export const NOW = 1_800_000_000_000
/** A conversation whose prompt the cache holds completely. */
export const CACHED: TokenUsage = { inputTokens: 1_000, cacheReadTokens: 199_000, outputTokens: 500 }

/** Answers every conversation request, and refreshes as the test says. */
export class CacheAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  /** Usage of the next refreshes, or the failure text. */
  refresh: TokenUsage | string = CACHED
  usage: TokenUsage = CACHED
  /** Holds refreshes back until it resolves. */
  gate: Promise<void> | undefined
  promptCache: LlmModelPromptCache | undefined = { kind: 'timed', duration: '1h', writeCost: 2 }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({
      provider, id: model, name: model, context: { contextWindow: 1_000_000 },
      reasoning: {
        efforts: [{ id: 'off' as ReasoningEffortId, name: 'Off' }, { id: 'high' as ReasoningEffortId, name: 'High' }],
        defaultEffort: 'high' as ReasoningEffortId,
      },
      ...this.promptCache === undefined ? {} : { promptCache: this.promptCache },
    } as LlmResolvedModelInfo)
  }

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const refreshing = (options.purpose as string | undefined) === 'cache-refresh'
    if (refreshing && this.gate !== undefined) await this.gate
    if (options.signal?.aborted === true) throw new Error('cancelled')
    if (refreshing && typeof this.refresh === 'string') throw new Error(this.refresh)
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'ok' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } }
    yield { type: 'usage', usage: refreshing ? this.refresh as TokenUsage : this.usage }
    yield { type: 'finish', reason: { kind: refreshing ? 'max-tokens' : 'stop' } }
  }

  /** The refreshes sent so far. */
  get refreshes(): GenerateOptions[] {
    return this.requests.filter(({ purpose }) => (purpose as string | undefined) === 'cache-refresh')
  }
}

/** Let promise callbacks run; the clock stands still. */
export async function settle(): Promise<void> {
  for (let round = 0; round < 30; round += 1) await new Promise<void>((resolve) => { setImmediate(resolve) })
}

/**
 * Mount the service beside the real Agent loop.
 * @param settings - the settings of the test.
 * @returns the composition; the test's end disposes it.
 */
export async function idleHarness(settings: Partial<IdleContextSettings> = {}) {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: NOW })
  const ctx = new Context()
  onTestFinished(async () => {
    vi.useRealTimers()
    await ctx.fiber.dispose()
  })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(TypertRegistry)
  const adapter = new CacheAdapter()
  ctx.llm.registerAdapter(['claude'], adapter)
  const loop = await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(IdleContextService, settings)
  const compacted: SessionId[] = []
  /** What the compaction backend does; without one nothing answers. */
  const backend: { reply?: () => Promise<CompactionResult | null> } = {}
  ctx.on('idle-context/compact', ({ agent }, next) => {
    compacted.push(agent.id)
    return backend.reply?.() ?? next()
  })
  const service = ctx.get('idleContext') as IdleContextService
  return {
    ctx, adapter, service, compacted, backend,
    /** Create an Agent. */
    agent: (id = 'one', model = 'opus', meta: Partial<Pick<SessionHeader, 'cwd' | 'origin'>> = {}) =>
      loop.create(id as SessionId, { provider: 'claude', model }, meta),
    /** Send one message and wait for the answer. */
    async talk(agent: Agent, text = 'hello') {
      agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
      await agent.whenIdle()
      await settle()
    },
    /** Let time pass. */
    async pass(minutes: number) {
      await vi.advanceTimersByTimeAsync(minutes * MINUTE)
      await settle()
    },
    /** Let time pass while the process does not run, then let its timers run. */
    async sleep(minutes: number) {
      vi.setSystemTime(Date.now() + minutes * MINUTE)
      await vi.advanceTimersByTimeAsync(MINUTE)
      await settle()
    },
    /** Read the current status of one Session. */
    async status(id = 'one'): Promise<IdleStatus | undefined> {
      const abort = new AbortController()
      for await (const frame of service.follow(id as SessionId, abort.signal)) {
        abort.abort()
        return frame.kind === 'none' ? undefined : frame.status
      }
      return undefined
    },
  }
}
