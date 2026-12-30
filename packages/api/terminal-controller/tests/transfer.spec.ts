/** Handing user terminals from one controller to another without ending their shells. */
import { PassThrough } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SubprocessTerminalHandle } from '@deepseek-ai/dsh-subprocess'
import type { PeerId, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  TerminalController, type Config, type HandedOverTerminal, type TerminalTransferSink,
} from '../src/index.ts'
import type { TerminalFrame, TerminalInput, WebTerminalId, WebTerminalInfo } from '../src/types.ts'
import { inputChannel } from './input.ts'

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

const config: Config = {
  shellCandidates: ['bash'], shell: { path: '/bin/bash', name: 'bash', args: ['-i'] }, maxTerminals: 4, maxAgentTerminals: 2,
  maxCols: 200, maxRows: 100, scrollback: 100, maxBufferedBytes: 100_000, maxInputBytes: 1000, disposeGraceMs: 100,
  unattendedTimeoutMs: 7_200_000, activityPollIntervalMs: 30_000, cleanupRetryMs: 60_000,
}
const sessionId = 'session' as SessionId
const first = 'first' as WebTerminalId
const signal = (): AbortSignal => new AbortController().signal

/** A shell whose output and end the test decides. */
function shell(pid: number, outlives = true) {
  const output = new PassThrough()
  const done = Promise.withResolvers<{ exitCode: number; signal: null }>()
  const handle = {
    pid, output, done: done.promise,
    write: vi.fn<SubprocessTerminalHandle['write']>(async () => {}),
    resize: vi.fn<SubprocessTerminalHandle['resize']>(async () => {}),
    inspectActivity: vi.fn<SubprocessTerminalHandle['inspectActivity']>(async () => ({ state: 'unknown', revision: 0 })),
    inspectForeground: vi.fn<SubprocessTerminalHandle['inspectForeground']>(async () => undefined),
    signalForeground: vi.fn<SubprocessTerminalHandle['signalForeground']>(async () => pid),
    terminate: vi.fn<SubprocessTerminalHandle['terminate']>(async () => {
      output.end()
      done.resolve({ exitCode: 0, signal: null })
    }),
    ...outlives ? { outliveProvider: vi.fn<() => void>() } : {},
  } satisfies SubprocessTerminalHandle
  return { handle, output, exit: (exitCode: number) => { output.end(); done.resolve({ exitCode, signal: null }) } }
}

/** One Host process: a controller and the Agent of one Session. */
function host(...shells: SubprocessTerminalHandle[]) {
  const ctx = new Context()
  contexts.push(ctx)
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'danger-full-access', workspaceRoot: '/workspace' }) } as never)
  ctx.provide('workingDirectory', { get: () => '/workspace', ensure: async () => '/workspace' } as never)
  ctx.provide('subprocess', {
    terminalEnvironment: async () => ({ platform: 'posix', defaultShell: '/bin/bash' }),
    resolveExecutable: async (path: string) => path,
    spawnTerminal: async () => shells.shift(),
  } as never)
  const controller = new TerminalController(ctx, config)
  const agent = { id: sessionId, ctx, session: { id: sessionId, header: { cwd: '/workspace' } } } as Partial<Agent> as Agent
  return { ctx, controller, agent }
}

/** Sink that records what a handed-over terminal forwards. */
function recorder() {
  const output: string[] = []
  const ended: WebTerminalInfo[] = []
  const sink: TerminalTransferSink = {
    output: (data) => { output.push(data); return undefined },
    ended: (info) => { ended.push(info) },
  }
  return { sink, output, ended }
}

async function handOverFirst(source: ReturnType<typeof host>): Promise<HandedOverTerminal> {
  await source.controller.create(source.agent, { id: first, cols: 80, rows: 24 }, signal())
  const [taken] = source.controller.handOver()
  if (taken === undefined) throw new Error('No terminal was handed over')
  return taken
}

/** Read the screen a newly opened window receives. */
async function snapshot(agent: Agent, id: WebTerminalId): Promise<Extract<TerminalFrame, { type: 'snapshot' }>> {
  const abort = new AbortController()
  const input = inputChannel<TerminalInput>().source
  const invocation: RemoteInvocation = {
    request: { namespace: 'terminal', method: 'attach', args: {} }, service: 'terminalController', signal: abort.signal,
    peer: {
      id: 'test-peer' as PeerId, ctx: agent.ctx, principal: { kind: 'owner' }, interactions: 'answer', signal: abort.signal,
      dispose: async () => {},
    },
    uplink: <In>() => input as AsyncIterable<In>,
    uplinkWindow: undefined,
  }
  const frames = agent.ctx.extend({ invocation }).terminalController.attach(agent, id, abort.signal)[Symbol.asyncIterator]()
  const next = await frames.next()
  abort.abort()
  await frames.return?.()
  if (next.done === true || next.value.type !== 'snapshot') throw new Error('The stream did not start with a snapshot')
  return next.value
}

