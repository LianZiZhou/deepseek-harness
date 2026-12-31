/** Host 换代期间的投递暂停、排空和首次启动许可。 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { createAfterScheduleRecord } from '../src/domain.ts'
import type { ScheduleTask } from '../src/storage.ts'
import type { ScheduleId } from '../src/types.ts'
import { MemoryMediaPool } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { agentFor, boundTask, gatedScheduleBackend, harness, seededTask, seedTasks, taskTable } from './harness.ts'

const ORIGINAL = brandString<SessionId>('original')
const tests: Awaited<ReturnType<typeof harness>>[] = []
const releases: Array<() => void> = []

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-09-16T00:00:00Z')) })
afterEach(async () => {
  try {
    for (const release of releases.splice(0)) release()
    await Promise.all(tests.splice(0).map(test => test.ctx.fiber.dispose()))
  } finally {
    vi.restoreAllMocks()
    vi.useRealTimers()
  }
})

function gate() {
  const deferred = Promise.withResolvers<undefined>()
  const open = (): void => { deferred.resolve(undefined) }
  releases.push(open)
  return { opened: deferred.promise, open }
}

/** 在给定秒数后到期的一次性任务；负数表示已经过期。 */
function taskDueIn(id: string, seconds: number): ScheduleTask {
  const now = Date.now()
  return boundTask(ORIGINAL, createAfterScheduleRecord(brandString<ScheduleId>(id), id, 1, now + (seconds - 1) * 1_000, id))
}

async function setup(tasks: readonly ScheduleTask[], options: Parameters<typeof harness>[0] = {}) {
  const test = await harness({
    ...options,
    beforeService: async (ctx, facility) => {
      if (tasks.length > 0) await seedTasks(facility, tasks)
      await options.beforeService?.(ctx, facility)
    },
  })
  tests.push(test)
  const agent = await agentFor(test.ctx)
  test.resolve.mockResolvedValue({ agent })
  return { ...test, agent }
}

/** 观察 Promise 是否已完成，不等待它。 */
function settled(promise: Promise<unknown>): () => boolean {
  let done = false
  const finish = (): void => { done = true }
  void promise.then(finish, finish)
  return () => done
}

it('stops the timer until every hold is released, then delivers the overdue task once', async () => {
  const test = await setup([taskDueIn('due', 10)])
  await vi.advanceTimersByTimeAsync(0)
  const [first, second] = await Promise.all([test.service.holdForHandoff(), test.service.holdForHandoff()])
  expect(vi.getTimerCount()).toBe(0)
  await vi.advanceTimersByTimeAsync(20_000)
  first()
  first()
  await vi.advanceTimersByTimeAsync(20_000)
  expect(test.agent.followup).not.toHaveBeenCalled()
  second()
  second()
  await vi.advanceTimersByTimeAsync(0)
  expect(test.agent.followup).toHaveBeenCalledOnce()
  expect((await test.service.catalog())[0]).toMatchObject({ status: 'ended' })
})

it('rearms a future task after the update is cancelled', async () => {
  const test = await setup([taskDueIn('future', 60)])
  await vi.advanceTimersByTimeAsync(0)
  const release = await test.service.holdForHandoff()
  release()
  await vi.advanceTimersByTimeAsync(59_999)
  expect(test.agent.followup).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(test.agent.followup).toHaveBeenCalledOnce()
})

it('waits for an accepted delivery receipt and leaves the rest of the due scan undelivered', async () => {
  const writing = gate()
  const finish = gate()
  const pool = new MemoryMediaPool()
  let gated = false
  const backend = gatedScheduleBackend(pool, { putRecord: () => {
    if (!gated) return undefined
    writing.open()
    return finish.opened
  } })
  const test = await setup([taskDueIn('first', 10), taskDueIn('second', 10)], { pool, backend })
  await vi.advanceTimersByTimeAsync(0)
  gated = true
  await vi.advanceTimersByTimeAsync(10_000)
  await writing.opened
  const holding = test.service.holdForHandoff()
  const held = settled(holding)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(held()).toBe(false)
  finish.open()
  const release = await holding
  expect(test.agent.followup).toHaveBeenCalledOnce()
  expect(test.resolve).toHaveBeenCalledOnce()
  const tasks = [...taskTable(test.ctx).entries()].map(([, task]) => task)
  expect(tasks.filter(task => task.lastDelivery !== undefined)).toHaveLength(1)
  expect(tasks.filter(task => task.status === 'active')).toHaveLength(1)
  release()
  await vi.advanceTimersByTimeAsync(0)
  expect(test.agent.followup).toHaveBeenCalledTimes(2)
})

