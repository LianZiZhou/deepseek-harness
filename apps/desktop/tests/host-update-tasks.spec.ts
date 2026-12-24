import { Context } from '@deepseek-ai/cordis'
import { type JobId, JobRegistry } from '@deepseek-ai/dsh-jobs'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { JobStatus, JobView } from '@deepseek-ai/dsh-jobs'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DesktopHostActivity } from '../../desktop-host/src/types.ts'
import { installDesktopUpdateTaskControl, isDesktopUpdateTaskAction } from '../../desktop-host/src/update-tasks.ts'

interface AgentState {
  id: SessionId
  ctx: Context
  status: 'idle' | 'running'
  session: { header: { origin?: 'subagent' } }
  inbox: { nextTurn: object[]; nextStep: object[] }
  whenIdle(): Promise<void>
}

const NOTHING: DesktopHostActivity = { agents: 0, held: 0, tasks: 0, terminals: false, ending: { tasks: 0, terminals: false } }
/** Work that no later Host can continue, because this registry and these terminals support no transfer. */
const working = ({ agents = 0, tasks = 0, terminals = false }): DesktopHostActivity =>
  ({ ...NOTHING, agents, tasks, terminals, ending: { tasks, terminals } })

let ctx: Context
let inspect: ReturnType<typeof installDesktopUpdateTaskControl>
const agents: AgentState[] = []
const jobs = new Map<SessionId | undefined, JobStatus[]>()

/** A registry whose only served member is the per-owner roster the inspector reads. */
class RosterOnlyJobRegistry extends JobRegistry {
  readonly events = { subscribe: () => () => {} }
  start(): never { throw new Error('unsupported') }
  list(caller?: SessionId): JobView[] {
    return (jobs.get(caller) ?? []).map((status, index) => ({
      id: brandString<JobId>(`bash-${caller ?? 'global'}-${index + 1}`),
      kind: 'bash',
      label: 'sleep 60',
      ...caller === undefined ? {} : { owner: caller },
      status,
      startedAt: 0,
      output: { total: 0, earliest: 0 },
    }))
  }
  get(): never { throw new Error('unsupported') }
  read(): never { throw new Error('unsupported') }
  readAt(): never { throw new Error('unsupported') }
  kill(): never { throw new Error('unsupported') }
  wait(): never { throw new Error('unsupported') }
  detach(): never { throw new Error('unsupported') }
  remove(): never { throw new Error('unsupported') }
  attachController(): () => void { return () => {} }
}

beforeEach(() => {
  agents.length = 0
  jobs.clear()
  ctx = new Context()
  // Narrow service doubles exercise the inspector against a real Cordis event lifecycle.
  ctx.provide('agents', { list: () => agents } as unknown as Context['agents'])
  new RosterOnlyJobRegistry(ctx)
  inspect = installDesktopUpdateTaskControl(ctx)
})

afterEach(async () => { await ctx.fiber.dispose() })

function idleAgent(id = 'update-task-owner', scope = ctx): AgentState {
  return {
    id: brandString<SessionId>(id), ctx: scope, status: 'idle', session: { header: {} },
    inbox: { nextTurn: [], nextStep: [] }, whenIdle: () => Promise.resolve(),
  }
}

function request(next: () => Promise<void>) {
  const incoming = Readable.from([]) as IncomingMessage
  const response = { writeHead: vi.fn(), end: vi.fn() }
  return { response, done: ctx.waterfall('connection/request', incoming, response as unknown as ServerResponse, next) }
}

