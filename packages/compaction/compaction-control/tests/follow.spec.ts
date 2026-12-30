/** The progress stream that a client follows, from updates emitted in a preset's isolated realm. */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { CompactionProgressUpdate } from '@deepseek-ai/dsh-compaction'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { Session } from '@deepseek-ai/dsh-session'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import CompactionControlService from '@deepseek-ai/dsh-compaction-control'
import type { CompactionProgressFrame } from '@deepseek-ai/dsh-compaction-control'
import { updates } from './updates.ts'

const { start, request, text, thinking, commit, end } = updates()

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** Let pending promise reactions run without moving the clock. */
async function settle(): Promise<void> { await vi.advanceTimersByTimeAsync(0) }

/** One stream whose consumer reads at once, unless `hold` stops it after each frame. */
interface Follow {
  /** Frames received since the last call. */
  readonly frames: () => CompactionProgressFrame[]
  /** Kinds of those frames with their stage. */
  readonly brief: () => string[]
  readonly cancel: () => void
  readonly ended: () => boolean
  /** Read one frame while held. */
  readonly next: () => Promise<CompactionProgressFrame>
}

async function setup() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(TypertRegistry)
  const service = ctx.plugin(CompactionControlService)
  await service.await()
  const control = ctx.get('compactionControl') as CompactionControlService
  const session = await createLiveSession(ctx, { id: SessionId('compacted') })
  // A backend lives in the realm of its preset, where `compaction` is another service.
  const realm = ctx.isolate('compaction')
  const emit = (...sent: CompactionProgressUpdate[]): void => {
    for (const update of sent) realm.emit('compaction/progress', { session, update })
  }
  const follow = (id: SessionId = session.id, hold = false): Follow => {
    const abort = new AbortController()
    onTestFinished(() => { abort.abort() })
    const received: CompactionProgressFrame[] = []
    let ended = false
    const iterator = control.follow(id, abort.signal)[Symbol.asyncIterator]()
    if (!hold) {
      void (async () => {
        for (let result = await iterator.next(); result.done !== true; result = await iterator.next()) received.push(result.value)
        ended = true
      })()
    }
    const frames = (): CompactionProgressFrame[] => received.splice(0)
    return {
      frames,
      brief: () => frames().map(frame => frame.kind === 'idle' ? 'idle' : `${frame.kind} ${frame.run.stage}`),
      cancel: () => { abort.abort() },
      ended: () => ended,
      next: async () => (await iterator.next()).value as CompactionProgressFrame,
    }
  }
  return { ctx, control, service, session, realm, emit, follow }
}

describe('following a Session', () => {
  it('starts idle, then reports every later compaction until its end', async () => {
    const { emit, follow } = await setup()
    const stream = follow()
    await settle()
    expect(stream.brief()).toEqual(['idle'])

    emit(start())
    await settle()
    expect(stream.brief()).toEqual(['snapshot preparing'])
    emit(request())
    await settle()
    emit(text('Done.'))
    await settle()
    emit(commit())
    await settle()
    emit(end({ contextTokens: 30_000 }))
    await settle()
    const frames = stream.frames()
    expect(frames.map(frame => frame.kind === 'delta' ? [frame.run.stage, frame.text, frame.restarted] : frame.kind)).toEqual([
      ['waiting', '', undefined], ['writing', 'Done.', undefined], ['committing', '', undefined], ['done', '', undefined],
    ])

    const second = updates('compaction-2')
    emit(second.start({ trigger: 'pressure' }))
    await settle()
    expect(stream.frames()).toMatchObject([{ kind: 'snapshot', text: '', run: { compactionId: 'compaction-2', trigger: 'pressure' } }])
    expect(stream.ended()).toBe(false)
  })

  it('gives a stream that opens midway the complete state, and one that opens after the end nothing', async () => {
    const { emit, follow } = await setup()
    emit(start(), request(), thinking('Let me see.'), text('Half'))
    const late = follow()
    await settle()
    expect(late.frames()).toMatchObject([{ kind: 'snapshot', text: 'Half', thinking: 'Let me see.', run: { stage: 'writing' } }])
    emit(text(' done'), end({ error: 'Cancelled.' }))
    await settle()
    expect(late.frames()).toMatchObject([{ kind: 'delta', text: ' done', thinking: '', run: { stage: 'failed', error: 'Cancelled.' } }])

    const after = follow()
    await settle()
    expect(after.brief()).toEqual(['idle'])
  })

  it('reaches only the followers of the compacted Session', async () => {
    const { emit, follow } = await setup()
    const other = follow(SessionId('not-loaded'))
    emit(start(), request(), end())
    await settle()
    expect(other.brief()).toEqual(['idle'])
  })

  it('ignores updates of a transaction whose start it did not see', async () => {
    const { emit, follow } = await setup()
    const stream = follow()
    emit(request(), text('lost'))
    emit(start())
    emit(updates('stale').text('stale'))
    await settle()
    expect(stream.frames()).toMatchObject([{ kind: 'idle' }, { kind: 'snapshot', text: '', run: { stage: 'preparing' } }])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(stream.frames()).toEqual([])
  })
})

