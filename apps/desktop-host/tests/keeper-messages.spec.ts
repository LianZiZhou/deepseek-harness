/** The relayed connection between a Host that keeps work and the Hosts that follow it. */
import type { HandedOverTerminal, TerminalTransferSink } from '@deepseek-ai/dsh-api-terminal-controller'
import type { WebTerminalId, WebTerminalInfo } from '@deepseek-ai/dsh-api-terminal-controller/types'
import type { HandedOverJob, JobChunk, JobId, JobOutcome } from '@deepseek-ai/dsh-jobs'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { WorkKeeper } from '../src/kept-work/keeper.ts'
import { KeeperLinks, type KeeperChannel } from '../src/kept-work/keeper-links.ts'
import { followerRequests, keeperRequests, type KeptUnits } from '../src/kept-work/messages.ts'
import { answerRequests, PeerGoneError, RequestPeer, type PeerFrame, type RequestHandlers } from '../src/kept-work/request-peer.ts'

afterEach(() => { vi.useRealTimers() })

const requests = {
  double: { params: z.strictObject({ value: z.number() }), result: z.number() },
  silent: { params: z.strictObject({}), result: z.null() },
} as const

/** Two peers over an in-memory channel that delivers in a later microtask. */
function pair(handlers: Partial<RequestHandlers<typeof requests>> = {}) {
  const frames: PeerFrame[] = []
  const asking: RequestPeer = new RequestPeer((frame) => {
    frames.push(frame)
    queueMicrotask(() => { answering.receive(frame) })
  }, () => Promise.reject(new Error('unused')))
  const answering: RequestPeer = new RequestPeer((frame) => { queueMicrotask(() => { asking.receive(frame) }) }, answerRequests(requests, {
    double: ({ value }) => value * 2, silent: () => new Promise<null>(() => {}), ...handlers,
  }))
  return { asking, frames }
}

describe('RequestPeer', () => {
  it('correlates answers and passes a refusal on with its message', async () => {
    const { asking } = pair({ double: ({ value }) => { if (value < 0) throw new Error('negative'); return value * 2 } })
    await expect(Promise.all([asking.request(requests, 'double', { value: 1 }), asking.request(requests, 'double', { value: 4 })]))
      .resolves.toEqual([2, 8])
    await expect(asking.request(requests, 'double', { value: -1 })).rejects.toThrow('negative')
    await expect(asking.request(requests, 'double', { value: 'one' } as never)).rejects.toThrow()
    await expect(asking.request({ other: requests.silent }, 'other', {})).rejects.toThrow('unknown request "other"')
  })

  it('rejects an answer the other release gives in another form', async () => {
    const { asking } = pair({ double: () => 'two' as never })
    await expect(asking.request(requests, 'double', { value: 1 })).rejects.toThrow()
  })

  it('gives up after the time limit, when it is abandoned, and once it is closed', async () => {
    vi.useFakeTimers()
    const { asking, frames } = pair()
    const late = asking.request(requests, 'silent', {}, 50)
    const timedOut = expect(late).rejects.toThrow(PeerGoneError)
    await vi.advanceTimersByTimeAsync(50)
    await timedOut
    const pending = expect(asking.request(requests, 'silent', {})).rejects.toThrow('replaced')
    asking.abandon(new PeerGoneError('replaced'))
    await pending
    asking.close(new PeerGoneError('ended'))
    const sent = frames.length
    await expect(asking.request(requests, 'double', { value: 1 })).rejects.toThrow('ended')
    expect(frames).toHaveLength(sent)
  })

  it('ignores frames it cannot read and answers nobody waits for', () => {
    const { asking } = pair()
    expect(() => {
      asking.receive({ type: 'surprise' })
      asking.receive(undefined)
      asking.receive({ type: 'result', id: 'nobody', value: 1 })
    }).not.toThrow()
  })
})

const owner = 'session' as SessionId
const jobId = 'bash-1' as JobId

