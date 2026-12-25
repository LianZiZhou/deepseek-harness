import { describe, expect, it } from 'vitest'
import { agentEvents } from '@deepseek-ai/dsh-agent'
import type { CompactionResult } from '@deepseek-ai/dsh-compaction'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { idleHarness, MINUTE, NOW, settle } from './idle-harness.ts'

const ONE = 'one' as SessionId
const RESULT = {} as CompactionResult

describe('as shipped', () => {
  it('sends nothing, compacts nothing, and shows nothing', async () => {
    const run = await idleHarness()
    await run.talk(await run.agent())
    expect(await run.status()).toBeUndefined()
    expect(run.service.pending(ONE)).toBe(false)
    await run.pass(24 * 60)
    expect(run.adapter.requests).toHaveLength(1)
    expect(run.compacted).toEqual([])
  })
})

describe('cache refresh', () => {
  it('repeats the last request with a one-token reply and leaves the Session unchanged', async () => {
    const run = await idleHarness({ rule: { refresh: true } })
    const agent = await run.agent()
    await run.talk(agent, 'first')
    await run.talk(agent, 'second')
    const last = run.adapter.requests[1]
    const seq = agent.session.seq
    expect(await run.status()).toMatchObject({
      contextTokens: 200_500,
      cache: { lifetimeMs: 60 * MINUTE, expiresAt: NOW + 60 * MINUTE },
      refresh: { running: false, sent: 0, left: 4, nextAt: NOW + 58 * MINUTE },
    })
    expect(run.service.pending(ONE)).toBe(true)

    await run.pass(57)
    expect(run.adapter.refreshes).toEqual([])
    await run.pass(1)

    const [refresh] = run.adapter.refreshes
    expect(refresh).toMatchObject({ provider: 'claude', model: 'opus', maxTokens: 1, sessionId: 'one' })
    expect(refresh?.messages).toEqual(last?.messages)
    expect(refresh?.tools).toEqual(last?.tools)
    expect(agent.session.seq).toBe(seq)
    expect(await run.status()).toMatchObject({
      cache: { expiresAt: NOW + 118 * MINUTE },
      refresh: { sent: 1, cachedTokens: 199_000, left: 3, nextAt: NOW + 116 * MINUTE },
    })
  })

  it('ends after the allowed number, and starts over with the next answer', async () => {
    const run = await idleHarness({ rule: { refresh: true, refreshLimit: 2 } })
    const agent = await run.agent()
    await run.talk(agent)
    await run.pass(5 * 60)
    expect(run.adapter.refreshes).toHaveLength(2)
    expect((await run.status())?.refresh).toMatchObject({ sent: 2, left: 0, stop: 'finished' })
    expect(run.service.pending(ONE)).toBe(false)
    await run.talk(agent)
    expect((await run.status())?.refresh).toMatchObject({ sent: 0, left: 2 })
  })

  it('uses the rule of the model, else of its provider', async () => {
    const run = await idleHarness({
      providers: { claude: { rule: { refresh: true, refreshLead: '10m' }, models: { haiku: { refresh: false } } } },
    })
    await run.talk(await run.agent('one', 'opus'))
    await run.talk(await run.agent('two', 'haiku'))
    expect((await run.status('one'))?.refresh?.nextAt).toBe(NOW + 50 * MINUTE)
    expect(await run.status('two')).toBeUndefined()
  })

  it.each([['stop', 'cache-lost', 1], ['continue', undefined, 2]] as const)('after a lost cache can %s', async (afterMiss, stop, sent) => {
    const run = await idleHarness({ rule: { refresh: true, afterMiss } })
    await run.talk(await run.agent())
    run.adapter.refresh = { inputTokens: 1_000, cacheReadTokens: 0, cacheWriteTokens: 199_000, outputTokens: 1 }
    await run.pass(120)
    expect(run.adapter.refreshes).toHaveLength(sent)
    expect((await run.status())?.refresh?.stop).toBe(stop)
  })

  it('tries a failed refresh again before the cache expires, then gives up', async () => {
    const run = await idleHarness({ rule: { refresh: true } })
    await run.talk(await run.agent())
    run.adapter.refresh = 'overloaded'
    await run.pass(58)
    expect(run.adapter.refreshes).toHaveLength(1)
    await run.pass(0.5)
    expect(run.adapter.refreshes).toHaveLength(2)
    await run.pass(60)
    expect(run.adapter.refreshes).toHaveLength(3)
    expect((await run.status())?.refresh).toMatchObject({ sent: 0, stop: 'failed' })
  })

  it('stops when the cache expired while the computer slept', async () => {
    const run = await idleHarness({ rule: { refresh: true } })
    await run.talk(await run.agent())
    await run.sleep(90)
    expect(run.adapter.refreshes).toEqual([])
    expect((await run.status())?.refresh?.stop).toBe('expired')
  })

  it('covers only the most recently used Sessions', async () => {
    const run = await idleHarness({ rule: { refresh: true }, maxRefreshedSessions: 1 })
    await run.talk(await run.agent('one'))
    await run.pass(1)
    await run.talk(await run.agent('two'))
    await run.pass(58)
    expect(run.adapter.refreshes.map(({ sessionId }) => sessionId)).toEqual(['two'])
    expect((await run.status('one'))?.refresh?.stop).toBe('other-sessions')
  })

  it('gives way to a new message', async () => {
    const run = await idleHarness({ rule: { refresh: true } })
    const agent = await run.agent()
    await run.talk(agent)
    const gate = Promise.withResolvers<undefined>()
    run.adapter.gate = gate.promise
    await run.pass(58)
    expect((await run.status())?.refresh?.running).toBe(true)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'back' }], source: { kind: 'user' } }))
    await settle()
    expect(run.adapter.refreshes[0]?.signal?.aborted).toBe(true)
    gate.resolve(undefined)
    await agent.whenIdle()
    await settle()
    expect((await run.status())?.refresh).toMatchObject({ sent: 0, running: false })
  })

  it('leaves out a model whose reasoning budget depends on the output cap', async () => {
    const run = await idleHarness({ rule: { refresh: true } })
    run.adapter.promptCache = { kind: 'timed', duration: '1h', reasoningBudget: true }
    await run.talk(await run.agent())
    expect((await run.status())?.refresh?.stop).toBe('not-repeatable')
  })

  it.each([
    ['cache-off', { kind: 'off' }],
    ['unknown-lifetime', undefined],
  ] as const)('reports %s', async (stop, promptCache) => {
    const run = await idleHarness({ rule: { refresh: true } })
    run.adapter.promptCache = promptCache
    await run.talk(await run.agent())
    expect((await run.status())?.refresh?.stop).toBe(stop)
  })

  it('ignores the conversations of subagents', async () => {
    const run = await idleHarness({ rule: { refresh: true } })
    await run.talk(await run.agent('one', 'opus', { origin: 'subagent' }))
    expect(await run.status()).toBeUndefined()
    await run.pass(120)
    expect(run.adapter.refreshes).toEqual([])
  })
})

