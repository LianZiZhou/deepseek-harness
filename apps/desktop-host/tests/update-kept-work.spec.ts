/**
 * Background commands and sidebar terminals across a Host update, with real processes. The keeper of the replaced Host
 * and the following Host exchange structured clones through a relay that stands in for Electron Main.
 */
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { TerminalInput, WebTerminalId } from '@deepseek-ai/dsh-api-terminal-controller/types'
import type { JobView } from '@deepseek-ai/dsh-jobs'
import type { PeerId, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { inputChannel } from '../../../packages/api/terminal-controller/tests/input.ts'
import { textResponse, toolCallResponse } from '../../../packages/core/agent-loop/tests/mock-adapter.ts'
import { KeeperLinks, type KeeperChannel } from '../src/kept-work/keeper-links.ts'
import { WorkKeeper } from '../src/kept-work/keeper.ts'
import type { PeerFrame } from '../src/kept-work/request-peer.ts'
import type { DesktopKeeperMessage } from '../src/types.ts'
import { boot, conversation, installation, NOTHING, say, SESSION, settledAgent, type Host, type Script } from './update-host.ts'

const TERMINAL = 'terminal-1' as WebTerminalId

/** The IPC end of one Host process, relayed by {@link Relay}. */
class Channel extends EventEmitter implements KeeperChannel {
  connected = true
  constructor(private readonly deliver: (message: DesktopKeeperMessage) => void) { super() }
  send(message: DesktopKeeperMessage, callback: (error: Error | null) => void): boolean {
    this.deliver(structuredClone(message))
    callback(null)
    return true
  }
}

/** Stands in for Electron Main: starts Hosts one after another and relays frames between the current one and the keepers. */
class Relay {
  private current: Channel | undefined
  private readonly kept = new Map<number, { channel: Channel; keeper: WorkKeeper; lost: boolean; units: unknown }>()
  private next = 1
  private held: (() => void)[] | undefined
  /** Requests of the keepers that were relayed to a Host, by operation. */
  readonly reports: string[] = []

  constructor(private readonly root: string) {}

  /**
   * Delay everything the current Host sends to the keepers.
   * @returns delivers the delayed messages in order and ends the delay.
   */
  delay(): () => void {
    const held = this.held = []
    return () => {
      this.held = undefined
      for (const deliver of held as (() => void)[]) setImmediate(deliver)
    }
  }

  /** Processes still kept, by the number of units each holds. */
  get keepers(): number[] {
    return [...this.kept.values()].filter(({ lost, keeper }) => !lost && !keeper.empty)
      .map(({ keeper: { units } }) => units.jobs.length + units.terminals.length)
  }

  async start(script: Script, options: { subagents?: boolean } = {}): Promise<Host & { replace(): Promise<void> }> {
    const id = this.next++
    const channel: Channel = new Channel((message) => {
      if (message.type !== 'keeper-frame') return
      if (channel === this.current) {
        const deliver = () => { this.kept.get(message.keeper!)?.channel.emit('message', { type: 'keeper-frame', frame: message.frame }) }
        if (this.held === undefined) setImmediate(deliver)
        else this.held.push(deliver)
        return
      }
      const { frame } = message as { frame: PeerFrame }
      if (frame.type === 'request') this.reports.push(frame.method)
      setImmediate(() => this.current?.emit('message', { type: 'keeper-frame', keeper: id, frame }))
    })
    const links = new KeeperLinks(channel)
    channel.emit('message', { type: 'keepers', keepers: [...this.kept].map(([keeper, { units, lost }]) => ({ keeper, units, lost })) })
    this.current = channel
    const host = await boot(this.root, script, { ...options, processes: true, links })
    return {
      ...host,
      /** Stop this Host the way an update does, leaving its processes with a keeper. */
      replace: async () => {
        const kept: WorkKeeper = new WorkKeeper(links.serve((frame) => { kept.receive(frame) }))
        onTestFinished(() => kept.end())
        await host.adopted!.handOver(kept)
        await host.stop()
        this.current = undefined
        if (!kept.empty) this.kept.set(id, { channel, keeper: kept, lost: false, units: structuredClone(kept.units) })
      },
    }
  }

  /** End every keeper process at once, as a crash does. */
  async crash(): Promise<void> {
    for (const [id, entry] of this.kept) {
      entry.channel.connected = false
      entry.lost = true
      this.current?.emit('message', { type: 'keeper-gone', keeper: id })
      await entry.keeper.end()
    }
  }
}

/** A command that prints one numbered line for every file the test creates, and ends after `count` of them. */
function ticker(directory: string, count: number): string {
  return `for i in $(seq 1 ${count}); do while [ ! -e ${directory}/tick-$i ]; do sleep 0.02; done; echo "line $i"; done`
}
const tick = (directory: string, index: number): Promise<void> => writeFile(join(directory, `tick-${index}`), '')

/** Start a background command from a turn and wait until the turn ends. */
async function startCommand(host: Host, command: string): Promise<JobView> {
  const agent = await host.create()
  agent.followup(say('Start the command'))
  await vi.waitFor(() => { expect(host.ctx.jobs.list(SESSION)).toHaveLength(1) })
  await agent.whenIdle()
  const job = host.ctx.jobs.list(SESSION)[0]!
  expect(job).toMatchObject({ label: command, status: 'running' })
  return job
}

const startsBackground = (command: string): Script => [
  toolCallResponse('call-1', 'bash', { command, run_in_background: true }), textResponse('Started.'),
]

const output = (host: Host, job: JobView): string =>
  host.ctx.jobs.readAt(job.id, 0, SESSION).chunks.map(chunk => chunk.text).join('')

describe('background commands across a Host update', () => {
  it('continues a command under its id, and tells the model once it ends', async () => {
    const root = await installation()
    const command = ticker(root, 4)
    const relay = new Relay(root)
    const first = await relay.start(startsBackground(command))
    const job = await startCommand(first, command)
    await tick(root, 1)
    await vi.waitFor(() => { expect(output(first, job)).toBe('line 1\n') })
    expect(first.ctx.jobs.read(job.id, SESSION).chunks.map(chunk => chunk.text)).toEqual(['line 1\n'])
    expect(await first.control('inspect')).toEqual({ ...NOTHING, tasks: 1 })

    await first.replace()
    // No Host runs; the command goes on.
    await tick(root, 2)
    const second = await relay.start([textResponse('It finished.')])
    expect(second.ctx.jobs.list(SESSION)).toEqual([])
    await second.control('resume')
    expect(second.ctx.jobs.get(job.id, SESSION)).toMatchObject({ id: job.id, label: command, status: 'running', startedAt: job.startedAt })
    await tick(root, 3)
    await vi.waitFor(() => { expect(output(second, job)).toBe('line 1\nline 2\nline 3\n') })
    // The model already read the first line in the previous process.
    expect(second.ctx.jobs.read(job.id, SESSION).chunks.map(chunk => chunk.text).join('')).toBe('line 2\nline 3\n')
    expect(await second.control('inspect')).toEqual({ ...NOTHING, tasks: 1 })

    await tick(root, 4)
    await vi.waitFor(() => { expect(second.adapter.requests).toHaveLength(1) })
    expect(JSON.stringify(conversation(second.adapter.requests[0]).at(-1))).toContain(job.id)
    const agent = await settledAgent(second)
    expect(second.ctx.jobs.get(job.id, SESSION)).toMatchObject({ status: 'completed', exitCode: 0 })
    const recorded = agent.session.snapshotEvents().filter(event => event.type === 'job/registered' || event.type === 'job/settled')
    expect(recorded.map(event => [event.type, event.data.jobId])).toEqual([['job/registered', job.id], ['job/settled', job.id]])
    await vi.waitFor(() => { expect(relay.keepers).toEqual([]) })
  })

  it('returns a command to its first keeper when a second update follows', async () => {
    const root = await installation()
    const command = ticker(root, 3)
    const relay = new Relay(root)
    const first = await relay.start(startsBackground(command))
    const job = await startCommand(first, command)
    await first.replace()
    const second = await relay.start([])
    await second.control('resume')
    await tick(root, 1)
    await vi.waitFor(() => { expect(output(second, job)).toBe('line 1\n') })
    second.ctx.jobs.read(job.id, SESSION)

    await second.replace()
    expect(relay.keepers).toEqual([1])
    const third = await relay.start([textResponse('Stopped.')])
    await third.control('resume')
    await tick(root, 2)
    await vi.waitFor(() => { expect(output(third, job)).toBe('line 1\nline 2\n') })
    expect(third.ctx.jobs.read(job.id, SESSION).chunks.map(chunk => chunk.text).join('')).toBe('line 2\n')

    expect(third.ctx.jobs.kill(job.id, SESSION, 'no longer needed')).toBe('requested')
    await vi.waitFor(() => { expect(third.ctx.jobs.get(job.id, SESSION).status).toBe('killed') })
    expect(third.ctx.jobs.get(job.id, SESSION).detail).toBe('signal: SIGTERM; no longer needed')
    await vi.waitFor(() => { expect(relay.keepers).toEqual([]) })
  })

  it('tells the next Host about a command that ended after the current one had returned it', async () => {
    const root = await installation()
    // Without output, the end is the only thing the keeper has to report.
    const command = `while [ ! -e ${root}/tick-1 ]; do sleep 0.02; done`
    const relay = new Relay(root)
    const first = await relay.start(startsBackground(command))
    const job = await startCommand(first, command)
    await first.replace()
    const second = await relay.start([])
    await second.control('resume')

    const deliver = relay.delay()
    const replaced = second.replace()
    await tick(root, 1)
    await vi.waitFor(() => { expect(relay.reports).toContain('job.done') })
    deliver()
    await replaced
    expect(relay.keepers).toEqual([1])
    const third = await relay.start([textResponse('It finished.')])
    await third.control('resume')
    await vi.waitFor(() => { expect(third.adapter.requests).toHaveLength(1) })
    await settledAgent(third)
    expect(third.ctx.jobs.get(job.id, SESSION)).toMatchObject({ status: 'completed', exitCode: 0 })
  })

  it('reports a command as failed when its keeper is gone', async () => {
    const root = await installation()
    const command = ticker(root, 2)
    const relay = new Relay(root)
    const first = await relay.start(startsBackground(command))
    const job = await startCommand(first, command)
    await first.replace()
    await relay.crash()
    const second = await relay.start([textResponse('It was lost.')])
    await second.control('resume')
    await vi.waitFor(() => { expect(second.ctx.jobs.get(job.id, SESSION).status).toBe('failed') })
    await vi.waitFor(() => { expect(second.adapter.requests).toHaveLength(1) })
    await settledAgent(second)
  })
})

describe('sidebar terminals across a Host update', () => {
  it('keeps the shell, its variables and its screen', async () => {
    const root = await installation()
    const relay = new Relay(root)
    const first = await relay.start([textResponse('Ready.')])
    const agent = await first.create()
    // An empty Session is not stored.
    agent.followup(say('Get ready'))
    await vi.waitFor(() => { expect(first.adapter.requests).toHaveLength(1) })
    await agent.whenIdle()
    await first.ctx.terminalController.create(agent, { id: TERMINAL, cols: 100, rows: 30 }, new AbortController().signal)
    const typed = await attached(first, 'export KEPT=yes; echo before-$KEPT\n')
    await vi.waitFor(() => { expect(typed.text()).toContain('before-yes') })
    first.ctx.terminalController.rename(agent, TERMINAL, 'Release shell')
    expect(await first.control('inspect')).toEqual({ ...NOTHING, terminals: true })

    await first.replace()
    const second = await relay.start([])
    // Listed before any Session is live, so a window finds it as soon as it loads.
    expect(second.ctx.terminalController.list(SESSION)).toMatchObject([{ id: TERMINAL, title: 'Release shell', state: 'running', cols: 100, rows: 30 }])
    const resolved = await second.ctx.sessionController.resolveAgent(SESSION)
    if ('error' in resolved) throw resolved.error
    const after = await attached(second, 'echo after-$KEPT; echo $$ > pid\n')
    expect(after.text()).toContain('before-yes')
    await vi.waitFor(() => { expect(after.text()).toContain('after-yes') })
    expect(await second.control('inspect')).toEqual({ ...NOTHING, terminals: true })
    await vi.waitFor(() => { expect(existsSync(join(root, 'workspace', 'pid'))).toBe(true) })
    const pid = Number(await vi.waitFor(async () => {
      const text = await readFile(join(root, 'workspace', 'pid'), 'utf8')
      expect(text).not.toBe('')
      return text
    }))

    await second.replace()
    expect(relay.keepers).toEqual([1])
    const third = await relay.start([])
    const live = await third.ctx.sessionController.resolveAgent(SESSION)
    if ('error' in live) throw live.error
    expect((await attached(third, '')).text()).toContain('after-yes')
    await third.ctx.terminalController.close(live.agent, TERMINAL)
    expect(() => process.kill(pid, 0)).toThrow()
    await vi.waitFor(() => { expect(relay.keepers).toEqual([]) })
  })
})

/** Attach to the terminal, type, and collect the screen and everything printed afterwards. */
async function attached(host: Host, data: string): Promise<{ text(): string }> {
  const agent = host.ctx.agents.get(SESSION)!
  const abort = new AbortController()
  onTestFinished(() => { abort.abort() })
  const input = inputChannel<TerminalInput>()
  const invocation: RemoteInvocation = {
    request: { namespace: 'terminal', method: 'attach', args: {} }, service: 'terminalController', signal: abort.signal,
    peer: { id: 'window' as PeerId, ctx: agent.ctx, principal: { kind: 'owner' }, interactions: 'answer', signal: abort.signal, dispose: async () => {} },
    uplink: <In>() => input.source as AsyncIterable<unknown> as AsyncIterable<In>,
    uplinkWindow: undefined,
  }
  const frames = host.ctx.extend({ invocation }).terminalController.attach(agent, TERMINAL, abort.signal)[Symbol.asyncIterator]()
  const opening = await frames.next()
  if (opening.done === true || opening.value.type !== 'snapshot') throw new Error('the terminal sent no screen')
  let text = opening.value.screen
  void (async () => {
    for (let next = await frames.next(); next.done !== true; next = await frames.next()) {
      if (next.value.type === 'output') text += next.value.data
    }
  })()
  if (data.length > 0) input.push({ type: 'write', sequence: 1, data })
  return { text: () => text }
}