describe('TerminalController.handOver', () => {
  it('keeps the shell running after its controller and Session are disposed', async () => {
    const work = shell(41)
    const source = host(work.handle)
    await source.controller.create(source.agent, { id: first, cols: 80, rows: 24 }, signal())
    expect(source.controller.running).toBe(true)
    expect([...source.controller.transferable()]).toEqual([41])

    const [taken] = source.controller.handOver()
    expect(taken).toMatchObject({ sessionId, id: first, pid: 41 })
    expect(source.controller.list(sessionId)).toEqual([])
    expect(source.controller.running).toBe(false)
    await source.ctx.fiber.dispose()
    expect(work.handle.outliveProvider).toHaveBeenCalledOnce()
    expect(work.handle.terminate).not.toHaveBeenCalled()

    await taken!.write('ls\r')
    await taken!.resize(100, 30)
    expect(work.handle.write).toHaveBeenCalledWith('ls\r')
    expect(work.handle.resize).toHaveBeenCalledWith(100, 30)
    await taken!.terminate()
    expect(work.handle.terminate).toHaveBeenCalledOnce()
  })

  it('leaves terminals an Agent still controls and shells that end with their provider', async () => {
    const agentShell = shell(51)
    const boundShell = shell(52, false)
    const { ctx, controller, agent } = host(agentShell.handle, boundShell.handle)
    ctx.provide('sandbox', { confine: async (argv: readonly string[]) => ({ argv }) } as never)
    const controlled = await controller.openForAgent(agent, {
      title: 'server', cols: 80, rows: 24, policy: { mode: 'danger-full-access', workspaceRoot: '/workspace' }, preferredShells: [],
    }, signal())
    await controller.create(agent, { id: first, cols: 80, rows: 24 }, signal())
    expect(controller.handOver()).toEqual([])
    expect(controller.running).toBe(true)

    controlled.release()
    expect([...controller.transferable()]).toEqual([51])
    const [taken] = controller.handOver()
    expect(controller.list(sessionId).map(terminal => terminal.id)).toEqual([first])
    await taken!.terminate()
  })

  it('forwards output after the captured screen once, and stops when nobody follows', async () => {
    const work = shell(41)
    const source = host(work.handle)
    await source.controller.create(source.agent, { id: first, cols: 80, rows: 24 }, signal())
    work.output.write('before\r\n')
    await expect.poll(async () => (await snapshot(source.agent, first)).screen).toContain('before')
    const [taken] = source.controller.handOver()

    const one = recorder()
    const record = await taken!.follow(one.sink)
    expect(record).toMatchObject({ info: { id: first, state: 'running', cols: 80, rows: 24 } })
    expect(record.screen).toContain('before')
    work.output.write('during\r\n')
    await expect.poll(() => one.output.join('')).toBe('during\r\n')

    taken!.unfollow()
    work.output.write('unseen\r\n')
    const two = recorder()
    const resumed = await taken!.follow(two.sink)
    expect(resumed.screen).toContain('during')
    await expect.poll(() => resumed.screen + two.output.join('')).toMatch(/^(?:(?!unseen)[\s\S])*unseen(?:(?!unseen)[\s\S])*$/u)
    expect(one.output.join('')).toBe('during\r\n')

    taken!.update({ title: 'renamed', control: 'user' })
    work.exit(3)
    await expect.poll(() => two.ended).toMatchObject([{ title: 'renamed', state: 'exited', exitCode: 3 }])
    expect(one.ended).toEqual([])
    await taken!.terminate()
  })

  it('waits for the receiver before it takes more output, while input still passes', async () => {
    const work = shell(41)
    const taken = await handOverFirst(host(work.handle))
    const accept = Promise.withResolvers<undefined>()
    const output: string[] = []
    await taken.follow({
      output: (data) => { output.push(data); return output.length === 1 ? accept.promise : undefined },
      ended: () => {},
    })
    work.output.write('one')
    await expect.poll(() => output).toEqual(['one'])
    work.output.write('two')
    await taken.write('q')
    expect(work.handle.write).toHaveBeenCalledWith('q')
    expect(output).toEqual(['one'])
    accept.resolve(undefined)
    await expect.poll(() => output).toEqual(['one', 'two'])
    await taken.terminate()
  })
})

describe('TerminalController.adopt', () => {
  const info: WebTerminalInfo = {
    id: first, title: 'dev server', shell: { path: '/bin/bash', name: 'bash', args: ['-i'] }, cwd: '/workspace', cols: 90, rows: 20,
    state: 'running', exitCode: null, origin: 'user', control: 'user',
  }

  it('shows the captured screen under the same id and continues it with new output', async () => {
    const work = shell(41)
    const { controller, agent } = host()
    controller.adopt(sessionId, { info, screen: 'ready on port 3000\r\n' }, work.handle)
    expect(controller.running).toBe(true)
    expect(controller.list(sessionId)).toEqual([info])
    work.output.write('GET /\r\n')
    await expect.poll(async () => (await snapshot(agent, first)).screen).toContain('GET /')
    expect((await snapshot(agent, first)).screen).toContain('ready on port 3000')
    expect(() => { controller.adopt(sessionId, { info, screen: '' }, shell(42).handle) }).toThrow('already exists')
    await controller.close(agent, first)
    expect(work.handle.terminate).toHaveBeenCalledOnce()
  })

  it('ends the shell with the Agent that its Session gets later', async () => {
    const work = shell(41)
    const { ctx, controller } = host()
    controller.adopt(sessionId, { info, screen: '' }, work.handle)
    const fiber = ctx.plugin(() => {})
    const agent = { id: sessionId, ctx: fiber.ctx, session: { id: sessionId, header: {} } } as Partial<Agent> as Agent
    ctx.emit('agent/created', { agent } as never)
    expect(work.handle.terminate).not.toHaveBeenCalled()
    await fiber.dispose()
    expect(work.handle.terminate).toHaveBeenCalledOnce()
    expect(controller.list(sessionId)).toEqual([])
  })
})
