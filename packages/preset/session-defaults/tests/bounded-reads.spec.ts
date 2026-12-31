/** 模型目录的读取有等待上限，超时之后到达的结果仍会被采用。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BoundedReads } from '../src/bounded-reads.ts'

const route = { provider: 'acme', model: 'small' }

describe('a bounded read', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  const setup = () => {
    const calls: PromiseWithResolvers<string>[] = []
    const arrived = vi.fn<() => void>()
    const reads = new BoundedReads<string>(() => {
      const call = Promise.withResolvers<string>()
      calls.push(call)
      return call.promise
    }, () => 100, arrived)
    return { calls, arrived, reads }
  }

  it('returns a prompt answer, and shares one request between callers', async () => {
    const { calls, arrived, reads } = setup()
    const both = Promise.all([reads.read(route), reads.read(route)])
    calls[0]!.resolve('a')
    await expect(both).resolves.toEqual([{ value: 'a' }, { value: 'a' }])
    expect(calls).toHaveLength(1)
    expect(arrived).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('waits once per request, counted from its start', async () => {
    const { calls, reads } = setup()
    const first = reads.read(route)
    await vi.advanceTimersByTimeAsync(60)
    const second = reads.read(route)
    await vi.advanceTimersByTimeAsync(40)
    await expect(Promise.all([first, second, reads.read(route)])).resolves.toEqual([undefined, undefined, undefined])
    expect(calls).toHaveLength(1)
  })

  it('announces a late answer only when it differs from the last one', async () => {
    const { calls, arrived, reads } = setup()
    const late = async (settle: (call: PromiseWithResolvers<string>) => void) => {
      const reading = reads.read(route)
      await vi.advanceTimersByTimeAsync(100)
      settle(calls.at(-1)!)
      await vi.advanceTimersByTimeAsync(0)
      return reading
    }
    await expect(late((call) => { call.resolve('a') })).resolves.toBeUndefined()
    expect(arrived).toHaveBeenCalledTimes(1)
    await expect(late((call) => { call.resolve('a') })).resolves.toEqual({ value: 'a' })
    expect(arrived).toHaveBeenCalledTimes(1)
    await late((call) => { call.reject(new Error('request 1 failed')) })
    expect(arrived).toHaveBeenCalledTimes(2)
    // 说明不同的连续失败不算变化。
    await expect(late((call) => { call.reject(new Error('request 2 failed')) })).resolves.toEqual({ error: new Error('request 1 failed') })
    expect(arrived).toHaveBeenCalledTimes(2)
  })

  it('asks again when the catalog changes, and drops the answer of a request nobody waits for', async () => {
    const { calls, arrived, reads } = setup()
    const reading = reads.read(route)
    reads.invalidate()
    calls[0]!.resolve('old')
    await vi.advanceTimersByTimeAsync(0)
    calls[1]!.resolve('new')
    await expect(reading).resolves.toEqual({ value: 'new' })

    const hung = reads.read(route)
    await vi.advanceTimersByTimeAsync(100)
    await expect(hung).resolves.toEqual({ value: 'new' })
    reads.invalidate()
    const next = reads.read(route)
    calls[2]!.resolve('hung')
    calls[3]!.resolve('newer')
    await expect(next).resolves.toEqual({ value: 'newer' })
    expect(arrived).not.toHaveBeenCalled()
  })

  it('releases its callers and timers when it closes', async () => {
    const { calls, arrived, reads } = setup()
    const reading = reads.read(route)
    reads.invalidate()
    reads.close()
    await expect(reading).resolves.toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
    calls[0]!.resolve('late')
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toHaveLength(1)
    expect(arrived).not.toHaveBeenCalled()
  })
})
