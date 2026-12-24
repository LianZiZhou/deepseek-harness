import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {
  AdoptedJobHandle, JobEvent, JobHandle, JobHooks, JobId, JobOutcome, JobOutputSource, JobTransferRecord,
} from '@deepseek-ai/dsh-jobs'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import { createDetachedSession, registerTestAgent, unsupportedInbox, unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'

const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

/** One Host process as far as jobs are concerned: its own registry and its own live Agents. */
async function host(...owners: string[]) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(LocalJobRegistry)
  ctx.jobs.attachController('test-controller')
  const agents: Agent[] = []
  for (const owner of owners) {
    const id = brandString<SessionId>(owner)
    const agent = {
      id,
      options: {},
      session: await createDetachedSession(ctx, { id }),
      model: unsupportedModel(),
      inbox: unsupportedInbox(),
      status: 'idle' as const,
      ctx: ctx.plugin(() => {}).ctx,
      send: () => {},
      followup: () => {},
      steer: () => ({ outcome: Promise.resolve({ status: 'rejected' as const }) }),
      inject: () => {},
      wake: () => {},
      cancel() {},
      runMaintenance: <T>(job: (signal: AbortSignal) => Promise<T>) => job(new AbortController().signal),
      whenIdle: () => Promise.resolve(),
    } satisfies Agent
    await registerTestAgent(ctx, agent)
    agents.push(agent)
  }
  const events: JobEvent[] = []
  ctx.jobs.events.subscribe({ owners: 'all' }, (event) => { events.push(event) })
  return { ctx, jobs: ctx.jobs, agents, events }
}

/** Start work that can outlive its plugins and is settled by the test. */
function startTransferable(jobs: Context['jobs'], owner: string | undefined, options: {
  output?: readonly JobOutputSource[]
  outliveProvider?: () => void
} = {}) {
  const done = Promise.withResolvers<JobOutcome>()
  const cancel = vi.fn<JobHooks['cancel']>()
  const outliveProvider = options.outliveProvider ?? vi.fn<() => void>()
  let handle: JobHandle | undefined
  const id = jobs.start({
    kind: 'bash',
    label: 'pnpm test',
    description: 'Run tests',
    ...owner === undefined ? {} : { owner: brandString<SessionId>(owner) },
    ...options.output === undefined ? {} : { output: options.output },
    run: (job) => {
      handle = job
      return { cancel, done: done.promise, outliveProvider }
    },
  })
  return { id, job: handle!, cancel, outliveProvider, settle: done.resolve }
}

const tick = () => new Promise<void>((resolve) => { setTimeout(resolve, 0) })

describe('LocalJobRegistry.handOver', () => {
  it('takes a live job out of the registry without cancelling it or recording an end', async () => {
    const { ctx, jobs, agents, events } = await host('owner')
    const work = startTransferable(jobs, 'owner')
    work.job.append('building\n', { channel: 'stdout' })
    expect(jobs.canHandOver(work.id)).toBe(true)
    events.length = 0
    const recorded = agents[0]!.session.snapshotEvents().length

    const taken = jobs.handOver(work.id)
    expect(work.outliveProvider).toHaveBeenCalledOnce()
    expect(jobs.list(brandString<SessionId>('owner'))).toEqual([])
    await ctx.fiber.dispose()
    expect(work.cancel).not.toHaveBeenCalled()
    expect(events).toEqual([])
    expect(agents[0]!.session.snapshotEvents()).toHaveLength(recorded)

    const changed = vi.fn<() => void>()
    const unsubscribe = taken.subscribe(changed)
    work.job.append('tests\n', { channel: 'stdout' })
    work.job.updateProgress('2/9')
    expect(changed).toHaveBeenCalledTimes(2)
    unsubscribe()
    work.job.append('more\n')
    expect(changed).toHaveBeenCalledTimes(2)
    expect(taken.readFrom(9).chunks.map(chunk => chunk.text)).toEqual(['tests\n', 'more\n'])
    expect(taken.record()).toMatchObject({
      id: work.id, kind: 'bash', label: 'pnpm test', description: 'Run tests', owner: 'owner', progress: '2/9',
      output: { total: 20, cursor: 0, spillPaths: [] },
    })

    taken.cancel('stop it')
    expect(work.cancel).toHaveBeenCalledExactlyOnceWith('stop it')
    work.settle({ status: 'killed', detail: 'stopped' })
    await expect(taken.done).resolves.toEqual({ status: 'killed', detail: 'stopped' })
  })

  it('drains the output sources before it reports the outcome', async () => {
    const reads = ['first\n', 'last\n']
    let from = 0
    const source: JobOutputSource = {
      channel: 'stdout',
      read: () => {
        const text = reads.shift() ?? ''
        from += text.length
        return { text, nextOffset: from, lossy: false, spillPath: '/tmp/complete.log' }
      },
    }
    const { jobs } = await host('owner')
    const work = startTransferable(jobs, 'owner', { output: [source] })
    const taken = jobs.handOver(work.id)
    work.settle({ status: 'completed', exitCode: 0 })
    await expect(taken.done).resolves.toMatchObject({ status: 'completed', exitCode: 0 })
    expect(taken.readFrom(0).chunks.map(chunk => chunk.text).join('')).toBe('first\nlast\n')
    expect(taken.record().output.spillPaths).toEqual(['/tmp/complete.log'])
  })

  it('refuses a job that settled, that a call waits on, or whose producer ends with its plugins', async () => {
    const { jobs } = await host('owner')
    const refused = (id: JobId) => {
      expect(jobs.canHandOver(id)).toBe(false)
      expect(() => jobs.handOver(id)).toThrow(expect.objectContaining({ code: 'JOB_NOT_TRANSFERABLE' }))
    }
    refused(brandString<JobId>('bash-missing'))

    const ended = Promise.withResolvers<JobOutcome>()
    refused(jobs.start({ kind: 'bash', label: 'bound', run: () => ({ cancel() {}, done: ended.promise }) }))
    ended.resolve({ status: 'completed' })

    const waited = startTransferable(jobs, 'owner')
    const waiting = jobs.wait(waited.id, 60_000, brandString<SessionId>('owner'))
    refused(waited.id)
    expect(waited.outliveProvider).not.toHaveBeenCalled()

    waited.settle({ status: 'completed' })
    await waiting
    refused(waited.id)
  })
})

