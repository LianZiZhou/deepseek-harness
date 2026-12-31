import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DesktopHostActivity } from '@deepseek-ai/dsh-desktop-host/types'
import type { DesktopUpdateActivity, DesktopUpdatePreferences } from '../src/ipc.ts'
import {
  desktopActiveWork, DesktopUpdateIdle, evaluateDesktopIdle, isNightHour, resolveDesktopHoldConfig, type DesktopIdleReadiness,
} from '../src/update-idle.ts'
import { DEFAULT_DESKTOP_UPDATE_PREFERENCES } from '../src/update-settings.ts'

const IDLE: DesktopUpdateActivity = { agents: 0, held: 0, tasks: 0, terminals: false }

/** Host activity whose tasks and terminals all end with the Host unless `ending` says otherwise. */
function reported(activity: Partial<DesktopHostActivity> = {}): DesktopHostActivity {
  const { tasks, terminals } = { ...IDLE, ...activity }
  return { ...IDLE, ending: { tasks, terminals }, ...activity }
}

function evaluate(preferences: Partial<DesktopUpdatePreferences>, activity: Partial<DesktopUpdateActivity>,
  sample: { systemIdleSeconds?: number; hour?: number } = {}): DesktopIdleReadiness {
  return evaluateDesktopIdle({ ...DEFAULT_DESKTOP_UPDATE_PREFERENCES, ...preferences },
    { activity: { ...IDLE, ...activity }, systemIdleSeconds: 0, hour: 12, ...sample })
}

describe('idle conditions', () => {
  it.each([
    ['agents', { tasks: 3, terminals: true }, 'ready'],
    ['agents', { agents: 1 }, 'busy'],
    ['agents', { agents: 1, held: 1 }, 'busy'],
    ['quiet', {}, 'ready'],
    ['quiet', { agents: 1 }, 'busy'],
    ['quiet', { tasks: 1 }, 'busy'],
    ['quiet', { terminals: true }, 'busy'],
    ['safe-point', {}, 'ready'],
    ['safe-point', { agents: 2 }, 'holdable'],
    ['safe-point', { agents: 2, held: 1 }, 'holdable'],
    ['safe-point', { agents: 2, held: 2 }, 'ready'],
    ['safe-point', { agents: 2, held: 2, tasks: 1 }, 'busy'],
    ['safe-point', { terminals: true }, 'busy'],
  ] as const)('evaluates %s with %o as %s', (idle, activity, readiness) => {
    expect(evaluate({ idle }, activity)).toBe(readiness)
  })

  it('requires both quiet work and the configured time without input for away', () => {
    expect(evaluate({ idle: 'away', awayMinutes: 3 }, {}, { systemIdleSeconds: 179 })).toBe('busy')
    expect(evaluate({ idle: 'away', awayMinutes: 3 }, {}, { systemIdleSeconds: 180 })).toBe('ready')
    expect(evaluate({ idle: 'away', awayMinutes: 3 }, { tasks: 1 }, { systemIdleSeconds: 3600 })).toBe('busy')
  })

  it('requires both quiet work and the configured hours for night', () => {
    expect(evaluate({ idle: 'night' }, {}, { hour: 3 })).toBe('ready')
    expect(evaluate({ idle: 'night' }, { agents: 1 }, { hour: 3 })).toBe('busy')
    expect(evaluate({ idle: 'night' }, {}, { hour: 6 })).toBe('busy')
  })

  it('includes the start hour, excludes the end hour, and wraps past midnight', () => {
    const hours = (start: number, end: number) =>
      Array.from({ length: 24 }, (_, hour) => hour).filter(hour => isNightHour(hour, start, end))
    expect(hours(2, 6)).toEqual([2, 3, 4, 5])
    expect(hours(22, 3)).toEqual([0, 1, 2, 22, 23])
    expect(hours(23, 0)).toEqual([23])
    expect(hours(5, 5)).toHaveLength(24)
  })

  it('reports interrupted sessions before background work', () => {
    expect(desktopActiveWork(IDLE)).toBeNull()
    expect(desktopActiveWork({ ...IDLE, agents: 1, tasks: 1 })).toBe('session')
    expect(desktopActiveWork({ ...IDLE, tasks: 1 })).toBe('background')
    expect(desktopActiveWork({ ...IDLE, terminals: true })).toBe('background')
  })
})