describe('Desktop Host update task protection', () => {
  it.each(['running', 'nextTurn', 'nextStep'] as const)('counts %s agent work without stopping it', async (kind) => {
    const agent = idleAgent()
    if (kind === 'running') agent.status = 'running'
    else agent.inbox[kind].push({ queued: true })
    agents.push(agent, idleAgent('without-work'))
    expect(await inspect('inspect')).toEqual(working({ agents: 1 }))
    agent.status = 'idle'
    agent.inbox.nextTurn.length = 0
    agent.inbox.nextStep.length = 0
    expect(await inspect('inspect')).toEqual(NOTHING)
  })

  it('counts an idle Agent while a maintenance task such as a manual compaction runs', async () => {
    const agent = idleAgent()
    const compaction = Promise.withResolvers<undefined>()
    agent.whenIdle = () => compaction.promise
    agents.push(agent)
    await inspect('hold')
    // A maintenance task has no step boundary, so the Agent is never at a safe point.
    expect(await inspect('inspect')).toEqual(working({ agents: 1 }))
    compaction.resolve(undefined)
    expect(await inspect('inspect')).toEqual(NOTHING)
  })

  it('counts Agents and background jobs independently', async () => {
    const agent = idleAgent()
    agent.status = 'running'
    agents.push(agent)
    jobs.set(undefined, ['running'])
    expect(await inspect('inspect')).toEqual(working({ agents: 1, tasks: 1 }))
    agent.status = 'idle'
    expect(await inspect('inspect')).toEqual(working({ tasks: 1 }))
  })

  it.each(['running', 'stopping'] as const)('counts global and agent-owned %s jobs', async (status) => {
    const agent = idleAgent()
    agents.push(agent)
    for (const owner of [undefined, agent.id]) {
      jobs.set(owner, [status, status, 'completed'])
      expect(await inspect('inspect')).toEqual(working({ tasks: 2 }))
      jobs.set(owner, ['completed'])
      expect(await inspect('inspect')).toEqual(NOTHING)
    }
  })

  it('attributes a shell command to the Agent waiting for it until the command moves to the background', async () => {
    const agent = idleAgent()
    agent.status = 'running'
    agents.push(agent)
    jobs.set(agent.id, ['running'])
    const detach = ctx.jobs.onBackgroundRequested(brandString<JobId>(`bash-${agent.id}-1`), () => {})
    expect(await inspect('inspect')).toEqual(working({ agents: 1 }))
    detach()
    expect(await inspect('inspect')).toEqual(working({ agents: 1, tasks: 1 }))
  })

  it('counts external subagents as tasks and local ones as Agents', async () => {
    const root = idleAgent('root')
    const child = idleAgent('child')
    const detached = idleAgent('opened-without-parent')
    child.status = 'running'
    child.session.header.origin = detached.session.header.origin = 'subagent'
    agents.push(root, child, detached)
    ctx.provide('subagents', {
      rootOf: (agent: AgentState) => {
        if (agent === detached) throw new Error('agent has no active runtime owner')
        return root
      },
      // One local child and two external executions.
      capacityOf: () => ({ running: 3, limit: 8 }),
      continuationOf: () => undefined,
    } as never)
    expect(await inspect('inspect')).toEqual(working({ agents: 1, tasks: 2 }))
  })

  it('counts local shells even without a loaded agent and stops counting them on exit', async () => {
    let running = true
    ctx.provide('subprocess', { hasRunningTerminals: () => running })
    expect(await inspect('inspect')).toEqual(working({ terminals: true }))
    expect(await inspect('lock')).toEqual(working({ terminals: true }))
    running = false
    expect(await inspect('unlock')).toEqual(NOTHING)
  })

  it('checks the execution provider of each live agent, including children', async () => {
    const scope = ctx.isolate('subprocess')
    ctx.provide('subprocess', {})
    scope.provide('subprocess', { hasRunningTerminals: () => true })
    agents.push(idleAgent())
    expect(await inspect('inspect')).toEqual(NOTHING)
    agents.push(idleAgent('child', scope))
    expect(await inspect('inspect')).toEqual(working({ terminals: true }))
  })

  it('does not warn for reads but drains admitted requests before completing the lock', async () => {
    const entered = Promise.withResolvers<undefined>()
    const finish = Promise.withResolvers<undefined>()
    const next = vi.fn(async () => { entered.resolve(undefined); await finish.promise })
    const pending = request(next)
    try {
      await entered.promise
      expect(await inspect('inspect')).toEqual(NOTHING)
      let drained = false
      const locking = inspect('lock').then((active) => { drained = true; return active })
      const refused = request(next)
      await refused.done
      expect(refused.response.writeHead).toHaveBeenCalledWith(503)
      expect(refused.response.end).toHaveBeenCalledOnce()
      expect(next).toHaveBeenCalledOnce()
      expect(drained).toBe(false)
      finish.resolve(undefined)
      expect(await locking).toEqual(NOTHING)
      expect(await inspect('unlock')).toEqual(NOTHING)
      const admitted = vi.fn(async () => {})
      await request(admitted).done
      expect(admitted).toHaveBeenCalledOnce()
    } finally {
      finish.resolve(undefined)
      await pending.done
    }
    expect(await inspect('inspect')).toEqual(NOTHING)
  })

  it.each([
    { requestMs: 0, graceMs: 500 },
    { requestMs: 100, graceMs: 100 },
    { requestMs: 10_000, graceMs: 2_000 },
  ])('allows $graceMs ms when request duration is $requestMs ms', async ({ requestMs, graceMs }) => {
    // The inspection that follows the grace period yields through the real `setImmediate`.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const finish = Promise.withResolvers<undefined>()
    const pending = requestMs === 0 ? undefined : request(() => finish.promise)
    try {
      if (requestMs > 0 && requestMs <= graceMs) setTimeout(() => { finish.resolve(undefined) }, requestMs)
      const settled = vi.fn()
      const locking = inspect('lock').then(settled)
      await vi.advanceTimersByTimeAsync(graceMs - 1)
      expect(settled).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      await locking
      expect(settled).toHaveBeenCalledWith(NOTHING)
      expect(vi.getTimerCount()).toBe(0)
      const refused = request(async () => {})
      await refused.done
      expect(refused.response.writeHead).toHaveBeenCalledWith(503)
    } finally {
      finish.resolve(undefined)
      await pending?.done
      vi.useRealTimers()
    }
  })

  it.each(['message', 'terminal'])('detects a %s created by an admitted write before handing off the lock', async (kind) => {
    const entered = Promise.withResolvers<undefined>()
    const finish = Promise.withResolvers<undefined>()
    const pending = request(async () => {
      entered.resolve(undefined)
      await finish.promise
      if (kind === 'terminal') {
        ctx.provide('subprocess', { hasRunningTerminals: () => true })
        return
      }
      const agent = idleAgent()
      agent.inbox.nextTurn.push({ queued: true })
      agents.push(agent)
    })
    try {
      await entered.promise
      expect(await inspect('inspect')).toEqual(NOTHING)
      const locking = inspect('lock')
      finish.resolve(undefined)
      expect(await locking).toEqual(kind === 'terminal' ? working({ terminals: true }) : working({ agents: 1 }))
    } finally { finish.resolve(undefined); await pending.done }
  })

  it.each(['unlock', 'dispose'] as const)('rejects a draining lock invalidated by %s', async (action) => {
    const entered = Promise.withResolvers<undefined>()
    const finish = Promise.withResolvers<undefined>()
    const pending = request(async () => { entered.resolve(undefined); await finish.promise })
    try {
      await entered.promise
      const locking = inspect('lock')
      const rejected = expect(locking).rejects.toThrow(action === 'unlock' ? 'lock was superseded' : 'Host is stopping')
      if (action === 'unlock') await inspect('unlock')
      else await ctx.fiber.dispose()
      finish.resolve(undefined)
      await rejected
    } finally { finish.resolve(undefined); await pending.done }
  })

  it('releases request accounting when the bridge rejects', async () => {
    await expect(request(async () => { throw new Error('disconnected') }).done).rejects.toThrow('disconnected')
    expect(await inspect('inspect')).toEqual(NOTHING)
  })

  it('removes admission on disposal and refuses further inspection', async () => {
    expect(await inspect('lock')).toEqual(NOTHING)
    await ctx.fiber.dispose()
    const next = vi.fn(async () => {})
    await request(next).done
    expect(next).toHaveBeenCalledOnce()
    await expect(inspect('inspect')).rejects.toThrow('Host is stopping')
  })

  it('does not classify unavailable task services as idle', async () => {
    const empty = new Context()
    try {
      const unavailable = installDesktopUpdateTaskControl(empty)
      for (const action of ['inspect', 'hold', 'lock', 'park'] as const) {
        await expect(unavailable(action)).rejects.toThrow('desktop update:')
      }
      const admitted = vi.fn(async () => {})
      await empty.waterfall('connection/request', Readable.from([]) as IncomingMessage, {} as ServerResponse, admitted)
      expect(admitted).toHaveBeenCalledOnce()
    } finally { await empty.fiber.dispose() }
  })

  it('accepts exactly the actions the shell sends', () => {
    expect(['inspect', 'hold', 'release', 'lock', 'unlock', 'park', 'resume'].every(isDesktopUpdateTaskAction)).toBe(true)
    expect(['', 'install', undefined, 1, ['lock']].some(isDesktopUpdateTaskAction)).toBe(false)
  })
})
