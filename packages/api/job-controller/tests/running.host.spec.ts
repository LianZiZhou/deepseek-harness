import { describe, expect, it } from 'vitest'
import JobController from '../src/index.ts'
import { streamRunningJobs } from '../src/running.ts'
import { harness, next, registerAgent, startJob, wait } from './host-harness.ts'

const OPTIONS = { flushMs: 5, foregroundAfterMs: 40 }

describe('streamRunningJobs', () => {
  it('lists the unsettled jobs of every live Agent and the unowned ones once each, in start order', async () => {
    const ctx = await harness()
    const alice = await registerAgent(ctx, 'alice')
    const bob = await registerAgent(ctx, 'bob')
    startJob(ctx, { label: 'shared' })
    const mine = startJob(ctx, { label: 'mine', owner: alice.id })
    const theirs = startJob(ctx, { label: 'theirs', owner: bob.id, slowStop: true })
    const abort = new AbortController()
    const iterator = streamRunningJobs(ctx.jobs, ctx.agents, OPTIONS, abort.signal)[Symbol.asyncIterator]()
    const first = await next(iterator)
    expect(first?.jobs.map(job => [job.label, job.owner, job.status, job.foreground])).toEqual([
      ['shared', undefined, 'running', false],
      ['mine', alice.id, 'running', false],
      ['theirs', bob.id, 'running', false],
    ])

    // Output changes no listed field, so the next frame is the one the settlement causes.
    const pending = next(iterator)
    mine.append('bytes')
    await wait(20)
    await mine.settle({ status: 'completed' })
    expect((await pending)?.jobs.map(job => job.label)).toEqual(['shared', 'theirs'])
    ctx.jobs.kill(theirs.id, bob.id)
    expect((await next(iterator))?.jobs[1]).toMatchObject({ label: 'theirs', status: 'stopping' })
    await theirs.settle({ status: 'killed' })
    expect((await next(iterator))?.jobs.map(job => job.label)).toEqual(['shared'])
    abort.abort()
    expect(await next(iterator)).toBeUndefined()
  })

  it('lists an awaited job once it reaches the foreground age and never one that settles earlier', async () => {
    const ctx = await harness()
    const alice = await registerAgent(ctx, 'alice')
    const abort = new AbortController()
    const iterator = streamRunningJobs(ctx.jobs, ctx.agents, OPTIONS, abort.signal)[Symbol.asyncIterator]()
    expect((await next(iterator))?.jobs).toEqual([])
    const pending = next(iterator)
    const quick = startJob(ctx, { label: 'quick', owner: alice.id, attached: true })
    await quick.settle({ status: 'completed' })
    startJob(ctx, { label: 'slow', owner: alice.id, attached: true })
    const frame = await pending
    expect(frame?.jobs.map(job => [job.label, job.foreground])).toEqual([['slow', true]])
    expect(Date.now() - (frame?.jobs[0]?.startedAt ?? Number.NaN)).toBeGreaterThanOrEqual(OPTIONS.foregroundAfterMs - 1)
    ctx.jobs.detach(frame!.jobs[0]!.id, alice.id)
    expect((await next(iterator))?.jobs[0]).toMatchObject({ label: 'slow', foreground: false })
    abort.abort()
    expect(await next(iterator)).toBeUndefined()
  })

  it('refuses an aborted signal', async () => {
    const ctx = await harness()
    const refused = streamRunningJobs(ctx.jobs, ctx.agents, OPTIONS, AbortSignal.abort())[Symbol.asyncIterator]()
    await expect(refused.next()).rejects.toThrow()
  })

  it('reads the foreground age from the controller configuration', async () => {
    const ctx = await harness()
    const alice = await registerAgent(ctx, 'alice')
    startJob(ctx, { label: 'awaited', owner: alice.id, attached: true })
    const controller = new JobController(ctx, JobController.Config({ runningForegroundAfterMs: 0 }))
    const abort = new AbortController()
    const iterator = controller.watchRunning(abort.signal)[Symbol.asyncIterator]()
    expect((await next(iterator))?.jobs.map(job => job.label)).toEqual(['awaited'])
    abort.abort()
    expect(await next(iterator)).toBeUndefined()
  })
})
