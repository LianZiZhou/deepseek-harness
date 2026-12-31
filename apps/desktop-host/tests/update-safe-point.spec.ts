/** Step holds and Session parking across two Host runs over the same directories. */
import { cp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { parkedSessionsDomain, type AdoptedWork } from '@deepseek-ai/dsh/host-handoff'
import { expect, it, onTestFinished, vi } from 'vitest'
import { textResponse, toolCallResponse } from '../../../packages/core/agent-loop/tests/mock-adapter.ts'
import {
  boot, conversation, HELD, holdAfterTool, installation, NOTHING, PARKED, parkAndStop, say, SESSION, settledAgent,
  storedRecords, toolStep, turnCount, turnEnds, type Script,
} from './update-host.ts'

it('holds a turn after its tool call has finished and continues the same turn on release', async () => {
  const host = await boot(await installation(), [toolStep(), textResponse('Released.')])
  const agent = await host.create()
  await holdAfterTool(host, agent)
  expect(host.adapter.requests).toHaveLength(1)
  expect(agent.status).toBe('running')
  expect(agent.session.snapshotEvents().filter(event => event.type === 'tool/result')).toHaveLength(1)

  await host.control('release')
  await agent.whenIdle()
  expect(host.adapter.requests).toHaveLength(2)
  expect(host.calls).toHaveLength(1)
  expect(turnCount(agent)).toBe(1)
  expect(turnEnds(agent)).toEqual(['completed'])
})

it('holds a turn that starts while the gate is closed before its first model request', async () => {
  const host = await boot(await installation(), [textResponse('Hello.')])
  const agent = await host.create()
  expect(await host.control('hold')).toEqual(NOTHING)
  agent.followup(say('Hello'))
  await host.waitForActivity(HELD)
  expect(host.adapter.requests).toHaveLength(0)
  await host.control('release')
  await agent.whenIdle()
  expect(turnEnds(agent)).toEqual(['completed'])
})

it('continues held turns by itself unless the shell renews the hold', async () => {
  const host = await boot(await installation(), [toolStep(), textResponse('Released.')], { holdLeaseMs: 1_000 })
  const agent = await host.create()
  await holdAfterTool(host, agent)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  onTestFinished(() => { vi.useRealTimers() })
  await host.control('hold')
  vi.advanceTimersByTime(900)
  await host.control('hold')
  vi.advanceTimersByTime(900)
  expect(await host.control('inspect')).toEqual(HELD)
  vi.advanceTimersByTime(100)
  vi.useRealTimers()
  await agent.whenIdle()
  expect(turnEnds(agent)).toEqual(['completed'])
})

it('ends a held turn at once when the user stops it', async () => {
  const host = await boot(await installation(), [toolStep()])
  const agent = await host.create()
  await holdAfterTool(host, agent)
  agent.cancel({ kind: 'user' })
  await agent.whenIdle()
  expect(turnEnds(agent)).toEqual([{ kind: 'user' }])
  expect(host.adapter.requests).toHaveLength(1)
  expect(await host.control('inspect')).toEqual(NOTHING)
  // A turn that starts afterwards is held as well.
  agent.followup(say('Go on'))
  await host.waitForActivity(HELD)
})

it('lets subagents run to their end while the turns of root Agents are held', async () => {
  const host = await boot(await installation(), [toolStep(), textResponse('Child result.')])
  const child = await host.create(brandString<SessionId>('child-session'), 'subagent')
  child.followup(say('Investigate'))
  const call = await host.waitForCall(0)
  expect(await host.control('hold')).toEqual({ ...NOTHING, agents: 1 })
  call.resolve(undefined)
  await child.whenIdle()
  expect(turnEnds(child)).toEqual(['completed'])
  expect(await host.control('inspect')).toEqual(NOTHING)
})

it('continues a parked turn in the next Host with the history of an uninterrupted run', async () => {
  const script = (): Script => [toolStep(), textResponse('Released.'), textResponse('Announced.')]
  const during = (agent: Agent): void => {
    agent.steer(say('Skip the changelog'))
    agent.followup(say('Announce it'))
  }

  const plain = await boot(await installation(), script())
  const uninterrupted = await plain.create()
  uninterrupted.followup(say('Prepare the release'))
  const plainCall = await plain.waitForCall(0)
  during(uninterrupted)
  plainCall.resolve(undefined)
  await uninterrupted.whenIdle()
  expect(plain.adapter.requests).toHaveLength(3)

  const root = await installation()
  const first = await boot(root, script().slice(0, 1))
  const agent = await first.create()
  agent.followup(say('Prepare the release'))
  const call = await first.waitForCall(0)
  await first.control('hold')
  during(agent)
  call.resolve(undefined)
  await first.waitForActivity(HELD)
  await first.control('lock')
  expect(await first.control('park')).toEqual(HELD)
  expect(turnEnds(agent)).toEqual([PARKED])
  await first.stop()

  const second = await boot(root, script().slice(1))
  await second.control('resume')
  // Repeating the action, as a shell does after a lost reply, starts nothing again.
  await second.control('resume')
  const continued = await settledAgent(second)
  expect(second.calls).toHaveLength(0)
  expect([...first.adapter.requests, ...second.adapter.requests].map(conversation)).toEqual(plain.adapter.requests.map(conversation))
  expect(turnEnds(continued)).toEqual([PARKED, 'completed', 'completed'])
  expect(await second.control('inspect')).toEqual(NOTHING)
  await second.stop()

  const third = await boot(root, [])
  await third.control('resume')
  expect(third.adapter.requests).toHaveLength(0)
  expect(third.ctx.agents.list()).toEqual([])
})

it('continues a turn parked before its first model request, then the queued follow-up', async () => {
  const root = await installation()
  const first = await boot(root, [])
  const agent = await first.create()
  await first.control('hold')
  agent.followup(say('First question'))
  await first.waitForActivity(HELD)
  agent.followup(say('Second question'))
  await parkAndStop(first)

  const second = await boot(root, [textResponse('First answer.'), textResponse('Second answer.')])
  await second.control('resume')
  await settledAgent(second)
  const texts = second.adapter.requests.map(request => request.messages.filter(message => message.role !== 'system')
    .flatMap(message => message.content.map(block => block.type === 'text' ? block.text : block.type)))
  expect(texts).toEqual([['First question'], ['First question', 'First answer.', 'Second question']])
})

it('returns the queue of an idle Session without starting it', async () => {
  const root = await installation()
  const first = await boot(root, ['hang'])
  const agent = await first.create()
  agent.followup(say('Long task'))
  await vi.waitFor(() => { expect(first.adapter.requests).toHaveLength(1) })
  agent.followup(say('Later'))
  agent.cancel({ kind: 'user' }, { keepInbox: true })
  await agent.whenIdle()
  expect(await first.control('hold')).toEqual(HELD)
  await parkAndStop(first)

  const second = await boot(root, [])
  expect(await second.control('resume')).toEqual({ ...NOTHING, agents: 1 })
  const restored = second.ctx.agents.get(SESSION)!
  expect(restored.status).toBe('idle')
  expect(restored.inbox.nextTurn.map(message => message.content)).toEqual([[{ type: 'text', text: 'Later' }]])
  expect(turnCount(restored)).toBe(1)
  expect(await storedRecords(root)).not.toContain(SESSION)
})

it('leaves a Session alone when the user has continued it before resume', async () => {
  const root = await installation()
  const first = await boot(root, [toolStep()])
  await holdAfterTool(first, await first.create())
  await parkAndStop(first)
  expect(await storedRecords(root)).toContain(SESSION)

  const second = await boot(root, [textResponse('Something else.')])
  const resolved = await second.ctx.sessionController.resolveAgent(SESSION)
  if ('error' in resolved) throw resolved.error
  resolved.agent.followup(say('Do something else'))
  await resolved.agent.whenIdle()
  await second.control('resume')
  expect(second.adapter.requests).toHaveLength(1)
  expect(await storedRecords(root)).not.toContain(SESSION)
})

it('drops a record that is older than a day', async () => {
  const root = await installation()
  const first = await boot(root, [toolStep()])
  await holdAfterTool(first, await first.create())
  await parkAndStop(first)

  const second = await boot(root, [])
  const later = Date.now() + 24 * 60 * 60 * 1000 + 1
  const clock = vi.spyOn(Date, 'now').mockReturnValue(later)
  onTestFinished(() => { clock.mockRestore() })
  expect(await second.control('resume')).toEqual(NOTHING)
  expect(second.ctx.agents.list()).toEqual([])
  expect(await storedRecords(root)).not.toContain(SESSION)
})

it('continues the other Sessions when one cannot be opened', async () => {
  const root = await installation()
  const first = await boot(root, [])
  const broken = brandString<SessionId>('unreadable-session')
  const agents = [await first.create(broken), await first.create()]
  await first.control('hold')
  for (const agent of agents) agent.followup(say('Hello'))
  await first.waitForActivity({ ...NOTHING, agents: 2, held: 2 })
  await parkAndStop(first)

  const second = await boot(root, [textResponse('Hello.')])
  const open = second.ctx.sessionPersistence.open.bind(second.ctx.sessionPersistence)
  vi.spyOn(second.ctx.sessionPersistence, 'open').mockImplementation(async (id, options) => {
    if (id === broken) throw new Error('unreadable log')
    return open(id, options)
  })
  await second.control('resume')
  expect(turnEnds(await settledAgent(second))).toHaveLength(2)
  // The failed Session keeps its record for a later attempt.
  expect(await storedRecords(root)).toContain(broken)
  expect(await storedRecords(root)).not.toContain(SESSION)
})

it('forgets a Session that was deleted before resume', async () => {
  const root = await installation()
  const first = await boot(root, [toolStep()])
  await holdAfterTool(first, await first.create())
  await parkAndStop(first)
  await rm(join(root, 'sessions'), { recursive: true })

  const second = await boot(root, [])
  expect(await second.control('resume')).toEqual(NOTHING)
  expect(await storedRecords(root)).not.toContain(SESSION)
})

it('refuses to park while a step runs and changes nothing', async () => {
  const root = await installation()
  const host = await boot(root, [toolStep(), textResponse('Released.')])
  const agent = await host.create()
  await expect(host.control('park')).rejects.toMatchObject({ code: 'DESKTOP_UPDATE_NOT_LOCKED' })
  agent.followup(say('Prepare the release'))
  const call = await host.waitForCall(0)
  await host.control('hold')
  await host.control('lock')
  await expect(host.control('park')).rejects.toMatchObject({ code: 'DESKTOP_UPDATE_WORK_RUNNING' })
  await host.control('unlock')
  call.resolve(undefined)
  await agent.whenIdle()
  expect(turnEnds(agent)).toEqual(['completed'])
  expect(await storedRecords(root)).not.toContain(SESSION)
})

it('refuses to park held turns beside a background task or a working subagent', async () => {
  const host = await boot(await installation(), [toolStep(), toolCallResponse('call-2', 'work', {}), textResponse('Child result.')])
  const agent = await host.create()
  await holdAfterTool(host, agent)
  await host.control('lock')
  host.jobs.push({ id: 'bash-1', status: 'running' })
  await expect(host.control('park')).rejects.toMatchObject({ code: 'DESKTOP_UPDATE_WORK_RUNNING' })
  host.jobs.length = 0
  const child = await host.create(brandString<SessionId>('child-session'), 'subagent')
  child.followup(say('Investigate'))
  const call = await host.waitForCall(1)
  await expect(host.control('park')).rejects.toMatchObject({ code: 'DESKTOP_UPDATE_WORK_RUNNING' })
  expect(turnEnds(agent)).toEqual([])
  call.resolve(undefined)
  await child.whenIdle()
  await host.control('park')
  expect(turnEnds(agent)).toEqual([PARKED])
})

it('holds the turns again when a record cannot be stored', async () => {
  const root = await installation()
  const host = await boot(root, [toolStep(), textResponse('Released.')])
  const agent = await host.create()
  await holdAfterTool(host, agent)
  await host.control('lock')
  const flush = vi.spyOn(host.ctx.sessions, 'flush').mockResolvedValue(false)
  await expect(host.control('park')).rejects.toMatchObject({ code: 'DESKTOP_UPDATE_SESSION_UNSAVED' })
  flush.mockRestore()
  await host.waitForActivity(HELD)
  expect(host.adapter.requests).toHaveLength(1)
  await host.control('unlock')
  await agent.whenIdle()
  expect(host.calls).toHaveLength(1)
  expect(turnEnds(agent)).toEqual([PARKED, 'completed'])
  expect(await storedRecords(root)).not.toContain(SESSION)
})

it('continues the turns when an unlock cancels the parking', async () => {
  const root = await installation()
  const host = await boot(root, [toolStep(), textResponse('Released.')])
  const agent = await host.create()
  await holdAfterTool(host, agent)
  await host.control('lock')
  const saving = Promise.withResolvers<undefined>()
  const saved = Promise.withResolvers<boolean>()
  vi.spyOn(host.ctx.sessions, 'flush').mockImplementationOnce(() => { saving.resolve(undefined); return saved.promise })
  const parking = expect(host.control('park')).rejects.toMatchObject({ code: 'DESKTOP_UPDATE_LOCK_SUPERSEDED' })
  await saving.promise
  await host.control('unlock')
  saved.resolve(true)
  await parking
  await agent.whenIdle()
  expect(turnEnds(agent)).toEqual([PARKED, 'completed'])
  expect(await storedRecords(root)).not.toContain(SESSION)
})

it('continues parked Sessions in the same Host when the restart does not happen', async () => {
  const host = await boot(await installation(), [toolStep(), textResponse('Released.'), textResponse('Announced.')])
  const agent = await host.create()
  await holdAfterTool(host, agent)
  agent.followup(say('Announce it'))
  await host.control('lock')
  await host.control('park')
  expect(agent.status).toBe('idle')
  await host.control('unlock')
  await host.control('resume')
  await agent.whenIdle()
  expect(host.calls).toHaveLength(1)
  expect(host.adapter.requests).toHaveLength(3)
  expect(turnEnds(agent).slice(1)).toEqual(['completed', 'completed'])
  expect(agent.inbox.nextTurn).toEqual([])
})

it.each([
  { boundary: 'before its first step', firstScript: [] },
  { boundary: 'after a tool call', firstScript: [toolStep()] },
])('keeps an armed goal running when its round is parked $boundary', async ({ firstScript }) => {
  const root = await installation()
  const first = await boot(root, [...firstScript], { goals: true })
  const agent = await first.create()
  if (firstScript.length === 0) await first.control('hold')
  const goal = first.ctx.goals.create(agent, { objective: 'Ship the release', maxGoalRounds: 2 })
  if (firstScript.length > 0) {
    const call = await first.waitForCall(0)
    await first.control('hold')
    call.resolve(undefined)
  }
  await first.waitForActivity(HELD)
  await first.control('lock')
  await first.control('park')
  expect(turnEnds(agent)).toEqual([PARKED])
  // A paused goal would need the user to continue it.
  expect(first.ctx.goals.get(agent)).toMatchObject({ id: goal.id, phase: 'active', activation: 'disarmed' })
  await first.stop()

  const second = await boot(root, [textResponse('First round.'), textResponse('Second round.')], { goals: true })
  await second.control('resume')
  await vi.waitFor(() => { expect(second.adapter.requests).toHaveLength(2) })
  const continued = await settledAgent(second)
  expect(second.calls).toHaveLength(0)
  expect(turnEnds(continued)).toEqual([PARKED, 'completed', 'completed'])
  expect(second.ctx.goals.get(continued)).toMatchObject({ id: goal.id, roundsStarted: 2 })
})

/** 在续跑已写入日志、暂存记录尚未删除时复制整个安装目录，相当于该 Host 此刻崩溃后留下的磁盘状态。 */
async function resumeAndCrash(root: string, script: Script, options: Parameters<typeof boot>[2] = {}) {
  const crashed = await installation()
  const adopted = { adoptJobs: () => cp(root, crashed, { recursive: true }) } as Partial<AdoptedWork> as AdoptedWork
  const host = await boot(root, script, { ...options, adopted })
  await host.control('resume')
  expect(await storedRecords(crashed)).toContain(SESSION)
  expect(await storedRecords(root)).not.toContain(SESSION)
  return { host, crashed }
}

it('continues a stopped turn once more when the Host crashed before its first step', async () => {
  const root = await installation()
  const first = await boot(root, [toolStep()])
  await holdAfterTool(first, await first.create())
  await parkAndStop(first)
  const { host: second, crashed } = await resumeAndCrash(root, [textResponse('Released.')])
  await settledAgent(second)

  const third = await boot(crashed, [textResponse('Released.')])
  await third.control('resume')
  const agent = await settledAgent(third)
  expect(third.calls).toHaveLength(0)
  expect(third.adapter.requests).toHaveLength(1)
  expect(conversation(third.adapter.requests[0])).toEqual(conversation(second.adapter.requests[0]))
  expect(turnEnds(agent)).toEqual([PARKED, 'interrupted', 'completed'])
  expect(await storedRecords(crashed)).not.toContain(SESSION)
})

it('keeps the queue order and delivers each message once after a crash during resume', async () => {
  const root = await installation()
  const first = await boot(root, [])
  const parked = await first.create()
  await first.control('hold')
  parked.followup(say('Prepare the release'))
  await first.waitForActivity(HELD)
  parked.followup(say('Announce it'))
  parked.followup(say('Archive it'))
  await parkAndStop(first)
  const replies = () => [textResponse('Prepared.'), textResponse('Announced.'), textResponse('Archived.')]
  const { host: second, crashed } = await resumeAndCrash(root, replies())
  await settledAgent(second)

  const third = await boot(crashed, replies())
  await third.control('resume')
  const agent = await settledAgent(third)
  expect(third.adapter.requests).toHaveLength(3)
  expect(conversation(third.adapter.requests[2])).toEqual(conversation(second.adapter.requests[2]))
  expect(agent.inbox.nextTurn).toEqual([])
})

it('continues a goal after a crash during resume', async () => {
  const root = await installation()
  const first = await boot(root, [toolStep()], { goals: true })
  const parked = await first.create()
  const goal = first.ctx.goals.create(parked, { objective: 'Ship the release', maxGoalRounds: 2 })
  const call = await first.waitForCall(0)
  await first.control('hold')
  call.resolve(undefined)
  await first.waitForActivity(HELD)
  await parkAndStop(first)
  const rounds = () => [textResponse('First round.'), textResponse('Second round.')]
  const { crashed } = await resumeAndCrash(root, rounds(), { goals: true })

  const third = await boot(crashed, rounds(), { goals: true })
  await third.control('resume')
  await vi.waitFor(() => { expect(third.adapter.requests).toHaveLength(2) })
  expect(third.ctx.goals.get(await settledAgent(third))).toMatchObject({ id: goal.id, roundsStarted: 2 })
})

it('does not run a step again when the record outlived its continued turn', async () => {
  const root = await installation()
  const first = await boot(root, [toolStep()])
  await holdAfterTool(first, await first.create())
  await parkAndStop(first)
  const records = await storedRecords(root)
  const second = await boot(root, [textResponse('Released.')])
  await second.control('resume')
  await settledAgent(second)
  await second.stop()
  await writeFile(join(root, 'storage', `${parkedSessionsDomain.name}.json`), records)

  const third = await boot(root, [])
  await third.control('resume')
  expect(third.adapter.requests).toHaveLength(0)
  expect(await storedRecords(root)).not.toContain(SESSION)
})

it.each([
  { mode: 'refuses in strict mode', strict: true, ends: [] },
  { mode: 'goes on without it', strict: false, ends: [PARKED] },
])('$mode to park beside a terminal that no later Host can continue', async ({ strict, ends }) => {
  const host = await boot(await installation(), [toolStep()], { strict })
  host.ctx.provide('subprocess', { hasRunningTerminals: () => true } as never)
  const agent = await host.create()
  agent.followup(say('Prepare the release'))
  const call = await host.waitForCall(0)
  await host.control('hold')
  call.resolve(undefined)
  await host.waitForActivity({ ...HELD, terminals: true, ending: { tasks: 0, terminals: true } })
  await host.control('lock')
  const parking = host.control('park')
  if (strict) await expect(parking).rejects.toMatchObject({ code: 'DESKTOP_UPDATE_WORK_RUNNING' })
  else await parking
  expect(turnEnds(agent)).toEqual(ends)
})