/** A job whose output and end the test decides. */
function keptJob() {
  const chunks: JobChunk[] = []
  const listeners = new Set<() => void>()
  const done = Promise.withResolvers<JobOutcome>()
  let total = 0
  const cancel = vi.fn<HandedOverJob['cancel']>(() => { done.resolve({ status: 'killed' }) })
  const work: HandedOverJob = {
    record: () => ({
      id: jobId, kind: 'bash', label: 'pnpm dev', owner, startedAt: 5,
      output: { chunks, total, cursor: 0, spillPaths: [] },
    }),
    readFrom: from => ({ chunks: chunks.filter(chunk => chunk.at >= from), next: total, lossy: false }),
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    cancel, done: done.promise,
  }
  return { work, cancel, listeners, settle: done.resolve, write: (text: string) => {
    chunks.push({ at: total, text })
    total += text.length
    for (const listener of listeners) listener()
  } }
}

/** A terminal that records what is asked of it. */
function keptTerminal() {
  let sink: TerminalTransferSink | undefined
  const info: WebTerminalInfo = {
    id: 'terminal' as WebTerminalId, title: 'bash', shell: { path: '/bin/bash', name: 'bash', args: [] }, cwd: '/workspace',
    cols: 80, rows: 24, state: 'running', exitCode: null, origin: 'user', control: 'user',
  }
  const terminal = {
    sessionId: owner, id: info.id, pid: 7,
    follow: vi.fn<HandedOverTerminal['follow']>(async (next) => { sink = next; return { info, screen: 'ready' } }),
    unfollow: vi.fn<HandedOverTerminal['unfollow']>(() => { sink = undefined }),
    update: vi.fn<HandedOverTerminal['update']>(),
    write: vi.fn<HandedOverTerminal['write']>(async () => {}),
    resize: vi.fn<HandedOverTerminal['resize']>(async () => {}),
    inspectForeground: async () => undefined,
    inspectActivity: async () => ({ state: 'busy' as const, revision: 2 }),
    signalForeground: async () => 7,
    terminate: vi.fn<HandedOverTerminal['terminate']>(async () => {}),
  } satisfies HandedOverTerminal
  return { terminal, info, output: (data: string) => sink?.output(data), following: () => sink !== undefined }
}

/** A keeper and the Host that currently follows it. */
function keeping() {
  const units: KeptUnits[] = []
  let follower: RequestPeer | undefined
  const keeper = new WorkKeeper((frame) => {
    queueMicrotask(() => { follower?.receive(structuredClone(frame)) })
  }, () => { units.push(keeper.units) })
  return { keeper, units, follow: (handlers: Partial<RequestHandlers<typeof followerRequests>> = {}) => {
    const peer: RequestPeer = new RequestPeer(
      (frame) => { queueMicrotask(() => { if (follower === peer) keeper.receive(structuredClone(frame)) }) },
      answerRequests(followerRequests, {
        'job.changed': () => null, 'job.done': () => null, 'terminal.output': () => null, 'terminal.ended': () => null, ...handlers,
      }),
    )
    follower = peer
    return peer
  } }
}