describe('pacing', () => {
  it('sends the text of one interval as one frame', async () => {
    const { emit, follow } = await setup()
    const stream = follow()
    emit(start(), request(), text('A'))
    await settle()
    // Updates of one moment arrive as one frame.
    expect(stream.brief()).toEqual(['idle', 'snapshot writing'])

    emit(text('b'))
    await vi.advanceTimersByTimeAsync(50)
    emit(text('c'))
    await vi.advanceTimersByTimeAsync(29)
    expect(stream.frames()).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(stream.frames()).toMatchObject([{ kind: 'delta', text: 'bc' }])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(stream.frames()).toEqual([])
  })

  it('sends a new stage at once, together with the text that waited', async () => {
    const { emit, follow } = await setup()
    const stream = follow()
    emit(start(), request(), text('A'))
    await settle()
    stream.frames()
    emit(text('b'), commit())
    await settle()
    expect(stream.frames()).toMatchObject([{ kind: 'delta', text: 'b', run: { stage: 'committing' } }])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('runs no timer while nobody follows', async () => {
    const { emit, follow } = await setup()
    emit(start(), request(), text('A'), text('b'))
    expect(vi.getTimerCount()).toBe(0)
    const first = follow()
    const second = follow()
    await settle()
    emit(text('c'))
    expect(vi.getTimerCount()).toBe(1)
    first.cancel()
    await settle()
    expect(vi.getTimerCount()).toBe(1)
    second.cancel()
    await settle()
    expect([first.ended(), second.ended()]).toEqual([true, true])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('sends a stream nothing for text that its snapshot already held', async () => {
    const { emit, follow } = await setup()
    const early = follow()
    emit(start(), request(), text('A'))
    await settle()
    early.frames()
    emit(text('b'))
    const late = follow()
    await settle()
    expect(late.frames()).toMatchObject([{ kind: 'snapshot', text: 'Ab' }])
    await vi.advanceTimersByTimeAsync(80)
    expect(early.frames()).toMatchObject([{ kind: 'delta', text: 'b' }])
    expect(late.frames()).toEqual([])
  })

  it('voids the text of a request that another one replaced', async () => {
    const { emit, follow } = await setup()
    const stream = follow()
    emit(start(), request(), text('Too long'))
    await settle()
    stream.frames()
    emit(request({ reason: 'smaller-request' }), text('Short'))
    await settle()
    expect(stream.frames()).toMatchObject([
      { kind: 'delta', text: 'Short', restarted: true, run: { stage: 'writing', request: { attempt: 2 } } },
    ])
  })
})

describe('a consumer that reads slowly', () => {
  it('receives one frame with everything it missed, and the end of the compaction it saw', async () => {
    const { emit, follow } = await setup()
    emit(start(), request(), text('A'))
    const slow = follow(undefined, true)
    expect(await slow.next()).toMatchObject({ kind: 'snapshot', text: 'A' })
    emit(text('b'))
    await vi.advanceTimersByTimeAsync(500)
    emit(text('c'), commit(), end({ contextTokens: 1 }))
    // Two more compactions start before it reads again: it needs the newest one only.
    const [second, third] = [updates('compaction-2'), updates('compaction-3')]
    emit(second.start(), second.end(), third.start(), third.request())
    expect(await slow.next()).toMatchObject({ kind: 'delta', text: 'bc', run: { compactionId: 'compaction-1', stage: 'done' } })
    expect(await slow.next()).toMatchObject({ kind: 'snapshot', run: { compactionId: 'compaction-3', stage: 'waiting' } })
  })

  it('moves on when a compaction starts before the last one closed', async () => {
    const { emit, follow } = await setup()
    emit(start())
    const slow = follow(undefined, true)
    await slow.next()
    emit(updates('compaction-2').start())
    expect(await slow.next()).toMatchObject({ kind: 'snapshot', run: { compactionId: 'compaction-2' } })
  })
})

describe('release', () => {
  it('reports idle when the Session leaves before its compaction closed', async () => {
    const { ctx, control, emit, follow } = await setup()
    const owner = ctx.plugin({ name: 'owner', inject: ['sessions', 'sessionData'], apply() {} })
    await owner.await()
    const session = await createLiveSession(owner.ctx, { id: SessionId('short-lived') })
    const own = updates('compaction-9')
    ctx.emit('compaction/progress', { session, update: own.start() })
    const stream = follow(session.id)
    await settle()
    expect(stream.brief()).toEqual(['snapshot preparing'])
    await owner.dispose()
    await settle()
    expect(stream.brief()).toEqual(['idle'])
    // A late update finds no run, and an unrelated Session keeps its own.
    emit(start())
    ctx.emit('compaction/progress', { session, update: own.text('late') })
    await settle()
    expect(stream.frames()).toEqual([])
    const unaffected = follow()
    await settle()
    expect(unaffected.brief()).toEqual(['snapshot preparing'])
    expect(control.summary().fallback).toBe(true)
  })

  it('still reports the end of an earlier compaction before idle', async () => {
    const { ctx, emit, follow, session } = await setup()
    emit(start())
    const slow = follow(undefined, true)
    await slow.next()
    emit(end(), updates('compaction-2').start())
    // An earlier instance of a reloaded Session does not own the running compaction.
    ctx.emit('session/disposed', { id: session.id } as Session)
    ctx.emit('session/disposed', session)
    expect(await slow.next()).toMatchObject({ kind: 'delta', run: { stage: 'done' } })
    expect(await slow.next()).toEqual({ kind: 'idle' })
  })

  it('ends every stream when the plugin unloads', async () => {
    const { service, emit, follow, control } = await setup()
    const stream = follow()
    emit(start(), request(), text('A'))
    await settle()
    emit(text('b'))
    expect(vi.getTimerCount()).toBe(1)
    await service.dispose()
    await settle()
    expect(stream.ended()).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    const { signal } = new AbortController()
    expect(await control.follow(SessionId('compacted'), signal)[Symbol.asyncIterator]().next()).toEqual({ done: true, value: undefined })
  })
})
