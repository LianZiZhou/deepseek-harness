/** The Remote, the form entry, and the status section follow Client plugin disposal and call the mounted Remote. */
import assert from 'node:assert/strict'
import { Context, Service } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { ContextModeStatus as Status } from '@deepseek-ai/dsh-context-mode/types'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { expect, it, vi } from 'vitest'
import { ContextModeSettings } from '../src/client/ContextModeSettings.tsx'
import type { ContextModeStatusInjected } from '../src/client/ContextModeStatus.tsx'
import { BUNDLE, inject, mountContextMode } from '../src/client/mount.ts'
import type { ContextModeFormInjected, ContextModeSettingsValues } from '../src/client/settings-form.ts'

const REMOTE: TypertRemoteContribution = { package: '@deepseek-ai/dsh-context-mode', descriptors: [] }
const STATUS: Status = {
  version: '2.2.22',
  storageDir: '/home/me/.dsh/context-mode',
  workspaces: [{ directory: '/work/app', replaced: 2, originalBytes: 40_000, pointerBytes: 400, updatedAt: 1 }],
}
const VALUES: ContextModeSettingsValues = {
  enabledByDefault: true, projectOverrides: [], gate: true, executionTools: true, instructions: true, replaceTriggerBytes: 4096,
}

type Reply = { ok: true; value: string } | { ok: false; error: Error }

async function fixture() {
  const ctx = new Context(), unmount = vi.fn(async () => {})
  class Remote extends Service {
    readonly $host = { home: '/home/me', isLoopback: true }
    constructor() { super(ctx, 'remote') }
    async $mount(contribution: TypertRemoteContribution) {
      expect(contribution).toBe(REMOTE)
      return unmount
    }
  }
  new Remote()
  const status = vi.fn(async (_signal: AbortSignal) => ({ ok: true as const, value: STATUS }))
  const report = vi.fn(async (_request: object, _signal: AbortSignal): Promise<Reply> => ({ ok: true, value: 'Session stats' }))
  const purge = vi.fn(async (_request: object, _signal: AbortSignal): Promise<Reply> => ({ ok: true, value: 'Purged' }))
  ctx.provide('remote:contextMode', { status, report, purge })
  ctx.provide('locale', new LocaleRuntime(ctx))
  const snapshot: ConfigFormSnapshot<ContextModeSettingsValues> = { status: 'ready', value: VALUES, revision: 3, writable: true, base: {}, user: {} }
  const form = createSnapshotStore(snapshot)
  const mutate = vi.fn().mockResolvedValue(true)
  const get = vi.fn(() => ({ ...form, mutate }))
  ctx.provide('configForms', { get } as never)
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({ name: 'root', children: {
    'plugins.bundle.config': { kind: 'keyed', scope: 'root' },
  } } as never, () => null)
  const injected = () => {
    const entry = ctx.slots.entries('plugins.bundle.config').find(candidate => candidate.component === ContextModeSettings)
    const value = entry?.inject?.()
    assert(value !== undefined && typeof value['hooks'] === 'object')
    return value
  }
  return { ctx, unmount, status, report, purge, get, mutate, injected }
}

it('mounts usage and settings under the same bundle key and withdraws the entry and Remote together', async () => {
  const b = await fixture()
  const plugin = await b.ctx.plugin({ inject: [...inject], apply: ctx => mountContextMode(ctx, REMOTE) })
  expect(b.get).toHaveBeenCalledExactlyOnceWith('context-mode')
  expect(b.ctx.slots.entries('plugins.bundle.config').find(entry => entry.component === ContextModeSettings))
    .toMatchObject({ options: { key: BUNDLE }, locale: 'contextMode' })
  await plugin.dispose()
  expect(b.unmount).toHaveBeenCalledOnce()
  expect(b.ctx.slots.entries('plugins.bundle.config')).toEqual([])
})

