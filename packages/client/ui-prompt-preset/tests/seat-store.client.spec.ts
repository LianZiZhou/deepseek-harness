import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { RemoteError, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { PromptPresetRoster } from '@deepseek-ai/dsh-prompt-presets/types'
import { PromptPresetRosterReader, PromptPresetSeatController } from '../src/client/seat-store.ts'

const SESSION = SessionId('task')

const ROSTER: PromptPresetRoster = {
  presets: [
    { promptPreset: 'shout', name: 'Shout', rules: [], source: 'user', isDefault: false, enabled: true, order: 0, exclusive: false },
    { promptPreset: 'terse', name: 'Terse', description: 'Short answers.', rules: [], source: 'user', isDefault: false, enabled: true, order: 0, exclusive: false },
    { promptPreset: 'blank', name: 'Blank', description: '', rules: [], source: 'user', isDefault: false, enabled: false, order: 0, exclusive: false },
  ],
  default: '',
  revision: 1,
  writable: true,
  limits: { maxPresets: 8, maxRules: 8, maxPatternLength: 64, maxTextBytes: 1024 },
  protectedSections: [],
}

/** The Remote double, with every call recorded. */
function bench(options: { unavailable?: boolean; refuse?: boolean } = {}) {
  const ctx = new Context()
  const calls: string[] = []
  const promptPresets = {
    list: () => {
      calls.push('list')
      return Promise.resolve(options.unavailable === true
        ? { ok: false as const, error: new RemoteError('gateway/invocation-unavailable', 'no store', { endpoint: 'promptPresets.list' }) }
        : { ok: true as const, value: ROSTER })
    },
    select: (_session: unknown, id: string | null) => {
      calls.push(`select:${String(id)}`)
      return Promise.resolve(options.refuse === true
        ? { ok: false as const, error: new RemoteError('gateway/internal', 'offline', {}) }
        : { ok: true as const, value: id })
    },
    toggle: (_session: unknown, id: string, state: string) => {
      calls.push(`toggle:${id}:${state}`)
      return Promise.resolve(options.refuse === true
        ? { ok: false as const, error: new RemoteError('prompt-preset/invalid', 'disabled', { promptPreset: id, reason: 'disabled' }) }
        : { ok: true as const, value: { active: [id], manual: { on: [id], off: [], only: false } } })
    },
    resetToggles: () => {
      calls.push('resetToggles')
      return Promise.resolve({ ok: true as const, value: { active: [], manual: { on: [], off: [], only: false } } })
    },
  }
  const remote = new TestRemote(ctx, {})
  ctx.provide('remote.promptPresets', promptPresets as never)
  Object.assign(remote, { promptPresets })
  return { ctx, calls, promptPresets }
}

describe('the switcher controller', () => {
  it('publishes the stored presets', async () => {
    const { ctx } = bench()
    const seat = new PromptPresetSeatController(ctx, () => SESSION, new PromptPresetRosterReader(ctx))
    await seat.load()
    // A summary rides along only when the preset has one to show.
    expect(seat.store.getSnapshot()).toMatchObject({ status: 'ready' })
    expect(seat.store.getSnapshot().options).toEqual([
      { id: 'shout', name: 'Shout', enabled: true },
      { id: 'terse', name: 'Terse', description: 'Short answers.', enabled: true },
      { id: 'blank', name: 'Blank', enabled: false },
    ])
  })

  it('shares one roster read across seats until the roster is invalidated', async () => {
    const { ctx, calls } = bench()
    const roster = new PromptPresetRosterReader(ctx)
    const first = new PromptPresetSeatController(ctx, () => SESSION, roster)
    const second = new PromptPresetSeatController(ctx, () => SESSION, roster)
    await Promise.all([first.load(), second.load()])
    await second.load()
    expect(calls).toEqual(['list'])
    expect(second.store.getSnapshot().status).toBe('ready')

    roster.invalidate()
    await first.load()
    expect(calls).toEqual(['list', 'list'])
  })

  it('reads the roster again after a refused read', async () => {
    const { ctx, calls } = bench({ unavailable: true })
    const roster = new PromptPresetRosterReader(ctx)
    await new PromptPresetSeatController(ctx, () => SESSION, roster).load()
    await new PromptPresetSeatController(ctx, () => SESSION, roster).load()
    expect(calls).toEqual(['list', 'list'])
  })

  it('renders nothing when the deployment composes no store', async () => {
    const { ctx } = bench({ unavailable: true })
    const seat = new PromptPresetSeatController(ctx, () => SESSION, new PromptPresetRosterReader(ctx))
    await seat.load()
    expect(seat.store.getSnapshot()).toMatchObject({ status: 'unavailable', options: [] })
  })

  it('drops a roster that arrives after a newer one', async () => {
    const { ctx } = bench()
    const seat = new PromptPresetSeatController(ctx, () => SESSION, new PromptPresetRosterReader(ctx))
    const first = seat.load()
    const second = seat.load()
    await Promise.all([first, second])
    expect(seat.store.getSnapshot().options).toHaveLength(ROSTER.presets.length)
  })

  it('writes a switch straight through, and clears a selection with the empty id', async () => {
    const { ctx, calls } = bench()
    const seat = new PromptPresetSeatController(ctx, () => SESSION, new PromptPresetRosterReader(ctx))
    await seat.select('shout')
    await seat.select('')
    expect(calls).toEqual(['select:shout', 'select:null'])
  })

  it('writes nothing without a task', async () => {
    const { ctx, calls } = bench()
    const seat = new PromptPresetSeatController(ctx, () => undefined, new PromptPresetRosterReader(ctx))
    await seat.select('shout')
    expect(calls).toEqual([])
  })

  it('surfaces a refused switch until it is read', async () => {
    const { ctx } = bench({ refuse: true })
    const seat = new PromptPresetSeatController(ctx, () => SESSION, new PromptPresetRosterReader(ctx))
    await seat.select('shout')
    expect(seat.store.getSnapshot()).toMatchObject({ switching: false, error: 'offline' })
    seat.clearError()
    expect(seat.store.getSnapshot().error).toBeNull()
  })

  it('refuses a second switch while one is in flight', async () => {
    const { ctx, calls } = bench()
    const seat = new PromptPresetSeatController(ctx, () => SESSION, new PromptPresetRosterReader(ctx))
    const first = seat.select('shout')
    const second = seat.select('shout')
    await Promise.all([first, second])
    expect(calls).toEqual(['select:shout'])
  })

  it('writes per-task toggles and a reset straight through', async () => {
    const { ctx, calls } = bench()
    const seat = new PromptPresetSeatController(ctx, () => SESSION, new PromptPresetRosterReader(ctx))
    await seat.toggle('shout', 'on')
    await seat.toggle('terse', 'off')
    await seat.reset()
    expect(calls).toEqual(['toggle:shout:on', 'toggle:terse:off', 'resetToggles'])
  })

  it('surfaces a refused toggle, and writes nothing without a task', async () => {
    const refused = bench({ refuse: true })
    const seat = new PromptPresetSeatController(refused.ctx, () => SESSION, new PromptPresetRosterReader(refused.ctx))
    await seat.toggle('blank', 'on')
    expect(seat.store.getSnapshot()).toMatchObject({ switching: false, error: 'disabled' })

    const idle = bench()
    await new PromptPresetSeatController(idle.ctx, () => undefined, new PromptPresetRosterReader(idle.ctx)).reset()
    expect(idle.calls).toEqual([])
  })
})
