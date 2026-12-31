/** 交接格式、严格模式和定时投递暂停；应用服务用只含所需成员的替身。 */
import { readFileSync } from 'node:fs'
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { incompatibleHandoff } from '@deepseek-ai/dsh/host-handoff/formats'
import {
  AdoptedWork, HANDOFF_FORMATS, holdScheduleStart, incompatibleKeepers, installDesktopUpdateTaskControl, KEPT_WORK_VERSION, KeeperLinks,
  parkedSessionsDomain, type DesktopKeeperMessage, type KeeperChannel,
} from '@deepseek-ai/dsh/host-handoff'

let ctx: Context

beforeEach(() => {
  ctx = new Context()
  ctx.provide('agents', { list: () => [] } as never)
  ctx.provide('jobs', { list: () => [], hasForegroundWaiter: () => false, canHandOver: () => false } as never)
})
afterEach(async () => {
  vi.useRealTimers()
  await ctx.fiber.dispose()
})

function request(next: () => Promise<void> = () => Promise.resolve()) {
  const response = { writeHead: vi.fn(), end: vi.fn() }
  const done = ctx.waterfall('connection/request', Readable.from([]) as IncomingMessage, response as Partial<ServerResponse> as ServerResponse, next)
  return { response, done }
}

/** 记录暂停次数的 Schedule；`drained` 决定已接受的投递何时落盘。 */
function provideSchedule(drained: () => Promise<void> = () => Promise.resolve()) {
  const state = { holds: 0 }
  ctx.provide('schedule', { holdForHandoff: async () => {
    state.holds++
    await drained()
    return () => { state.holds-- }
  } } as never)
  return state
}

describe('handoff formats', () => {
  it('names the versions that the stored and relayed data carry', () => {
    expect(HANDOFF_FORMATS).toEqual({
      protocol: 1, keptWork: KEPT_WORK_VERSION, parkedSessions: parkedSessionsDomain.version, sessionFormat: SESSION_FORMAT_VERSION,
    })
    expect(JSON.parse(JSON.stringify(HANDOFF_FORMATS))).toEqual(HANDOFF_FORMATS)
  })

  it('keeps the formats module free of runtime imports', () => {
    const source = readFileSync(new URL('../src/host-handoff/formats.ts', import.meta.url), 'utf8')
    expect(source.match(/^import (?!type )/gmu)).toBeNull()
  })

  it('accepts only identical formats', () => {
    expect(incompatibleHandoff({ ...HANDOFF_FORMATS })).toBeUndefined()
    for (const candidate of [
      undefined, null, 'formats', {}, { ...HANDOFF_FORMATS, keptWork: 2 }, { ...HANDOFF_FORMATS, sessionFormat: '4' },
      { ...HANDOFF_FORMATS, future: 1 },
    ]) expect(incompatibleHandoff(candidate)).toBeTypeOf('string')
    expect(incompatibleHandoff(HANDOFF_FORMATS, { ...HANDOFF_FORMATS, parkedSessions: 2 })).toContain('parkedSessions')
  })
})

describe('strict handoff', () => {
  it('refuses the lock and admits requests again while an accepted request runs', async () => {
    const schedule = provideSchedule()
    const control = installDesktopUpdateTaskControl(ctx, { strict: true })
    await control('hold')
    const finish = Promise.withResolvers<undefined>()
    const slow = request(() => finish.promise)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const locking = expect(control('lock')).rejects.toMatchObject({ code: 'DESKTOP_UPDATE_REQUESTS_PENDING' })
    const refused = request()
    await refused.done
    expect(refused.response.writeHead).toHaveBeenCalledWith(503)
    await vi.runAllTimersAsync()
    await locking
    vi.useRealTimers()

    const admitted = request()
    await admitted.done
    expect(admitted.response.writeHead).not.toHaveBeenCalled()
    await vi.waitFor(() => { expect(schedule.holds).toBe(0) })
    await expect(control('park')).rejects.toMatchObject({ code: 'DESKTOP_UPDATE_NOT_LOCKED' })
    finish.resolve(undefined)
    await slow.done
    await control('hold')
    await control('lock')
    expect(schedule.holds).toBe(1)
  })

  it('goes on after the bounded wait without strict mode', async () => {
    const control = installDesktopUpdateTaskControl(ctx)
    const finish = Promise.withResolvers<undefined>()
    const slow = request(() => finish.promise)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const locking = control('lock')
    await vi.runAllTimersAsync()
    await locking
    vi.useRealTimers()
    const refused = request()
    await refused.done
    expect(refused.response.writeHead).toHaveBeenCalledWith(503)
    finish.resolve(undefined)
    await slow.done
  })

  it('refuses the hold while a scheduled delivery does not finish, then releases it', async () => {
    const delivery = Promise.withResolvers<undefined>()
    const schedule = provideSchedule(() => delivery.promise)
    const control = installDesktopUpdateTaskControl(ctx, { strict: true })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const holding = expect(control('hold')).rejects.toMatchObject({ code: 'DESKTOP_UPDATE_SCHEDULE_PENDING' })
    await vi.runAllTimersAsync()
    await holding
    vi.useRealTimers()
    delivery.resolve(undefined)
    await vi.waitFor(() => { expect(schedule.holds).toBe(0) })
  })
})

