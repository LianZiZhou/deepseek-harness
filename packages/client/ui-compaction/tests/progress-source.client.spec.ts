import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CompactionProgressFrame } from '@deepseek-ai/dsh-compaction-control/types'
import { applyFrame, createRunSource, type ProgressStream } from '../src/client/progress/run-source.ts'
import { DONE, ScriptedStream, WRITING } from './progress-harness.client.ts'

afterEach(() => { vi.restoreAllMocks() })

const SNAPSHOT: CompactionProgressFrame = { kind: 'snapshot', run: WRITING, text: 'Hel', thinking: 'Hm' }

describe('applyFrame', () => {
  it('appends deltas to the snapshot and keeps the earliest start', () => {
    const first = applyFrame(null, SNAPSHOT, 10_000)!
    expect(first).toMatchObject({ text: 'Hel', thinking: 'Hm', startedAt: 6_000 })
    const late = applyFrame(first, { kind: 'delta', run: { ...WRITING, elapsedMs: 4_100 }, text: 'lo', thinking: '' }, 10_900)!
    expect(late).toMatchObject({ text: 'Hello', thinking: 'Hm', startedAt: 6_000 })
  })

  it('discards the text of a replaced request', () => {
    const before = applyFrame(null, SNAPSHOT, 10_000)
    const after = applyFrame(before, { kind: 'delta', restarted: true, run: { ...WRITING, stage: 'waiting' }, text: '', thinking: '' }, 10_100)!
    expect(after).toMatchObject({ text: '', thinking: '', samples: [{ atMs: 4_000, outputTokens: 1_000 }] })
  })

  it('replaces the run of an earlier compaction and ends with an idle frame', () => {
    const before = applyFrame(null, SNAPSHOT, 10_000)
    const other = { ...WRITING, compactionId: 'compaction-2' as typeof WRITING.compactionId }
    expect(applyFrame(before, { kind: 'delta', run: other, text: 'x', thinking: '' }, 10_100)).toBeNull()
    expect(applyFrame(before, { kind: 'snapshot', run: other, text: 'x', thinking: '' }, 20_000)).toMatchObject({ text: 'x', startedAt: 16_000 })
    expect(applyFrame(before, { kind: 'idle' }, 20_000)).toBeNull()
  })

  it('thins the samples, bounds them, and leaves out reported use', () => {
    let state = applyFrame(null, { kind: 'snapshot', run: { ...WRITING, elapsedMs: 0 }, text: '', thinking: '' }, 0)
    for (let step = 1; step <= 1_000; step += 1) {
      const run = { ...WRITING, elapsedMs: step * 100, usage: { ...WRITING.usage, outputTokens: 1_000 + step } }
      state = applyFrame(state, { kind: 'delta', run, text: '', thinking: '' }, step * 100)
    }
    const samples = state!.samples
    expect(samples).toHaveLength(120)
    expect(samples.at(-1)).toEqual({ atMs: 100_000, outputTokens: 2_000 })
    expect(applyFrame(state, { kind: 'delta', run: DONE, text: '', thinking: '' }, 100_100)!.samples).toBe(samples)
  })
})

describe('createRunSource', () => {
  function bench() {
    const streams: ScriptedStream[] = []
    const failed = vi.fn()
    const source = createRunSource((): ProgressStream => {
      const controller = new AbortController()
      const stream = new ScriptedStream('session', controller.signal)
      streams.push(stream)
      return {
        async * [Symbol.asyncIterator]() {
          for await (const value of stream.read()) yield { value, accept: () => {} }
        },
        dispose: () => {
          controller.abort()
          return Promise.resolve()
        },
      }
    }, failed)
    return { source, streams, failed }
  }

  it('holds one stream while at least one reader is subscribed', async () => {
    const { source, streams } = bench()
    expect(source.getSnapshot()).toBeNull()
    expect(streams).toHaveLength(0)
    const changed = vi.fn()
    const first = source.subscribe(changed)
    const second = source.subscribe(() => {})
    expect(streams).toHaveLength(1)
    streams[0]!.push(SNAPSHOT)
    await vi.waitFor(() => { expect(source.getSnapshot()?.text).toBe('Hel') })
    expect(changed).toHaveBeenCalled()

    first()
    first()
    expect(streams[0]!.signal.aborted).toBe(false)
    second()
    expect(streams[0]!.signal.aborted).toBe(true)
    expect(source.getSnapshot()).toBeNull()

    const again = source.subscribe(() => {})
    expect(streams).toHaveLength(2)
    again()
  })

  it('returns to no run and reports a stream that failed', async () => {
    const { source, streams, failed } = bench()
    const stop = source.subscribe(() => {})
    streams[0]!.push(SNAPSHOT)
    await vi.waitFor(() => { expect(source.getSnapshot()).not.toBeNull() })
    const refusal = new Error('forbidden')
    streams[0]!.end(refusal)
    await vi.waitFor(() => { expect(failed).toHaveBeenCalledExactlyOnceWith(refusal) })
    expect(source.getSnapshot()).toBeNull()
    stop()
  })

  it.each(['frame', 'failure'] as const)('ignores a %s that was already on its way when the last reader left', async (kind) => {
    const inFlight = Promise.withResolvers<undefined>()
    const closed = Promise.withResolvers<undefined>()
    const accept = vi.fn()
    const failed = vi.fn()
    const source = createRunSource((): ProgressStream => ({
      async * [Symbol.asyncIterator]() {
        try {
          await inFlight.promise
          if (kind === 'failure') throw new Error('closed')
          yield { value: SNAPSHOT, accept }
        } finally {
          closed.resolve(undefined)
        }
      },
      dispose: async () => { await closed.promise },
    }), failed)
    source.subscribe(() => {})()
    inFlight.resolve(undefined)
    await closed.promise
    await Promise.resolve()
    expect(source.getSnapshot()).toBeNull()
    expect(accept).not.toHaveBeenCalled()
    expect(failed).not.toHaveBeenCalled()
  })
})