it('does not arm a later task when the hold arrives during the last due delivery', async () => {
  const flushing = gate()
  const finish = gate()
  const running = gate()
  const test = await setup([taskDueIn('due', 10), taskDueIn('later', 60)])
  test.agent.whenIdle = () => running.opened
  await vi.advanceTimersByTimeAsync(0)
  test.flush.mockImplementationOnce(async () => {
    flushing.open()
    await finish.opened
  })
  await vi.advanceTimersByTimeAsync(10_000)
  await flushing.opened
  const holding = test.service.holdForHandoff()
  finish.open()
  await holding
  expect(test.agent.followup).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('leaves directory targets of an earlier version unchanged until delivery may start', async () => {
  const permit = gate()
  const project = { id: 'project', defaultEnvironmentId: '/work', sessionIds: [], attachSession: async () => {} }
  const legacy = seededTask(taskDueIn('legacy', 3_600).record, { kind: 'new', create: { cwd: '/work' } })
  const test = await setup([legacy], { beforeService: async (ctx) => {
    ctx.provide('workspaceRegistry', { findByMainDirectory: async () => [project], get: () => project, archivedSessionIds: [] } as never)
    ctx.on('schedule/start', async (start) => { await permit.opened; await start() })
  } })
  await test.service.create({
    title: 'Request a scan', prompt: 'Request a scan', timing: { kind: 'after', after_seconds: 3_600 }, target: { kind: 'session', sessionId: ORIGINAL },
  })
  await vi.advanceTimersByTimeAsync(0)
  expect(taskTable(test.ctx).get(legacy.record.id)?.target).toEqual(legacy.target)
  permit.open()
  await vi.advanceTimersByTimeAsync(0)
  expect(taskTable(test.ctx).get(legacy.record.id)?.target).toMatchObject({ create: { destination: { kind: 'workspace', workspaceId: 'project' } } })
})

it('keeps a reminder due when the hold arrives before it is sent', async () => {
  const test = await setup([taskDueIn('resolving', 10)])
  await vi.advanceTimersByTimeAsync(0)
  const entered = gate()
  const resume = gate()
  test.resolve.mockImplementationOnce(async () => {
    entered.open()
    await resume.opened
    return { agent: test.agent }
  })
  await vi.advanceTimersByTimeAsync(10_000)
  await entered.opened
  const holding = test.service.holdForHandoff()
  resume.open()
  const release = await holding
  expect(test.agent.followup).not.toHaveBeenCalled()
  release()
  await vi.advanceTimersByTimeAsync(0)
  expect(test.agent.followup).toHaveBeenCalledOnce()
})

it('waits for a queued management write and its change notice', async () => {
  const test = await setup([])
  vi.spyOn(test.ctx.agents, 'get').mockReturnValue(test.agent)
  const noticing = gate()
  const finish = gate()
  test.flush.mockImplementationOnce(async () => {
    noticing.open()
    await finish.opened
  })
  const created = test.service.create({
    title: 'Later', prompt: 'Later', timing: { kind: 'after', after_seconds: 3_600 }, target: { kind: 'session', sessionId: ORIGINAL },
  })
  await noticing.opened
  const holding = test.service.holdForHandoff()
  const held = settled(holding)
  await created
  await vi.advanceTimersByTimeAsync(0)
  expect(held()).toBe(false)
  finish.open()
  await holding
  expect(test.agent.inject).toHaveBeenCalledOnce()
})

it('refuses run and submit while held but still stores management writes', async () => {
  const test = await setup([taskDueIn('manual', 3_600)])
  const id = brandString<ScheduleId>('manual')
  const release = await test.service.holdForHandoff()
  await expect(test.service.run({ id })).rejects.toMatchObject({ code: 'schedule/delivery-held' })
  await expect(test.service.submit(id, { text: 'Observed' })).rejects.toMatchObject({ name: 'SourceError', code: 'SOURCE_DELIVERY_HELD' })
  const created = await test.service.create({
    title: 'Stored', prompt: 'Stored', timing: { kind: 'after', after_seconds: 1 }, target: { kind: 'session', sessionId: ORIGINAL },
  })
  expect(taskTable(test.ctx).get(created.id)).toBeDefined()
  await vi.advanceTimersByTimeAsync(2_000)
  expect(test.agent.followup).not.toHaveBeenCalled()
  release()
  await vi.advanceTimersByTimeAsync(0)
  expect(test.agent.followup).toHaveBeenCalledOnce()
  await expect(test.service.run({ id })).resolves.toMatchObject({ id })
})

it('does not deliver from a disposed service, so the next one delivers the stored task once', async () => {
  const pool = new MemoryMediaPool()
  const previous = await setup([taskDueIn('carried', 10)], { pool })
  await vi.advanceTimersByTimeAsync(0)
  const release = await previous.service.holdForHandoff()
  await vi.advanceTimersByTimeAsync(10_000)
  const closing = previous.ctx.fiber.dispose()
  release()
  await closing
  release()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(previous.agent.followup).not.toHaveBeenCalled()
  await expect(previous.service.holdForHandoff()).rejects.toMatchObject({ code: 'SOURCE_CLOSED' })

  const permit = gate()
  const next = await setup([], { pool, beforeService: async (ctx) => {
    ctx.on('schedule/start', async (start) => { await permit.opened; await start() })
  } })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(next.agent.followup).not.toHaveBeenCalled()
  permit.open()
  await vi.advanceTimersByTimeAsync(0)
  expect(next.agent.followup).toHaveBeenCalledOnce()
})

it('grants a hold requested while storage is still opening', async () => {
  let holding: Promise<() => void> | undefined
  const test = await setup([], { beforeService: async (ctx) => {
    const open = ctx.storageDomain.open.bind(ctx.storageDomain)
    vi.spyOn(ctx.storageDomain, 'open').mockImplementationOnce(async (definition) => {
      holding = ctx.schedule.holdForHandoff()
      return await open(definition)
    })
  } })
  const release = await holding!
  await test.service.create({
    title: 'Held', prompt: 'Held', timing: { kind: 'after', after_seconds: 1 }, target: { kind: 'session', sessionId: ORIGINAL },
  })
  await vi.advanceTimersByTimeAsync(2_000)
  expect(test.agent.followup).not.toHaveBeenCalled()
  release()
  await vi.advanceTimersByTimeAsync(0)
  expect(test.agent.followup).toHaveBeenCalledOnce()
})

it('reports the initialization failure to a waiting hold', async () => {
  let holding: Promise<unknown> | undefined
  await expect(harness({
    onContext: (ctx) => { releases.push(() => { void ctx.fiber.dispose() }) },
    beforeService: async (ctx) => {
      vi.spyOn(ctx.storageDomain, 'open').mockImplementationOnce(async () => {
        holding = ctx.schedule.holdForHandoff().catch((error: unknown) => error)
        throw new Error('storage unavailable')
      })
    },
  })).rejects.toThrow('storage unavailable')
  await expect(holding).resolves.toMatchObject({ message: 'storage unavailable' })
})

it('keeps deliveries paused and reports a rejected start listener', async () => {
  const error = vi.fn<(message: unknown) => void>()
  const test = await setup([taskDueIn('overdue', -10)], { beforeService: async (ctx) => {
    vi.spyOn(ctx.logger, 'error').mockImplementation(error)
    ctx.on('schedule/start', async () => { throw new Error('start permission lost') })
  } })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('start permission lost'))
  expect(test.agent.followup).not.toHaveBeenCalled()
  await expect(test.service.run({ id: brandString<ScheduleId>('overdue') })).rejects.toMatchObject({ code: 'schedule/delivery-held' })
})

it('disposes without waiting for a start listener that never finishes', async () => {
  const permit = gate()
  const test = await setup([taskDueIn('overdue', -10)], { beforeService: async (ctx) => {
    ctx.on('schedule/start', async (start) => { await permit.opened; await start() })
  } })
  await test.ctx.fiber.dispose()
  permit.open()
  await vi.advanceTimersByTimeAsync(0)
  expect(test.agent.followup).not.toHaveBeenCalled()
})