describe('WorkKeeper', () => {
  it('reports output and the end of a job, then forgets it', async () => {
    const { keeper, units, follow } = keeping()
    const job = keptJob()
    job.write('listening\n')
    keeper.keepJob(job.work, true)
    expect(keeper.units).toMatchObject({
      jobs: [{ child: true, record: { id: jobId, output: { chunks: [], total: 10, cursor: 10 } } }], terminals: [],
    })

    const reported: string[] = []
    const ended: JobOutcome[] = []
    const host = follow({
      'job.changed': ({ chunks }) => { reported.push(...chunks.map(chunk => chunk.text)); return null },
      'job.done': ({ outcome }) => { ended.push(outcome); return null },
    })
    await expect(host.request(keeperRequests, 'job.follow', { id: jobId })).resolves.toMatchObject({
      output: { total: 10, chunks: [{ text: 'listening\n' }] },
    })
    job.write('GET /\n')
    job.settle({ status: 'completed', exitCode: 0 })
    await keeper.finished
    expect(reported).toEqual(['GET /\n'])
    expect(ended).toEqual([{ status: 'completed', exitCode: 0 }])
    expect(units.at(-1)?.jobs).toEqual([])
    expect(job.listeners.size).toBe(0)
  })

  it('hands a released job to the next Host with what the model has read and a requested stop', async () => {
    const { keeper, units, follow } = keeping()
    const job = keptJob()
    job.write('one\n')
    keeper.keepJob(job.work, false)
    const first = follow()
    await first.request(keeperRequests, 'job.follow', { id: jobId })
    await first.request(keeperRequests, 'job.release', { id: jobId, cursor: 4, stopping: { reason: 'wrong port' } })
    expect(units).toHaveLength(1)
    await expect.poll(() => job.listeners.size).toBe(0)

    const second = follow()
    await second.request(keeperRequests, 'list', {})
    await expect(second.request(keeperRequests, 'job.follow', { id: jobId })).resolves.toMatchObject({
      stopping: { reason: 'wrong port' }, output: { cursor: 4, total: 4 },
    })
    await second.request(keeperRequests, 'job.cancel', { id: jobId, reason: 'enough' })
    expect(job.cancel).toHaveBeenCalledExactlyOnceWith('enough')
    await keeper.finished
  })

  it('stops reporting to a Host once another one takes its place', async () => {
    const { keeper, follow } = keeping()
    const job = keptJob()
    const shell = keptTerminal()
    keeper.keepJob(job.work, false)
    keeper.keepTerminal(shell.terminal)
    const first = follow({ 'job.changed': () => new Promise<null>(() => {}) })
    await first.request(keeperRequests, 'job.follow', { id: jobId })
    await first.request(keeperRequests, 'terminal.follow', { sessionId: owner, id: shell.info.id })
    job.write('unanswered\n')

    const seen: string[] = []
    let following = false
    const second = follow({ 'job.changed': ({ chunks }) => {
      if (!following) throw new Error('not followed here')
      seen.push(...chunks.map(chunk => chunk.text))
      return null
    } })
    await expect(second.request(keeperRequests, 'list', {})).resolves.toMatchObject({
      jobs: [{ record: { id: jobId } }], terminals: [{ sessionId: owner, id: shell.info.id }],
    })
    expect(shell.following()).toBe(false)
    following = true
    const record = await second.request(keeperRequests, 'job.follow', { id: jobId })
    expect(record.output.chunks.map(chunk => chunk.text)).toEqual(['unanswered\n'])
    job.write('next\n')
    await expect.poll(() => seen).toEqual(['next\n'])
    await keeper.end()
  })

  it('passes terminal requests on and holds output back while the Host applies it', async () => {
    const { keeper, follow } = keeping()
    const { terminal, info, output } = keptTerminal()
    keeper.keepTerminal(terminal)
    const key = { sessionId: owner, id: info.id }
    const apply = Promise.withResolvers<null>()
    const host = follow({ 'terminal.output': () => apply.promise })
    await expect(host.request(keeperRequests, 'terminal.follow', key)).resolves.toEqual({ pid: 7, record: { info, screen: 'ready' } })
    await host.request(keeperRequests, 'terminal.write', { ...key, data: 'ls\r' })
    await host.request(keeperRequests, 'terminal.resize', { ...key, cols: 100, rows: 30 })
    expect(terminal.write).toHaveBeenCalledWith('ls\r')
    expect(terminal.resize).toHaveBeenCalledWith(100, 30)
    await expect(host.request(keeperRequests, 'terminal.foreground', key)).resolves.toBeNull()
    await expect(host.request(keeperRequests, 'terminal.activity', key)).resolves.toEqual({ state: 'busy', revision: 2 })
    await expect(host.request(keeperRequests, 'terminal.signal', { ...key, signal: 'SIGINT' })).resolves.toBe(7)

    expect(output('short')).toBeUndefined()
    let accepted = false
    const held = output('x'.repeat(256 * 1024))!.then(() => { accepted = true })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(accepted).toBe(false)
    apply.resolve(null)
    await held

    await host.request(keeperRequests, 'terminal.release', { ...key, info: { ...info, title: 'server' } })
    expect(terminal.unfollow).toHaveBeenCalled()
    expect(terminal.update).toHaveBeenCalledWith(expect.objectContaining({ title: 'server' }))
    await host.request(keeperRequests, 'terminal.terminate', key)
    await keeper.finished
    await expect(host.request(keeperRequests, 'terminal.write', { ...key, data: 'q' })).rejects.toThrow('not kept here')
  })

  it('ends everything when the application quits, and only one unit when that cannot be continued', async () => {
    const { keeper, follow } = keeping()
    const job = keptJob()
    const { terminal } = keptTerminal()
    keeper.keepJob(job.work, false)
    keeper.keepTerminal(terminal)
    await follow().request(keeperRequests, 'job.drop', { id: jobId })
    expect(job.cancel).toHaveBeenCalledOnce()
    expect(keeper.empty).toBe(false)
    expect(terminal.terminate).not.toHaveBeenCalled()
    await keeper.end()
    expect(terminal.terminate).toHaveBeenCalledOnce()
    expect(keeper.empty).toBe(true)
    await keeper.finished
  })
})