it('stages the threshold and rejects a value below the Host minimum', async () => {
  const b = await fixture()
  try {
    await b.ctx.plugin({ inject: [...inject], apply: ctx => mountContextMode(ctx, REMOTE) })
    const form = b.injected() as Record<string, unknown> & ContextModeFormInjected
    expect(form.hooks.contextModeForm.getSnapshot().replaceTriggerBytes.text).toBe('4096')
    form.edit('replaceTriggerBytes', '100')
    expect(form.hooks.contextModeForm.getSnapshot().replaceTriggerBytes.invalid).toBe(true)
    form.edit('replaceTriggerBytes', '8192')
    form.edit('gate', 'false')
    form.save()
    await vi.waitFor(() => { expect(b.mutate).toHaveBeenCalledOnce() })
    expect(b.mutate.mock.calls[0]?.[0]).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: ['replaceTriggerBytes'], value: 8192 }),
      expect.objectContaining({ path: ['gate'], value: false }),
    ]))
  } finally {
    await b.ctx.fiber.dispose()
  }
})

it('reads the status, a report, and a purge through the mounted Remote', async () => {
  const b = await fixture()
  try {
    await b.ctx.plugin({ inject: [...inject], apply: ctx => mountContextMode(ctx, REMOTE) })
    const section = b.injected() as Record<string, unknown> & ContextModeStatusInjected
    expect(section.hooks.contextModeStatus.getSnapshot()).toEqual({ phase: 'loading' })
    await section.refresh()
    expect(section.hooks.contextModeStatus.getSnapshot()).toMatchObject({ phase: 'ready', status: STATUS, home: '/home/me', stale: false })
    await expect(section.report('/work/app', 'stats')).resolves.toBe('Session stats')
    expect(b.report.mock.calls[0]?.[0]).toEqual({ directory: '/work/app', kind: 'stats' })
    await section.purge('/work/app')
    expect(b.purge.mock.calls[0]?.[0]).toEqual({ directory: '/work/app' })
    await vi.waitFor(() => { expect(b.status).toHaveBeenCalledTimes(2) })
    const refused = new Error('unknown workspace')
    b.purge.mockResolvedValueOnce({ ok: false, error: refused })
    await expect(section.purge('/elsewhere')).rejects.toBe(refused)
    b.report.mockResolvedValueOnce({ ok: false, error: refused })
    await expect(section.report('/elsewhere', 'doctor')).rejects.toBe(refused)
  } finally {
    await b.ctx.fiber.dispose()
  }
})

it('keeps earlier figures when a later reading fails, and reports a first failure as one', async () => {
  const b = await fixture()
  try {
    await b.ctx.plugin({ inject: [...inject], apply: ctx => mountContextMode(ctx, REMOTE) })
    const section = b.injected() as Record<string, unknown> & ContextModeStatusInjected
    const shown = () => section.hooks.contextModeStatus.getSnapshot()
    b.status.mockRejectedValueOnce(new Error('Worker gone'))
    await section.refresh()
    expect(shown()).toEqual({ phase: 'failed' })
    section.selectProject('/work/gone')
    await section.refresh()
    expect(shown()).toMatchObject({ phase: 'ready', stale: false })
    expect(section.hooks.contextModeProject.getSnapshot()).toBeUndefined()
    const [project] = STATUS.workspaces
    section.selectProject(project?.directory)
    await section.refresh()
    expect(section.hooks.contextModeProject.getSnapshot()).toBe(project?.directory)
    b.status.mockResolvedValueOnce({ ok: false, error: new Error('unavailable') } as never)
    await section.refresh()
    expect(shown()).toMatchObject({ phase: 'ready', status: STATUS, stale: true })
    const late = Promise.withResolvers<{ ok: true; value: Status }>()
    b.status.mockReturnValueOnce(late.promise)
    const superseded = section.refresh()
    await section.refresh()
    late.resolve({ ok: true, value: { ...STATUS, version: 'old' } })
    await superseded
    expect(shown()).toMatchObject({ status: { version: '2.2.22' } })
  } finally {
    await b.ctx.fiber.dispose()
  }
})
