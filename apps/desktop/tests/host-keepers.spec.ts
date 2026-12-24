import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DesktopHostKeepers } from '../src/host-keepers.ts'
import type { DesktopHostChild } from '../src/host-process.ts'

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
  keep(units: unknown): this {
    this.stopping = true
    this.keepers.keep({ child: this.child, exited: this.exit.promise }, units)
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
