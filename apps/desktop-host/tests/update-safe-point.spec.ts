/**
 * Step holds and Session parking with the production agent loop, Session controller, JSONL persistence and JSON
 * storage. Only the model is scripted. A restart is modelled by disposing one Host context and booting another over
 * the same directories.
 */
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentCancelCause } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { DesktopUpdateActivity } from '@deepseek-ai/dsh-client-ui-settings-general/types'
import GoalService from '@deepseek-ai/dsh-goal'
import * as GoalRoundDriver from '@deepseek-ai/dsh-goal-round-driver'
import type { JobStatus } from '@deepseek-ai/dsh-jobs'
import { createUserMessage, type GenerateOptions } from '@deepseek-ai/dsh-llm'
import type { SessionId, TurnEndCancelCause, UserMessage } from '@deepseek-ai/dsh-session'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createSessionTestController } from '../../../packages/api/session-controller/tests/test-remote.ts'
import { MockAdapter, textResponse, toolCallResponse } from '../../../packages/core/agent-loop/tests/mock-adapter.ts'
import { parkedSessionsDomain } from '../src/parked-sessions.ts'
import { installDesktopUpdateTaskControl, type DesktopUpdateTaskControlOptions } from '../src/update-tasks.ts'

const SESSION = brandString<SessionId>('carried-session')
const MODEL = { provider: 'mock', model: 'mock' }
const NOTHING: DesktopUpdateActivity = { agents: 0, held: 0, tasks: 0, terminals: false }
const PARKED: AgentCancelCause = { kind: 'hook', reason: 'desktop-update/parked' }
const HELD: DesktopUpdateActivity = { ...NOTHING, agents: 1, held: 1 }

type Script = ConstructorParameters<typeof MockAdapter>[0]

/** Directory shared by the consecutive Hosts of one test. */
async function installation(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-update-safe-point-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'workspace'))
  return root
}

/** One Host run. `work` is a tool whose calls wait until the test lets them finish. */
async function boot(root: string, script: Script, options: DesktopUpdateTaskControlOptions & { goals?: boolean } = {}) {
  const ctx = new Context()
  const stop = async (): Promise<void> => { await ctx.fiber.dispose() }
  onTestFinished(stop)
  const cwd = join(root, 'workspace')
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(JsonlPersistence, { root: join(root, 'sessions'), compression: 'none' })
  if (options.goals === true) {
    await ctx.plugin(GoalService)
    await ctx.plugin(GoalRoundDriver)
  }
  await mountAgentLoopTestHarness(ctx)
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  await createSessionTestController(ctx, { cwd, defaultModelSelection: () => MODEL })
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root: join(root, 'storage') })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  const jobs: { id: string; status: JobStatus }[] = []
  ctx.provide('jobs', { list: () => jobs, hasForegroundWaiter: () => false } as never)
  const calls: PromiseWithResolvers<undefined>[] = []
  ctx.tools.register(defineTool({
    name: 'work', description: 'Do one piece of work.', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async () => {
      const call = Promise.withResolvers<undefined>()
      calls.push(call)
      await call.promise
      return `work ${calls.length} finished`
    },
  }))
  const control = installDesktopUpdateTaskControl(ctx, options)
  const create = async (sessionId = SESSION, origin?: 'subagent'): Promise<Agent> => (await ctx.agents.create({
    sessionId, agentOptions: MODEL,
    meta: { cwd, ...origin === undefined ? {} : { origin, parentSession: SESSION, delegationDepth: 1 } },
  })).agent
  const waitForCall = async (index: number): Promise<PromiseWithResolvers<undefined>> => {
    await vi.waitFor(() => { expect(calls.length).toBeGreaterThan(index) })
    return calls[index]!
  }
  const waitForActivity = async (expected: DesktopUpdateActivity): Promise<void> => {
    await vi.waitFor(async () => { expect(await control('inspect')).toEqual(expected) })
  }
  return { ctx, adapter, jobs, calls, control, create, stop, waitForCall, waitForActivity }
}

type Host = Awaited<ReturnType<typeof boot>>

const say = (text: string): UserMessage => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })

/** The conversation a request carries, without identities and timestamps that differ between runs. */
function conversation(request: GenerateOptions | undefined): unknown[] {
  return (request?.messages ?? []).map(message => ({ role: message.role, content: message.content }))
}

/** Reasons of every ended turn, with the cause of each cancellation. */
function turnEnds(agent: Agent): (string | TurnEndCancelCause)[] {
  return agent.session.snapshotEvents().filter(event => event.type === 'turn/end')
    .map(({ data: { reason } }) => reason.kind === 'aborted' ? reason.reason : reason.kind)
}

function turnCount(agent: Agent): number {
  return agent.session.snapshotEvents().filter(event => event.type === 'turn/start').length
}

/** Start a turn whose first step calls `work`, and let that step end while the gate is closed. */
async function holdAfterTool(host: Host, agent: Agent): Promise<void> {
  agent.followup(say('Prepare the release'))
  const call = await host.waitForCall(0)
  // The step in progress runs to its end first.
  expect(await host.control('hold')).toEqual({ ...NOTHING, agents: 1 })
  call.resolve(undefined)
  await host.waitForActivity(HELD)
}

/** Lock, park and stop one Host. */
async function parkAndStop(host: Host): Promise<void> {
  await host.control('lock')
  await host.control('park')
  await host.stop()
}

/** The records a stopped Host left in storage. */
async function storedRecords(root: string): Promise<string> {
  const file = join(root, 'storage', `${parkedSessionsDomain.name}.json`)
  return existsSync(file) ? readFile(file, 'utf8') : ''
}

/** The Agent that serves a Session after `resume`, once it has no work left. */
async function settledAgent(host: Host, sessionId = SESSION): Promise<Agent> {
  const agent = await vi.waitFor(() => {
    const live = host.ctx.agents.get(sessionId)
    expect(live).toBeDefined()
    return live!
  })
  await agent.whenIdle()
  return agent
}

const toolStep = (): Script[number] => toolCallResponse('call-1', 'work', {})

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