describe('scheduled deliveries', () => {
  it('stay paused from the lock to the unlock and across a repeated hold', async () => {
    const schedule = provideSchedule()
    const control = installDesktopUpdateTaskControl(ctx, { strict: true })
    await control('hold')
    await control('hold')
    expect(schedule.holds).toBe(1)
    await control('lock')
    await vi.waitFor(() => { expect(schedule.holds).toBe(1) })
    await control('unlock')
    await vi.waitFor(() => { expect(schedule.holds).toBe(0) })
  })

  it('resume when the hold lease ends without a lock', async () => {
    const schedule = provideSchedule()
    const control = installDesktopUpdateTaskControl(ctx, { strict: true, holdLeaseMs: 20 })
    await control('hold')
    await vi.waitFor(() => { expect(schedule.holds).toBe(0) })
  })

  it('start in a new Host only after its release, and at once on a later reload', async () => {
    const release = holdScheduleStart(ctx)
    const start = vi.fn(() => Promise.resolve())
    const first = ctx.waterfall('schedule/start', start)
    await new Promise<void>((resolve) => { setImmediate(resolve) })
    expect(start).not.toHaveBeenCalled()
    release()
    release()
    await first
    await ctx.waterfall('schedule/start', start)
    expect(start).toHaveBeenCalledTimes(2)
  })
})

describe('keepers this version cannot continue', () => {
  const units = { version: KEPT_WORK_VERSION, jobs: [], terminals: [] }
  /** 已公告一个 keeper 的中继通道，并记录发给它的内容。 */
  function announced(kept: unknown) {
    let receive: ((message: DesktopKeeperMessage) => void) | undefined
    const sent: unknown[] = []
    const channel: KeeperChannel = {
      connected: true,
      send: (message) => { sent.push(message); return true },
      on: (_event, listener) => { receive = listener },
    }
    const links = new KeeperLinks(channel)
    receive?.({ type: 'keepers', keepers: [{ keeper: 7, units: kept, lost: false }] })
    return { links, sent, gone: () => { receive?.({ type: 'keeper-gone', keeper: 7 }) } }
  }

  it('are found before the application starts and without contacting them', () => {
    expect(incompatibleKeepers(announced(units).links.keepers)).toBeUndefined()
    const { links, sent, gone } = announced({ ...units, version: KEPT_WORK_VERSION + 1 })
    expect(incompatibleKeepers(links.keepers)).toContain('keeper 7')
    expect(sent).toEqual([])
    gone()
    expect(links.keepers).toMatchObject([{ keeper: 7, lost: true }])
    expect(incompatibleKeepers(links.keepers)).toBeUndefined()
  })

  it('keep their work in strict mode and end it otherwise', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const strict = announced(units)
    const refused = expect(new AdoptedWork(ctx, strict.links, { strict: true }).connect())
      .rejects.toMatchObject({ code: 'DESKTOP_UPDATE_KEEPER_INCOMPATIBLE' })
    await vi.runAllTimersAsync()
    await refused
    expect(JSON.stringify(strict.sent)).not.toContain('abandon')

    const lenient = announced(units)
    const connected = new AdoptedWork(ctx, lenient.links).connect()
    await vi.runAllTimersAsync()
    await connected
    expect(JSON.stringify(lenient.sent)).toContain('abandon')
  })
})
