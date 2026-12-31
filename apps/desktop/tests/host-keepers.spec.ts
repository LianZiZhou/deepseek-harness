import { readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { DesktopHostKeepers } from '../src/host-keepers.ts'
import type { DesktopHostChild } from '../src/host-process.ts'
import { KeeperRecords } from '../src/keeper-bridge.ts'
import { privateKeeperDirectory } from './fixtures/keeper-directory.ts'

/** One Host process as Main sees it. */
class FakeHost {
  readonly sent: unknown[] = []
  readonly signals: unknown[] = []
  readonly exit = Promise.withResolvers<undefined>()
  stopping = false
  connected = true
  receive: (message: unknown) => boolean
  readonly child: DesktopHostChild

  constructor(private readonly keepers: DesktopHostKeepers) {
    const isConnected = (): boolean => this.connected
    this.child = {
      get connected() { return isConnected() },
      send: (message, callback) => { this.sent.push(message); callback?.(null); return true },
      kill: (signal) => { this.signals.push(signal); return true },
    }
    this.receive = keepers.channel.attach(this.child, { fail: () => {}, stopping: () => this.stopping })
  }

  /** Stop the application but stay behind with some work. */
  keep(units: unknown, independent = false): this {
    this.stopping = true
    this.keepers.keep({ child: this.child, exited: this.exit.promise }, units, independent)
    return this
  }

  async end(): Promise<void> {
    this.connected = false
    this.exit.resolve(undefined)
    await vi.advanceTimersByTimeAsync(0)
  }

  /** Messages since the last call. */
  take(): unknown[] { return this.sent.splice(0) }
}

let keepers: DesktopHostKeepers

beforeEach(() => { vi.useFakeTimers(); keepers = new DesktopHostKeepers() })
afterEach(() => { vi.useRealTimers() })

describe('Host processes kept across restarts', () => {
  it('announces nothing to the first Host and leaves other messages to the shell', () => {
    const host = new FakeHost(keepers)
    expect(host.sent).toEqual([])
    expect(host.receive({ type: 'ready', url: 'http://127.0.0.1:1/' })).toBe(false)
  })

  it('relays unread frames between the current Host and each keeper', () => {
    const first = new FakeHost(keepers).keep('first units')
    const second = new FakeHost(keepers)
    expect(second.take()).toEqual([{ type: 'keepers', keepers: [{ keeper: 1, units: 'first units', lost: false }] }])
    expect(second.receive({ type: 'keeper-frame', keeper: 1, frame: { later: 'version' } })).toBe(true)
    expect(first.take()).toEqual([{ type: 'keeper-frame', frame: { later: 'version' } }])
    expect(first.receive({ type: 'keeper-frame', frame: ['answer'] })).toBe(true)
    expect(second.take()).toEqual([{ type: 'keeper-frame', keeper: 1, frame: ['answer'] }])

    second.keep('second units')
    // Without a current Host there is nobody to follow the keepers.
    first.receive({ type: 'keeper-frame', frame: 'unheard' })
    first.receive({ type: 'keeper-units', units: 'fewer units' })
    const third = new FakeHost(keepers)
    expect(third.take()).toEqual([{ type: 'keepers', keepers: [
      { keeper: 1, units: 'fewer units', lost: false }, { keeper: 2, units: 'second units', lost: false },
    ] }])
    third.receive({ type: 'keeper-frame', keeper: 2, frame: 'to the second' })
    third.receive({ type: 'keeper-frame', keeper: 9, frame: 'to nobody' })
    expect([first.take(), second.take()]).toEqual([[], [{ type: 'keeper-frame', frame: 'to the second' }]])
  })

  it('tells the current Host about an ended keeper and forgets it', async () => {
    const first = new FakeHost(keepers).keep('units')
    const second = new FakeHost(keepers)
    second.take()
    await first.end()
    expect(second.take()).toEqual([{ type: 'keeper-gone', keeper: 1 }])
    second.receive({ type: 'keeper-frame', keeper: 1, frame: 'late' })
    expect(first.take()).toEqual([])
    second.stopping = true
    expect(new FakeHost(keepers).sent).toEqual([])
  })

  it('announces a keeper that ended while no Host followed it once, as lost', async () => {
    const first = new FakeHost(keepers).keep('units')
    await first.end()
    expect(new FakeHost(keepers).take()).toEqual([{ type: 'keepers', keepers: [{ keeper: 1, units: 'units', lost: true }] }])
    expect(new FakeHost(keepers).take()).toEqual([])
  })

  it('reports a keeper that ends while its Host is stopping to the next one', async () => {
    const first = new FakeHost(keepers).keep('units')
    const second = new FakeHost(keepers)
    second.take()
    second.stopping = true
    await first.end()
    expect(second.take()).toEqual([{ type: 'keeper-gone', keeper: 1 }])
    expect(new FakeHost(keepers).take()).toEqual([{ type: 'keepers', keepers: [{ keeper: 1, units: 'units', lost: true }] }])
  })

  it('asks every keeper to end and forces one that does not', async () => {
    const [polite, stubborn] = [new FakeHost(keepers).keep('a'), new FakeHost(keepers).keep('b')]
    const stopped = keepers.stop()
    expect(polite.sent.at(-1)).toEqual({ type: 'shutdown' })
    expect(stubborn.sent.at(-1)).toEqual({ type: 'shutdown' })
    await polite.end()
    await vi.advanceTimersByTimeAsync(10_000)
    expect([polite.signals, stubborn.signals]).toEqual([[], ['SIGTERM']])
    await stubborn.end()
    await stopped
    expect(new FakeHost(keepers).sent).toEqual([])
  })
})

describe('handing keepers over to a replaced application', { timeout: 30_000 }, () => {
  it('refuses when a keeper depends on the installation or no record directory exists', async () => {
    expect(keepers.canPrepareInstall).toBe(false)
    await expect(keepers.prepareInstall()).rejects.toThrow('cannot outlive')
    keepers = new DesktopHostKeepers({ directory: join(tmpdir(), 'unused'), leaseMs: 1_000 })
    expect(keepers.canPrepareInstall).toBe(true)
    const dependent = new FakeHost(keepers).keep('units')
    expect(keepers.canPrepareInstall).toBe(false)
    await expect(keepers.prepareInstall()).rejects.toThrow('cannot outlive')
    expect(dependent.sent).toEqual([])
  })

  it('passes the formats on without a keeper', async () => {
    const directory = await privateKeeperDirectory()
    onTestFinished(() => rm(directory, { recursive: true, force: true }))
    const bridge = { directory, leaseMs: 1_000 }
    expect(await new DesktopHostKeepers(bridge).prepareInstall({ sessions: 2 })).toEqual({ keepers: 0 })
    expect(await new DesktopHostKeepers(bridge).restoreAfterInstall()).toEqual({ restored: 0, lost: 0, formats: { sessions: 2 } })
    expect(await new DesktopHostKeepers(bridge).restoreAfterInstall()).toEqual({ restored: 0, lost: 0 })
  })

  it.each(['stop', 'abortInstall'] as const)('leaves no handoff when %s interrupts the record write', async (action) => {
    const directory = await privateKeeperDirectory()
    onTestFinished(() => rm(directory, { recursive: true, force: true }))
    const bridge = { directory, leaseMs: 1_000 }
    keepers = new DesktopHostKeepers(bridge)
    const host = new FakeHost(keepers).keep('units', true)
    const saving = Promise.withResolvers<undefined>()
    const resume = Promise.withResolvers<undefined>()
    const spy = vi.spyOn(KeeperRecords.prototype, 'save')
    spy.mockImplementationOnce(async function (this: KeeperRecords, record) {
      saving.resolve(undefined)
      await resume.promise
      spy.mockRestore()
      await this.save(record)
    })
    onTestFinished(() => { spy.mockRestore() })

    const prepared = Promise.allSettled([keepers.prepareInstall()])
    await vi.advanceTimersByTimeAsync(0)
    const { request } = host.sent.at(-1) as { request: string }
    host.receive({ type: 'keeper-detach-ready', request, id: 'a'.repeat(32), token: 'b'.repeat(64) })
    await saving.promise
    const withdrawn = keepers[action]()
    await host.end()
    resume.resolve(undefined)
    const [result] = await prepared
    await withdrawn
    expect(await new DesktopHostKeepers(bridge).restoreAfterInstall()).toEqual({ restored: 0, lost: 0 })
    expect(result).toMatchObject({ status: 'rejected', reason: { code: 'KEEPER_HANDOFF_ABORTED' } })
    expect(host.sent).not.toContainEqual(expect.objectContaining({ type: 'keeper-detach-commit' }))
  })

  it('withdraws every keeper when one refuses or does not answer, and still owns them', async () => {
    const directory = await privateKeeperDirectory()
    onTestFinished(() => rm(directory, { recursive: true, force: true }))
    keepers = new DesktopHostKeepers({ directory, leaseMs: 1_000 })
    const [willing, other] = [new FakeHost(keepers).keep('a', true), new FakeHost(keepers).keep('b', true)]
    const answer = (host: FakeHost, reply: object): void => {
      const { request } = host.sent.at(-1) as { request: string }
      expect(host.receive({ request, ...reply })).toBe(true)
    }
    const ready = { type: 'keeper-detach-ready', id: 'a'.repeat(32), token: 'b'.repeat(64) }

    const refused = expect(keepers.prepareInstall()).rejects.toThrow('no endpoint')
    await vi.advanceTimersByTimeAsync(0)
    answer(willing, ready)
    answer(other, { type: 'keeper-detach-failed', error: 'no endpoint' })
    await refused
    expect([willing, other].map(host => host.sent.at(-1))).toEqual([{ type: 'keeper-detach-abort' }, { type: 'keeper-detach-abort' }])

    // 旧版 Host 忽略未知请求。
    const silent = expect(keepers.prepareInstall()).rejects.toThrow('did not answer')
    await vi.advanceTimersByTimeAsync(0)
    answer(willing, ready)
    await vi.advanceTimersByTimeAsync(10_000)
    await silent
    expect(await readdir(directory)).toEqual([])
    expect(keepers.active).toBe(2)
  })
})
