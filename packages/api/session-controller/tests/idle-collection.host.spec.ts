/** Idle garbage collection: when it runs, and that the collector of this runtime frees memory. */

import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { garbageCollector, IdleCollection } from '../src/idle-collection.ts'

const MIB = 1024 * 1024

/** An idle collection over controlled Agent statuses and heap sizes; collecting leaves 100 MiB in use. */
function collection(idleMs = 60_000) {
  const ctx = new Context()
  const agents = [{ status: 'idle' }]
  ctx.provide('agents', { list: () => agents } as never)
  const heap = { used: 200 * MIB }
  const collect = vi.fn(async () => { heap.used = 100 * MIB })
  const idle = new IdleCollection(ctx, idleMs, collect, () => heap.used)
  idle.start()
  return { ctx, agents, heap, collect, idle }
}

describe('IdleCollection', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] }) })
  afterEach(() => { vi.useRealTimers() })

  it('collects once per idle period and again only after an Agent worked and the heap has grown', async () => {
    const { ctx, heap, collect } = collection()
    await vi.advanceTimersByTimeAsync(180_000)
    expect(collect).toHaveBeenCalledOnce()

    ctx.emit('session/event', {} as never, {} as never)
    heap.used += 31 * MIB
    await vi.advanceTimersByTimeAsync(120_000)
    expect(collect).toHaveBeenCalledOnce()
    heap.used += MIB
    await vi.advanceTimersByTimeAsync(60_000)
    expect(collect).toHaveBeenCalledTimes(2)
    await ctx.fiber.dispose()
    heap.used += 100 * MIB
    await vi.advanceTimersByTimeAsync(120_000)
    expect(collect).toHaveBeenCalledTimes(2)
  })

  it('leaves heap growth without Agent work to V8', async () => {
    const { ctx, heap, collect } = collection()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(collect).toHaveBeenCalledOnce()
    for (let minute = 0; minute < 10; minute++) {
      heap.used += 42 * MIB
      await vi.advanceTimersByTimeAsync(60_000)
    }
    expect(collect).toHaveBeenCalledOnce()
    await ctx.fiber.dispose()
  })

  it('waits for working Agents and restarts the idle period on Session activity', async () => {
    const { ctx, agents, collect } = collection()
    agents[0]!.status = 'running'
    await vi.advanceTimersByTimeAsync(180_000)
    expect(collect).not.toHaveBeenCalled()

    agents[0]!.status = 'idle'
    vi.advanceTimersByTime(30_000)
    ctx.emit('agent/status', { agent: agents[0] } as never)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(collect).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(collect).toHaveBeenCalledOnce()
    await ctx.fiber.dispose()
  })

  it('collects without heap growth after a request, including one made during a collection', async () => {
    const { ctx, collect, heap, idle } = collection()
    collect.mockImplementationOnce(async () => {
      heap.used = 100 * MIB
      idle.request()
    })
    await vi.advanceTimersByTimeAsync(120_000)
    expect(collect).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(collect).toHaveBeenCalledTimes(2)
    await ctx.fiber.dispose()
  })

  it('never collects when disabled', async () => {
    const { ctx, collect } = collection(0)
    await vi.advanceTimersByTimeAsync(600_000)
    expect(collect).not.toHaveBeenCalled()
    await ctx.fiber.dispose()
  })
})

describe('garbageCollector', () => {
  it('frees unreachable objects without exposing a global', async () => {
    const collect = garbageCollector()
    expect(collect).toBeDefined()
    const dropped = new WeakRef({ value: 1 })
    await new Promise<void>((resolve) => { setTimeout(resolve, 0) })
    await collect!()
    expect(dropped.deref()).toBeUndefined()
    expect('gc' in globalThis).toBe(false)
  })
})
