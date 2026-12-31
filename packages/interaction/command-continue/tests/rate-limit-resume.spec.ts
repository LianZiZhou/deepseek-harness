/** 通过真实 AgentLoop 验证限流续跑的授权、执行与撤销。 */

import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createVolatile, updateVolatile } from '@deepseek-ai/cosmokit'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import * as commandContinue from '@deepseek-ai/dsh-command-continue'
import type { RateLimitRule } from '@deepseek-ai/dsh-command-continue'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import { createUserMessage, LlmAdapter, LlmError, type GenerateOptions, type LlmFailure, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'

const now = 1_800_000_000_000
const route = { provider: 'mock', model: 'Chat:free' }
const limited = { message: 'private failure text', code: 'RATE_LIMIT', providerRetryAfterMs: 8_000 }

class Adapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  readonly failures: LlmFailure[] = []

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const failure = this.failures.shift()
    if (failure !== undefined) {
      yield { type: 'finish', reason: { kind: 'error', failure } }
      return
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'ok' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

function input() {
  return createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } })
}

async function bench(autoResume: RateLimitRule[] = []) {
  vi.useFakeTimers({ now, toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const ctx = new Context()
  onTestFinished(async () => {
    vi.useRealTimers()
    await ctx.fiber.dispose()
  })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.use(CommandRuntime)
  const adapter = new Adapter()
  ctx.llm.registerAdapter(['mock', 'other'], adapter)
  const loop = await mountAgentLoopTestHarness(ctx)
  const fiber = await ctx.use(commandContinue, { autoResume })
  const agent = await loop.create(SessionId('target'), route)
  const remote = ctx.rateLimitResume
  const events: SessionEvent[] = []
  ctx.on('session/event', (session, event) => {
    if (session === agent.session) events.push(event)
  })
  return {
    ctx, agent, remote, fiber, adapter, events,
    fail: async (failure: LlmFailure = limited, target: Agent = agent) => {
      adapter.failures.push(failure)
      target.followup(input())
      await target.whenIdle()
    },
    current: async (target: Agent = agent) => {
      for await (const frame of remote.follow(target.id, new AbortController().signal)) return frame
      throw new Error('subscription ended before the initial state')
    },
    advance: async (ms = limited.providerRetryAfterMs) => {
      await vi.advanceTimersByTimeAsync(ms)
      await agent.whenIdle()
    },
    activity: () => ctx.waterfall('workspace/session-activity', { sessionId: agent.id }, () => Promise.resolve([])),
  }
}

describe('rate-limit resume', () => {
  it('shares one opt-in across tabs and resumes the original turn without a new message', async () => {
    const { agent, remote, adapter, fail, advance, events, activity, current } = await bench()
    const a = new AbortController()
    const b = new AbortController()
    const first = remote.follow(agent.id, a.signal)[Symbol.asyncIterator]()
    const second = remote.follow(agent.id, b.signal)[Symbol.asyncIterator]()
    expect(await first.next()).toEqual({ done: false, value: null })
    await fail()
    const seq = events.find(event => event.type === 'turn/end')?.seq
    expect(seq).toBeDefined()
    const offer = (await current())!
    expect(offer).toMatchObject({ ...route, seq, resetAt: now + 8_000, enabled: false })
    expect((await first.next()).value).toEqual(offer)
    expect((await second.next()).value).toEqual(offer)
    expect(await activity()).toEqual([])
    expect(remote.setEnabled(agent.id, 'other' as commandContinue.RateLimitOfferId, true)).toBe(false)
    expect(remote.setEnabled(agent.id, offer.id, true)).toBe(true)
    expect((await first.next()).value).toEqual({ ...offer, enabled: true })
    expect((await second.next()).value).toEqual({ ...offer, enabled: true })
    expect(await activity()).toMatchObject([{ kind: 'rate-limit-resume' }])
    a.abort()
    expect((await first.next()).done).toBe(true)
    await advance(7_999)
    expect(adapter.requests).toHaveLength(1)
    await advance(1)
    expect(await second.next()).toEqual({ done: false, value: null })
    b.abort()
    expect(remote.setEnabled(agent.id, offer.id, true)).toBe(false)
    expect(adapter.requests).toHaveLength(2)
    expect(events.filter(event => event.type === 'turn/end').map(event => event.data.reason.kind)).toEqual(['error', 'completed'])
    expect(events.filter(event => event.type === 'user/message')).toHaveLength(1)
    expect(await activity()).toEqual([])
  })

  it('expires unanswered offers and honors cancellation without changing the next default', async () => {
    const { agent, remote, adapter, fail, current, advance, activity } = await bench([{ provider: 'mock' }])
    await fail({ ...limited, code: 'QUOTA' })
    const offer = await current()
    expect(offer?.enabled).toBe(true)
    expect(remote.setEnabled(agent.id, offer!.id, false)).toBe(true)
    expect(await activity()).toEqual([])
    await advance()
    expect(await current()).toBeNull()
    expect(adapter.requests).toHaveLength(1)
    await fail()
    expect((await current())?.enabled).toBe(true)
    expect(remote.setEnabled(agent.id, offer!.id, false)).toBe(false)
    await advance()
    expect(adapter.requests).toHaveLength(3)
  })

  it('requires fresh authorization after an immediate repeat but remembers the next user request', async () => {
    const { adapter, fail, current, advance } = await bench([route])
    await fail()
    adapter.failures.push(limited)
    await advance()
    expect((await current())?.enabled).toBe(false)
    await advance()
    expect(await current()).toBeNull()
    expect(adapter.requests).toHaveLength(2)
    await fail()
    expect((await current())?.enabled).toBe(true)
  })

  it('uses volatile rules only for future failures and never treats :free as the paid model', async () => {
    const { fiber, agent, adapter, current, fail, advance } = await bench()
    await fail()
    const config = fiber.effectiveConfig as commandContinue.Config
    updateVolatile(config.autoResume, createVolatile([route]))
    expect((await current())?.enabled).toBe(false)
    await advance()
    expect(adapter.requests).toHaveLength(1)
    await fail()
    expect((await current())?.enabled).toBe(true)
    agent.model.select({ ...route, model: 'Chat' })
    expect(await current()).toBeNull()
    await advance()
    expect(adapter.requests).toHaveLength(2)
    await fail({ code: 'RATE_LIMIT', message: 'busy', status: 429 })
    expect(await current()).toBeNull()
    await fail()
    expect((await current())?.enabled).toBe(false)
    agent.model.select({ ...route, model: 'chat:free' })
    await fail()
    expect((await current())?.enabled).toBe(false)
    expect(adapter.requests.map(request => request.model)).toEqual([
      'Chat:free', 'Chat:free', 'Chat', 'Chat', 'chat:free',
    ])
  })

  it('keeps the authorized wait when a rule is removed and rejects a different provider', async () => {
    const { fiber, adapter, agent, current, fail, advance } = await bench([{ provider: 'mock' }])
    await fail()
    updateVolatile((fiber.effectiveConfig as commandContinue.Config).autoResume, createVolatile([]))
    expect((await current())?.enabled).toBe(true)
    await advance()
    expect(adapter.requests).toHaveLength(2)
    await fail()
    expect((await current())?.enabled).toBe(false)
    agent.model.select({ ...route, provider: 'other' })
    expect(await current()).toBeNull()
  })

  it.each(['subagent', 'side'] as const)('does not schedule a %s session', async (origin) => {
    const { ctx, agent, adapter, current, fail, advance } = await bench([route])
    const child = await ctx.agents.create({ agentOptions: route, meta: { origin, parentSession: agent.id } })
    await fail(limited, child.agent)
    expect(await current(child.agent)).toBeNull()
    await advance()
    expect(adapter.requests).toHaveLength(1)
  })

  it.each([
    { code: 'SERVER', message: '429 in text', status: 429, providerRetryAfterMs: 8_000 },
    { code: 'QUOTA', message: 'try in 8 seconds' },
    { ...limited, providerRetryAfterMs: 8_650_000_000_000_000 },
  ])('ignores unconfirmed reset information: $code / $providerRetryAfterMs', async (failure) => {
    const { current, adapter, fail, advance } = await bench([route])
    await fail(failure)
    expect(await current()).toBeNull()
    await advance()
    expect(adapter.requests).toHaveLength(1)
  })

  it('distinguishes failures in pre-step and retry hooks from the terminal adapter response', async () => {
    const { ctx, adapter, agent, fail, current, advance } = await bench([route])
    const stop = ctx.on('agent/pre-step', () => { throw new LlmError('auxiliary', 'RATE_LIMIT', limited) })
    agent.followup(input())
    await agent.whenIdle()
    stop()
    expect(await current()).toBeNull()
    ctx.on('agent/request-finish', ({ reason }, next) => {
      if (reason.kind !== 'error') return next()
      return Promise.resolve({ kind: 'retry', beforeResend: async () => { throw new LlmError('retry hook', 'RATE_LIMIT', limited) } })
    })
    await fail()
    expect(await current()).toBeNull()
    await advance()
    expect(adapter.requests).toHaveLength(1)
  })

  it('anchors the reset to the request finish and drops a stale failure', async () => {
    const { ctx, current, adapter, fail, advance } = await bench([route])
    ctx.on('agent/request-finish', (request, next) => {
      vi.setSystemTime(request.endTime + 2_000)
      return next()
    })
    await fail({ ...limited, providerRetryAfterMs: 1_999 })
    expect(await current()).toBeNull()
    await fail()
    expect((await current())?.resetAt).toBe(now + 10_000)
    await advance(6_000)
    expect(adapter.requests).toHaveLength(3)
  })

  it('rechecks wall time after sleep without a timer overflow or duplicate execution', async () => {
    const { current, adapter, advance, fail } = await bench([route])
    await fail({ ...limited, providerRetryAfterMs: 3_000_000_000 })
    expect((await current())?.resetAt).toBe(now + 3_000_000_000)
    await advance(60_000)
    expect(adapter.requests).toHaveLength(1)
    vi.setSystemTime(now + 3_000_000_001)
    await advance(60_000)
    expect(adapter.requests).toHaveLength(2)
    await advance(60_000)
    expect(adapter.requests).toHaveLength(2)
  })

  it.each(['stop', 'archive', 'release', 'queued', 'manual', 'new-turn'] as const)('invalidates the authorized failure on %s', async (action) => {
    const { ctx, agent, remote, adapter, fail, current, advance, activity } = await bench([route])
    await fail()
    const offer = await current()
    expect(offer?.enabled).toBe(true)
    const sessionId = agent.id
    await {
      stop: () => ctx.parallel('workspace/session-stop', { sessionIds: [sessionId] }),
      archive: () => ctx.parallel('workspace/session-archived', { sessionId }),
      release: () => ctx.parallel('workspace/session-release', { sessionId }),
      queued: () => { agent.inbox.append('next-turn', input()) },
      manual: () => ctx.commands.execute(agent, '/continue', [], new AbortController().signal),
      'new-turn': () => { agent.followup(input()) },
    }[action]()
    await agent.whenIdle()
    expect(await current()).toBeNull()
    expect(remote.setEnabled(sessionId, offer!.id, true)).toBe(false)
    expect(await activity()).toEqual([])
    await advance()
    expect(adapter.requests).toHaveLength(action === 'manual' || action === 'new-turn' ? 2 : 1)
  })

  it('rejects stale clicks after a new Agent reuses the session and failure sequence', async () => {
    const { ctx, remote, current, fail } = await bench()
    const sessionId = SessionId('rewritten')
    const first = await ctx.agents.create({ sessionId, agentOptions: route })
    await fail(limited, first.agent)
    const stale = (await current(first.agent))!
    await first.dispose()
    const next = await ctx.agents.create({ sessionId, agentOptions: { ...route, model: 'Chat' } })
    await fail(limited, next.agent)
    const offer = (await current(next.agent))!
    expect(offer.seq).toBe(stale.seq)
    expect(offer.id).not.toBe(stale.id)
    expect(remote.setEnabled(sessionId, stale.id, true)).toBe(false)
    expect((await current(next.agent))?.enabled).toBe(false)
  })

  it('honors cancellation after a clock jump until work actually starts', async () => {
    const { remote, agent, fail, current, advance, adapter } = await bench([route])
    await fail()
    const offer = (await current())!
    vi.setSystemTime(offer.resetAt + 1)
    expect(remote.setEnabled(agent.id, offer.id, false)).toBe(true)
    await advance()
    expect(adapter.requests).toHaveLength(1)
  })

  it.each([true, false])('waits for maintenance and checks cancellation again (cancel: %s)', async (cancel) => {
    const { remote, agent, fail, current, adapter } = await bench([route])
    await fail()
    const offer = (await current())!
    const release = Promise.withResolvers<boolean>()
    const job = agent.runMaintenance(() => release.promise)
    try {
      await vi.advanceTimersByTimeAsync(limited.providerRetryAfterMs)
      expect(adapter.requests).toHaveLength(1)
      if (cancel) expect(remote.setEnabled(agent.id, offer.id, false)).toBe(true)
    } finally {
      release.resolve(true)
      await job
    }
    await agent.whenIdle()
    expect(adapter.requests).toHaveLength(cancel ? 1 : 2)
    expect(await current()).toBeNull()
  })

  it('does not transfer a waiting authorization to a replacement Agent or another Session', async () => {
    const { ctx, adapter, current, fail, advance } = await bench([route])
    const sessionId = SessionId('replacement')
    const previous = await ctx.agents.create({ sessionId, agentOptions: route })
    await fail(limited, previous.agent)
    expect((await current(previous.agent))?.enabled).toBe(true)
    expect(await current()).toBeNull()
    await previous.dispose()
    const replacement = await ctx.agents.create({ sessionId, agentOptions: route })
    expect(await current(replacement.agent)).toBeNull()
    await advance()
    expect(adapter.requests).toHaveLength(1)
  })

  it('closes followers and drops pending work when the plugin is disposed', async () => {
    const { ctx, fiber, remote, agent, adapter, fail, advance, activity } = await bench([route])
    await fail()
    const stream = remote.follow(agent.id, new AbortController().signal)[Symbol.asyncIterator]()
    expect((await stream.next()).value).toMatchObject({ enabled: true })
    const done = stream.next()
    await fiber.dispose()
    expect((await done).done).toBe(true)
    expect(await activity()).toEqual([])
    await ctx.use(commandContinue, { autoResume: [route] })
    const controller = new AbortController()
    const replacement = ctx.rateLimitResume.follow(agent.id, controller.signal)[Symbol.asyncIterator]()
    expect(await replacement.next()).toEqual({ done: false, value: null })
    const pending = replacement.next()
    controller.abort()
    expect((await pending).done).toBe(true)
    await advance()
    expect(adapter.requests).toHaveLength(1)
  })
})