describe('LocalJobRegistry.adopt', () => {
  /** Hand a job over from one registry and adopt it in another, relaying nothing afterwards. */
  async function moved(prepare?: (work: ReturnType<typeof startTransferable>, jobs: Context['jobs']) => void) {
    const old = await host('owner')
    const work = startTransferable(old.jobs, 'owner')
    work.job.append('one\n', { channel: 'stdout' })
    prepare?.(work, old.jobs)
    const record = old.jobs.handOver(work.id).record()
    const next = await host('owner')
    const outcome = Promise.withResolvers<JobOutcome>()
    const cancel = vi.fn<JobHooks['cancel']>()
    let handle: AdoptedJobHandle | undefined
    next.jobs.adopt(record, (job) => {
      handle = job
      return { cancel, done: outcome.promise }
    })
    return { record, next, handle: handle!, cancel, settle: outcome.resolve, owner: brandString<SessionId>('owner') }
  }

  it('continues the job under its id, start time, offsets, and model cursor', async () => {
    const { record, next, handle, settle, owner } = await moved((work, jobs) => {
      jobs.read(work.id, brandString<SessionId>('owner'))
      work.job.append('two\n', { channel: 'stdout' })
    })
    const session = next.agents[0]!.session
    expect(next.events).toMatchObject([{ type: 'registered', job: { id: record.id, startedAt: record.startedAt, status: 'running' } }])
    expect(session.snapshotEvents()).toEqual([])

    handle.append('three\n', { channel: 'stdout' })
    expect(next.jobs.read(record.id, owner).chunks.map(chunk => chunk.text)).toEqual(['two\n', 'three\n'])
    expect(next.jobs.readAt(record.id, 0, owner).chunks[0]).toEqual({ at: 0, text: 'one\n', channel: 'stdout' })

    handle.updateSpillPaths(['/tmp/complete.log'])
    expect(next.jobs.get(record.id, owner).output).toMatchObject({ total: 14, spillPaths: ['/tmp/complete.log'] })
    settle({ status: 'completed', exitCode: 0 })
    await tick()
    expect(next.jobs.get(record.id, owner)).toMatchObject({ status: 'completed', exitCode: 0 })
    expect(session.snapshotEvents().map(event => event.type)).toEqual(['job/settled'])
    handle.updateSpillPaths([])
    expect(next.jobs.get(record.id, owner).output.spillPaths).toEqual(['/tmp/complete.log'])
  })

  it('cancels through the adopted hooks and records the kill', async () => {
    const { record, next, cancel, settle, owner } = await moved()
    expect(next.jobs.kill(record.id, owner, 'wrong branch')).toBe('requested')
    expect(cancel).toHaveBeenCalledExactlyOnceWith('wrong branch')
    settle({ status: 'killed' })
    await tick()
    expect(next.jobs.get(record.id, owner)).toMatchObject({ status: 'killed' })
    expect(next.events.find(event => event.type === 'settled')).toMatchObject({ cause: 'kill' })
  })

  it('keeps a requested stop, so the end still counts as a kill', async () => {
    const { record, next, settle, owner } = await moved((work, jobs) => {
      jobs.kill(work.id, brandString<SessionId>('owner'), 'wrong branch')
    })
    expect(record.stopping).toEqual({ reason: 'wrong branch' })
    expect(next.jobs.get(record.id, owner).status).toBe('stopping')
    settle({ status: 'killed' })
    await tick()
    expect(next.events.find(event => event.type === 'settled')).toMatchObject({ cause: 'kill' })
  })

  it('refuses an id it already lists and an owner without a live Agent', async () => {
    const { record, next, settle } = await moved()
    const run = vi.fn<() => JobHooks>()
    expect(() => { next.jobs.adopt(record, run) }).toThrow(expect.objectContaining({ code: 'JOB_NOT_TRANSFERABLE' }))
    const stranger: JobTransferRecord = { ...record, id: brandString<JobId>('bash-other'), owner: brandString<SessionId>('stranger') }
    expect(() => { next.jobs.adopt(stranger, run) }).toThrow()
    expect(run).not.toHaveBeenCalled()
    settle({ status: 'completed' })
  })
})