describe('hold limits', () => {
  it('resolves defaults and validated environment overrides', () => {
    expect(resolveDesktopHoldConfig({})).toEqual({ renewMs: 2_000, timeoutMs: 120_000, retryMs: 300_000, typingPauseMs: 5_000 })
    expect(resolveDesktopHoldConfig({ DSH_DESKTOP_UPDATE_HOLD_TIMEOUT_MS: '5000', DSH_DESKTOP_UPDATE_HOLD_RETRY_MS: '7000',
      DSH_DESKTOP_UPDATE_TYPING_PAUSE_MS: '9000' }))
      .toEqual({ renewMs: 2_000, timeoutMs: 5_000, retryMs: 7_000, typingPauseMs: 9_000 })
    expect(() => resolveDesktopHoldConfig({ DSH_DESKTOP_UPDATE_HOLD_TIMEOUT_MS: '10' })).toThrow('DSH_DESKTOP_UPDATE_HOLD_TIMEOUT_MS')
    expect(() => resolveDesktopHoldConfig({ DSH_DESKTOP_UPDATE_HOLD_RETRY_MS: 'soon' })).toThrow('DSH_DESKTOP_UPDATE_HOLD_RETRY_MS')
  })
})

describe('idle evaluation against the Host', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  function fixture(preferences: Partial<DesktopUpdatePreferences> = { idle: 'safe-point' }) {
    const host = { activity: reported({ agents: 2 }) }
    const tasks = vi.fn(async (_action: 'inspect' | 'hold' | 'release') => ({ ...host.activity }))
    const guard = { allowed: true, keepCore: false }
    const changed = vi.fn()
    const systemIdleSeconds = vi.fn(() => 0)
    const idle = new DesktopUpdateIdle({
      preferences: () => ({ ...DEFAULT_DESKTOP_UPDATE_PREFERENCES, ...preferences }),
      canKeepWork: kind => kind === 'runtime' || guard.keepCore,
      canParkSessions: () => true,
      allowed: () => guard.allowed, tasks, systemIdleSeconds, changed,
    }, { renewMs: 2_000, timeoutMs: 10_000, retryMs: 60_000, typingPauseMs: 1_000 })
    const actions = () => tasks.mock.calls.map(([action]) => action)
    return { idle, host, tasks, guard, changed, systemIdleSeconds, actions }
  }

  it('renews the hold until every agent stopped and keeps it for the restart', async () => {
    const f = fixture()
    expect(await f.idle.inspect('runtime')).toBe('holdable')
    const holding = f.idle.hold('runtime', new AbortController().signal)
    await vi.advanceTimersByTimeAsync(2_000)
    f.host.activity = reported({ agents: 2, held: 1 })
    await vi.advanceTimersByTimeAsync(2_000)
    f.host.activity = reported({ agents: 2, held: 2 })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await holding).toBe(true)
    expect(f.actions()).toEqual(['inspect', 'hold', 'hold', 'hold', 'hold'])
    expect(f.idle.confirm('runtime', reported({ agents: 2, held: 2 }))).toBe(true)
    expect(f.idle.confirm('runtime', reported({ agents: 2, held: 1 }))).toBe(false)
    expect(f.changed.mock.calls).toEqual([
      [{ ...IDLE, agents: 2 }], [{ ...IDLE, agents: 2, held: 1 }], [{ ...IDLE, agents: 2, held: 2 }], [{ ...IDLE, agents: 2, held: 1 }],
    ])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('releases agents at the time limit and holds them again only after the retry delay', async () => {
    const f = fixture()
    const holding = f.idle.hold('runtime', new AbortController().signal)
    await vi.advanceTimersByTimeAsync(9_999)
    expect(f.actions()).toEqual(['hold', 'hold', 'hold', 'hold', 'hold'])
    await vi.advanceTimersByTimeAsync(1)
    expect(await holding).toBe(false)
    expect(f.actions().at(-1)).toBe('release')
    expect(await f.idle.inspect('runtime')).toBe('busy')
    f.host.activity = reported()
    expect(await f.idle.inspect('runtime')).toBe('ready')
    f.host.activity = reported({ agents: 1 })
    await vi.advanceTimersByTimeAsync(59_999)
    expect(await f.idle.inspect('runtime')).toBe('busy')
    await vi.advanceTimersByTimeAsync(1)
    expect(await f.idle.inspect('runtime')).toBe('holdable')
  })

  it('gives up normally when the release itself fails, leaving the Host lease to continue the agents', async () => {
    const f = fixture()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const failure = new Error('Host is stopping')
    f.tasks.mockImplementation(async (action) => {
      if (action === 'release') throw failure
      return reported({ agents: 2, tasks: 1 })
    })
    expect(await f.idle.hold('runtime', new AbortController().signal)).toBe(false)
    expect(warn).toHaveBeenCalledWith('desktop update: could not release agents', failure)
    warn.mockRestore()
  })

  it.each(['background work', 'guard', 'abort', 'Host failure'] as const)('releases agents when %s ends the attempt', async (cause) => {
    const f = fixture()
    const controller = new AbortController()
    const holding = f.idle.hold('runtime', controller.signal)
    await vi.advanceTimersByTimeAsync(0)
    if (cause === 'background work') f.host.activity = reported({ agents: 2, tasks: 1 })
    if (cause === 'guard') f.guard.allowed = false
    if (cause === 'Host failure') f.tasks.mockRejectedValueOnce(new Error('Host is unavailable'))
    if (cause === 'abort') controller.abort()
    const settled = cause === 'Host failure' ? expect(holding).rejects.toThrow('Host is unavailable') : expect(holding).resolves.toBe(false)
    await vi.advanceTimersByTimeAsync(2_000)
    await settled
    expect(f.actions().at(-1)).toBe('release')
    expect(vi.getTimerCount()).toBe(0)
    // Only a used-up time limit delays the next attempt.
    f.guard.allowed = true
    f.host.activity = reported({ agents: 2 })
    expect(await f.idle.inspect('runtime')).toBe('holdable')
  })

  it('does not contact the Host while an unrelated condition blocks a restart', async () => {
    const f = fixture()
    f.guard.allowed = false
    expect(await f.idle.inspect('runtime')).toBe('busy')
    expect(f.tasks).not.toHaveBeenCalled()
  })

  it('reports each activity once and reads the system idle time only for away', async () => {
    const f = fixture({ idle: 'quiet' })
    await f.idle.inspect('runtime')
    await f.idle.inspect('runtime')
    expect(f.changed).toHaveBeenCalledOnce()
    expect(f.idle.activity).toEqual({ ...IDLE, agents: 2 })
    expect(f.systemIdleSeconds).not.toHaveBeenCalled()
    const away = fixture({ idle: 'away', awayMinutes: 1 })
    away.host.activity = reported()
    away.systemIdleSeconds.mockReturnValue(60)
    expect(await away.idle.inspect('runtime')).toBe('ready')
  })

  it('uses the local hour for night', async () => {
    const f = fixture({ idle: 'night', nightStartHour: 22, nightEndHour: 3 })
    f.host.activity = reported()
    vi.setSystemTime(new Date(2026, 0, 1, 1, 30))
    expect(await f.idle.inspect('runtime')).toBe('ready')
    vi.setSystemTime(new Date(2026, 0, 1, 3, 0))
    expect(await f.idle.inspect('runtime')).toBe('busy')
  })

  it.each([
    ['runtime', 'safe-point', 'holdable', false], ['runtime', 'agents', 'busy', false],
    // A core update ends the application, and the other conditions ask for an end of all tasks.
    ['core', 'safe-point', 'busy', true], ['core', 'agents', 'busy', true],
    ['runtime', 'quiet', 'busy', true], ['runtime', 'away', 'busy', true], ['runtime', 'night', 'busy', true],
  ] as const)('applies a %s update under %s as %s beside work that the next Host continues', async (kind, idle, readiness, counted) => {
    const f = fixture({ idle })
    f.host.activity = reported({ agents: 1, tasks: 3, terminals: true, ending: { tasks: 0, terminals: false } })
    expect(await f.idle.inspect(kind)).toBe(readiness)
    expect(f.idle.activity).toEqual({ ...IDLE, agents: 1, ...counted ? { tasks: 3, terminals: true } : {} })
    f.host.activity = { ...f.host.activity, agents: 0 }
    expect(await f.idle.inspect(kind)).toBe(counted ? 'busy' : 'ready')
    if (kind === 'core') {
      f.guard.keepCore = true
      expect(await f.idle.inspect(kind)).toBe('ready')
      expect(f.idle.activity).toEqual(IDLE)
      f.guard.keepCore = false
      expect(f.idle.confirm(kind, f.host.activity)).toBe(false)
    }
  })

  it('waits at a safe point for the work that ends with the Host', async () => {
    const f = fixture()
    f.host.activity = reported({ tasks: 3, terminals: true, ending: { tasks: 1, terminals: false } })
    expect(await f.idle.inspect('runtime')).toBe('busy')
    expect(f.idle.activity).toEqual({ ...IDLE, tasks: 1 })
  })
})