describe('KeeperLinks', () => {
  /** A parent connection whose writes the test completes. */
  function channel() {
    const listeners: ((message: unknown) => void)[] = []
    const written: (() => void)[] = []
    const sent: unknown[] = []
    const connection = {
      connected: true as boolean,
      send: (message, callback) => { sent.push(message); written.push(() => { callback(null) }); return true },
      on: (_event, listener) => listeners.push(listener),
    } satisfies KeeperChannel
    return { connection, sent, written, receive: (message: unknown) => { for (const listener of listeners) listener(message) } }
  }

  it('routes frames by keeper, and frames without one to this keeper', () => {
    const { connection, sent, receive } = channel()
    const links = new KeeperLinks(connection)
    receive({ type: 'keepers', keepers: [{ keeper: 3, units: { any: 1 }, lost: false }] })
    receive({ type: 'unrelated' })
    expect(links.keepers).toEqual([{ keeper: 3, units: { any: 1 }, lost: false }])

    const end = { receive: vi.fn<(frame: unknown) => void>(), gone: vi.fn<() => void>() }
    const toKeeper = links.connect(3, end)
    const served = vi.fn<(frame: unknown) => void>()
    const toFollower = links.serve(served)
    receive({ type: 'keeper-frame', keeper: 3, frame: 'a' })
    receive({ type: 'keeper-frame', keeper: 4, frame: 'b' })
    receive({ type: 'keeper-frame', frame: 'c' })
    receive({ type: 'keeper-gone', keeper: 3 })
    expect(end.receive.mock.calls).toEqual([['a']])
    expect(served.mock.calls).toEqual([['c']])
    expect(end.gone).toHaveBeenCalledOnce()

    const frame: PeerFrame = { type: 'result', id: '1', value: null }
    toKeeper(frame)
    toFollower(frame)
    links.report({ version: 1 })
    expect(sent).toEqual([
      { type: 'keeper-frame', keeper: 3, frame }, { type: 'keeper-frame', frame }, { type: 'keeper-units', units: { version: 1 } },
    ])
  })

  it('is idle once every queued message was written, and sends nothing without a parent', async () => {
    const { connection, sent, written } = channel()
    const links = new KeeperLinks(connection)
    links.report({})
    links.report({})
    let idle = false
    const waiting = links.idle.then(() => { idle = true })
    written[0]!()
    await Promise.resolve()
    expect(idle).toBe(false)
    written[1]!()
    await waiting
    connection.connected = false
    links.report({})
    expect(sent).toHaveLength(2)
  })
})