describe('refreshNow', () => {
  it('works while refreshes are off, and reports what the request found', async () => {
    const run = await idleHarness()
    const agent = await run.agent()
    expect(await run.service.refreshNow(ONE)).toBe('unavailable')
    await run.talk(agent)
    expect(await run.service.refreshNow(ONE)).toBe('refreshed')
    run.adapter.refresh = 'down'
    expect(await run.service.refreshNow(ONE)).toBe('failed')
    run.adapter.refresh = { inputTokens: 200_000, cacheReadTokens: 0, outputTokens: 1 }
    expect(await run.service.refreshNow(ONE)).toBe('cache-lost')
  })
})

describe('idle compaction', () => {
  it('asks the backend once, shortly before the cache expires', async () => {
    const run = await idleHarness({ rule: { compact: true } })
    run.backend.reply = () => Promise.resolve(RESULT)
    await run.talk(await run.agent())
    expect((await run.status())?.compact).toEqual({ running: false, done: false, at: NOW + 58 * MINUTE })
    await run.pass(58)
    expect(run.compacted).toEqual(['one'])
    expect((await run.status())?.compact).toEqual({ running: false, done: true })
    await run.pass(10 * 60)
    expect(run.compacted).toHaveLength(1)
  })

  it('reports a failure and a Session without anything to compact', async () => {
    const run = await idleHarness({ rule: { compact: true, compactAfter: '10m' } })
    await run.talk(await run.agent('one'))
    await run.pass(10)
    expect((await run.status())?.compact?.stop).toBe('nothing-to-compact')
    run.backend.reply = () => Promise.reject(new Error('no summary'))
    await run.talk(await run.agent('two'))
    await run.pass(10)
    expect((await run.status('two'))?.compact?.stop).toBe('failed')
  })

  it('starts the idle time over when the computer slept', async () => {
    const run = await idleHarness({ rule: { compact: true, compactAfter: '30m' } })
    await run.talk(await run.agent())
    await run.sleep(8 * 60)
    expect(run.compacted).toEqual([])
    await run.pass(20)
    expect(run.compacted).toEqual(['one'])
  })

  it('is given up when the user returns before it', async () => {
    const run = await idleHarness({ rule: { compact: true } })
    const agent = await run.agent()
    await run.talk(agent)
    await run.pass(50)
    await run.talk(agent)
    await run.pass(50)
    expect(run.compacted).toEqual([])
  })
})

it('hides the status when the user does not want it', async () => {
  const run = await idleHarness({ rule: { refresh: true }, showStatus: false })
  await run.talk(await run.agent())
  expect(await run.status()).toBeUndefined()
  expect(run.service.pending(ONE)).toBe(true)
})

it('forgets a Session whose Agent stopped', async () => {
  const run = await idleHarness({ rule: { refresh: true } })
  const agent = await run.agent()
  await run.talk(agent)
  agentEvents(run.ctx, agent).emit('agent/disposed', {})
  expect(run.service.pending(ONE)).toBe(false)
  await run.pass(120)
  expect(run.adapter.refreshes).toEqual([])
})
