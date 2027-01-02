/** The Remote, the page entry, and the offer entry follow Client plugin disposal and call the mounted Remote. */
import assert from 'node:assert/strict'
import { Context, Service } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { ContextModeStatus as Status, SharedDatabase, SyncConflict, SyncDirectory, SyncOffer, SyncOverview } from '@deepseek-ai/dsh-context-mode/types'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { expect, it, vi } from 'vitest'
import { ContextModeSettings } from '../src/client/ContextModeSettings.tsx'
import type { ContextModeStatusInjected } from '../src/client/ContextModeStatus.tsx'
import { BUNDLE, inject, mountContextMode } from '../src/client/mount.ts'
import type { ContextModeFormInjected, ContextModeSettingsValues } from '../src/client/settings-form.ts'
import { SyncOfferNotice } from '../src/client/SyncOfferNotice.tsx'
import type { ContextModeSyncInjected, SyncOfferInjected } from '../src/client/sync.ts'

const REMOTE: TypertRemoteContribution = { package: '@deepseek-ai/dsh-context-mode', descriptors: [] }
const STATUS: Status = {
  version: '2.2.22',
  storageDir: '/home/me/.dsh/context-mode',
  workspaces: [{ directory: '/work/app', replaced: 2, originalBytes: 40_000, pointerBytes: 400, updatedAt: 1 }],
}
const VALUES: ContextModeSettingsValues = {
  enabledByDefault: true, projectOverrides: [], syncByDefault: false, syncOverrides: [], syncConflicts: 'ask',
  gate: true, executionTools: true, instructions: true, replaceTriggerBytes: 4096,
}

const DIRECTORY: SyncDirectory = { directory: '/work/app', enabled: true, running: false, databaseKey: 'a1', received: 0, sent: 0, conflicts: 0 }
const DATABASE: SharedDatabase = { key: 'a1', bytes: 2048, updatedAt: 1 }
const OVERVIEW: SyncOverview = {
  sharedDir: '/home/me/.context-mode', detected: true, schemaVersion: 4, databases: [DATABASE], directories: [DIRECTORY],
}
const CONFLICT: SyncConflict = {
  id: 'c1', kind: 'path', label: '/work/app/notes.md', detectedAt: 1,
  dsh: { bytes: 1, createdAt: 1, agent: 'opencode', text: 'a', truncated: false },
  shared: { bytes: 1, createdAt: 1, agent: 'codex', text: 'b', truncated: false },
}
/** The Host's answer when synchronization is off for the directory, among other refusals. */
const REFUSED = { code: 'contextMode/unavailable', message: 'Synchronization is off for this directory.', details: { reason: 'off' } }

type Reply = { ok: true; value: string } | { ok: false; error: Error }
type Answer<T> = { ok: true; value: T } | { ok: false; error: { code: string; message: string; details: object } }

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
  const syncOverview = vi.fn(async (_signal: AbortSignal): Promise<Answer<SyncOverview>> => ({ ok: true, value: OVERVIEW }))
  const syncNow = vi.fn(async (_request: object, _signal: AbortSignal): Promise<Answer<SyncDirectory>> => ({ ok: true, value: DIRECTORY }))
  const syncConflicts = vi.fn(async (_request: object, _signal: AbortSignal): Promise<Answer<readonly SyncConflict[]>> =>
    ({ ok: true, value: [CONFLICT] }))
  const resolveConflicts = vi.fn(async (_request: object, _signal: AbortSignal): Promise<Answer<SyncDirectory>> =>
    ({ ok: true, value: DIRECTORY }))
  const deleteSharedDatabase = vi.fn(async (_request: object, _signal: AbortSignal): Promise<Answer<undefined>> =>
    ({ ok: true, value: undefined }))
  const syncOffer = vi.fn(async (_request: object, _signal: AbortSignal): Promise<Answer<SyncOffer>> =>
    ({ ok: true, value: { show: true, databaseKey: 'a1' } }))
  const answerSyncOffer = vi.fn(async (_request: object, _signal: AbortSignal): Promise<Answer<undefined>> =>
    ({ ok: true, value: undefined }))
  const sync = { syncOverview, syncNow, syncConflicts, resolveConflicts, deleteSharedDatabase, syncOffer, answerSyncOffer }
  ctx.provide('remote:contextMode', { status, report, purge, ...sync })
  ctx.provide('locale', new LocaleRuntime(ctx))
  const snapshot: ConfigFormSnapshot<ContextModeSettingsValues> = { status: 'ready', value: VALUES, revision: 3, writable: true, base: {}, user: {} }
  const form = createSnapshotStore(snapshot)
  const mutate = vi.fn().mockResolvedValue(true)
  const get = vi.fn(() => ({ ...form, mutate }))
  ctx.provide('configForms', { get } as never)
  await ctx.use(SlotRegistry)
  ctx.slots.register({ name: 'root', children: {
    'plugins.bundle.config': { kind: 'keyed', scope: 'root' },
    'conversation.input.dock': { kind: 'list', scope: 'session' },
  } } as never, () => null)
  const injected = () => {
    const entry = ctx.slots.entries('plugins.bundle.config').find(candidate => candidate.component === ContextModeSettings)
    const value = entry?.inject?.()
    assert(value !== undefined && typeof value['hooks'] === 'object')
    return value
  }
  /** The offer entry's face; every Session reads the same one. */
  const offer = (): SyncOfferInjected => {
    const entry = ctx.slots.entries('conversation.input.dock').find(candidate => candidate.component === SyncOfferNotice)
    const value = entry?.inject?.('session' as never)
    assert(value !== undefined && typeof value['checkOffer'] === 'function')
    return value as Record<string, unknown> & SyncOfferInjected
  }
  return { ctx, unmount, status, report, purge, get, mutate, injected, offer, ...sync }
}

/** Mount the plugin and return the sync section's face with its current reading. */
async function mounted() {
  const b = await fixture()
  await b.ctx.use({ inject: [...inject], apply: ctx => mountContextMode(ctx, REMOTE) })
  const sync = b.injected() as Record<string, unknown> & ContextModeSyncInjected
  const shown = () => sync.hooks.contextModeSync.getSnapshot()
  /** Hold the next reading of the shared directory until the test releases it. */
  const hold = () => {
    const reading = Promise.withResolvers<Answer<SyncOverview>>()
    b.syncOverview.mockReturnValueOnce(reading.promise)
    return (value: SyncOverview) => { reading.resolve({ ok: true, value }) }
  }
  return { ...b, sync, shown, hold }
}

it('mounts usage and settings under the same bundle key and withdraws the entry and Remote together', async () => {
  const b = await fixture()
  const plugin = b.ctx.use({ inject: [...inject], apply: ctx => mountContextMode(ctx, REMOTE) })
  await plugin
  expect(b.get).toHaveBeenCalledExactlyOnceWith('context-mode')
  expect(b.ctx.slots.entries('plugins.bundle.config').find(entry => entry.component === ContextModeSettings))
    .toMatchObject({ options: { key: BUNDLE }, locale: 'contextMode' })
  // Above the other dock panels, farthest from the composer.
  expect(b.ctx.slots.entries('conversation.input.dock').find(entry => entry.component === SyncOfferNotice))
    .toMatchObject({ options: { id: 'context-mode.sync-offer', order: -20 }, locale: 'contextMode' })
  await plugin.dispose()
  expect(b.unmount).toHaveBeenCalledOnce()
  expect(b.ctx.slots.entries('plugins.bundle.config')).toEqual([])
  expect(b.ctx.slots.entries('conversation.input.dock')).toEqual([])
})

it('stages the threshold and rejects a value below the Host minimum', async () => {
  const b = await fixture()
  try {
    await b.ctx.use({ inject: [...inject], apply: ctx => mountContextMode(ctx, REMOTE) })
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
    await b.ctx.use({ inject: [...inject], apply: ctx => mountContextMode(ctx, REMOTE) })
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
    await b.ctx.use({ inject: [...inject], apply: ctx => mountContextMode(ctx, REMOTE) })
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

it('reads the shared directory, keeps the earlier list when a later reading fails, and drops a superseded reading', async () => {
  const b = await mounted()
  try {
    expect(b.shown()).toEqual({ phase: 'loading' })
    b.syncOverview.mockRejectedValueOnce(new Error('Worker gone'))
    await b.sync.refreshSync()
    expect(b.shown()).toEqual({ phase: 'failed' })
    await b.sync.refreshSync()
    expect(b.shown()).toEqual({ phase: 'ready', overview: OVERVIEW, home: '/home/me', stale: false })
    b.syncOverview.mockResolvedValueOnce({ ok: false, error: REFUSED })
    await b.sync.refreshSync()
    expect(b.shown()).toEqual({ phase: 'ready', overview: OVERVIEW, home: '/home/me', stale: true })
    const release = b.hold()
    const superseded = b.sync.refreshSync()
    await b.sync.refreshSync()
    release({ ...OVERVIEW, detected: false })
    await superseded
    expect(b.shown()).toMatchObject({ overview: { detected: true }, stale: false })
  } finally {
    await b.ctx.fiber.dispose()
  }
})

it('publishes the directory state an operation returns, then reads the databases again', async () => {
  const b = await mounted()
  try {
    await b.sync.refreshSync()
    const merged = { ...DIRECTORY, lastSyncAt: 50, received: 2, sent: 1 }
    b.syncNow.mockResolvedValueOnce({ ok: true, value: merged })
    let release = b.hold()
    await b.sync.syncNow('/work/app')
    expect(b.syncNow.mock.calls[0]?.[0]).toEqual({ directory: '/work/app' })
    expect(b.shown()).toMatchObject({ overview: { directories: [merged], databases: [DATABASE] } })
    release({ ...OVERVIEW, directories: [merged], databases: [{ ...DATABASE, bytes: 9000 }] })
    await vi.waitFor(() => { expect(b.shown()).toMatchObject({ overview: { databases: [{ bytes: 9000 }] } }) })
    // The first sync of a directory the Host had not listed adds its row.
    const added = { ...DIRECTORY, directory: '/work/new' }
    b.syncNow.mockResolvedValueOnce({ ok: true, value: added })
    release = b.hold()
    await b.sync.syncNow('/work/new')
    expect(b.shown()).toMatchObject({ overview: { directories: [merged, added] } })
    release(OVERVIEW)
    await vi.waitFor(() => { expect(b.shown()).toMatchObject({ overview: { directories: [DIRECTORY] } }) })
    await expect(b.sync.readConflicts('/work/app')).resolves.toEqual([CONFLICT])
    expect(b.syncConflicts.mock.calls[0]?.[0]).toEqual({ directory: '/work/app' })
    b.resolveConflicts.mockResolvedValueOnce({ ok: true, value: { ...DIRECTORY, conflicts: 1 } })
    release = b.hold()
    await expect(b.sync.resolveConflicts('/work/app', [{ id: 'c1', keep: 'dsh' }])).resolves.toBe(1)
    expect(b.resolveConflicts.mock.calls[0]?.[0]).toEqual({ directory: '/work/app', resolutions: [{ id: 'c1', keep: 'dsh' }] })
    expect(b.shown()).toMatchObject({ overview: { directories: [{ conflicts: 1 }] } })
    release(OVERVIEW)
    await vi.waitFor(() => { expect(b.shown()).toMatchObject({ overview: { directories: [DIRECTORY] } }) })
  } finally {
    await b.ctx.fiber.dispose()
  }
})

it('rejects an operation the Host refuses without changing the list', async () => {
  const b = await mounted()
  try {
    await b.sync.refreshSync()
    b.syncNow.mockResolvedValueOnce({ ok: false, error: REFUSED })
    await expect(b.sync.syncNow('/work/app')).rejects.toBe(REFUSED)
    b.syncConflicts.mockResolvedValueOnce({ ok: false, error: REFUSED })
    await expect(b.sync.readConflicts('/work/app')).rejects.toBe(REFUSED)
    b.resolveConflicts.mockResolvedValueOnce({ ok: false, error: REFUSED })
    await expect(b.sync.resolveConflicts('/work/app', [])).rejects.toBe(REFUSED)
    expect(b.syncOverview).toHaveBeenCalledOnce()
    expect(b.shown()).toEqual({ phase: 'ready', overview: OVERVIEW, home: '/home/me', stale: false })
  } finally {
    await b.ctx.fiber.dispose()
  }
})

it('removes a deleted database at once and returns why the Host kept one', async () => {
  const b = await mounted()
  try {
    await b.sync.refreshSync()
    const release = b.hold()
    await expect(b.sync.deleteShared('a1')).resolves.toBeUndefined()
    expect(b.deleteSharedDatabase.mock.calls[0]?.[0]).toEqual({ key: 'a1' })
    expect(b.shown()).toMatchObject({ overview: { databases: [], directories: [DIRECTORY] } })
    release(OVERVIEW)
    await vi.waitFor(() => { expect(b.shown()).toMatchObject({ overview: { databases: [DATABASE] } }) })
    for (const reason of ['syncing', 'open'] as const) {
      b.deleteSharedDatabase.mockResolvedValueOnce({
        ok: false, error: { code: 'contextMode/shared-in-use', message: 'The database is in use.', details: { key: 'a1', reason } },
      })
      await expect(b.sync.deleteShared('a1')).resolves.toBe(reason)
    }
    // A refusal means the list on screen is out of date.
    await vi.waitFor(() => { expect(b.syncOverview).toHaveBeenCalledTimes(4) })
    expect(b.shown()).toMatchObject({ overview: { databases: [DATABASE] } })
    b.deleteSharedDatabase.mockResolvedValueOnce({ ok: false, error: REFUSED })
    await expect(b.sync.deleteShared('a1')).rejects.toBe(REFUSED)
  } finally {
    await b.ctx.fiber.dispose()
  }
})

it('asks the Host each time a directory opens until the offer is answered, and answers through the link or the dismissal', async () => {
  const b = await mounted()
  try {
    const offer = b.offer()
    const offers = () => offer.hooks.contextModeOffers.getSnapshot()
    // A directory whose first ask got no answer is asked again.
    b.syncOffer.mockRejectedValueOnce(new Error('Worker gone'))
    offer.checkOffer('/work/app')
    expect(b.syncOffer.mock.calls[0]?.[0]).toEqual({ directory: '/work/app' })
    await vi.waitFor(() => {
      offer.checkOffer('/work/app')
      expect(b.syncOffer).toHaveBeenCalledTimes(2)
    })
    // One request at a time.
    offer.checkOffer('/work/app')
    expect(b.syncOffer).toHaveBeenCalledTimes(2)
    await vi.waitFor(() => { expect(offers()).toEqual({ '/work/app': { show: true, databaseKey: 'a1' } }) })
    // Turning context-mode off or sync on withdraws the offer the next time the directory opens.
    b.syncOffer.mockResolvedValueOnce({ ok: true, value: { show: false } })
    offer.checkOffer('/work/app')
    await vi.waitFor(() => { expect(offers()).toEqual({ '/work/app': { show: false } }) })
    offer.openSyncSettings('/work/app')
    expect(b.answerSyncOffer).not.toHaveBeenCalled()
    offer.checkOffer('/work/app')
    await vi.waitFor(() => { expect(offers()).toEqual({ '/work/app': { show: true, databaseKey: 'a1' } }) })
    expect(offer.hooks.contextModeNavigation.getSnapshot()).toBe(false)
    const openBundle = vi.fn()
    const navigation = b.ctx.use({ apply: (ctx: Context) => { ctx.provide('pluginNavigation', { openBundle } as never) } })
    await navigation
    await vi.waitFor(() => { expect(offer.hooks.contextModeNavigation.getSnapshot()).toBe(true) })

    offer.openSyncSettings('/work/app')

    expect(offers()).toEqual({ '/work/app': { show: false } })
    offer.checkOffer('/work/app')
    expect(b.syncOffer).toHaveBeenCalledTimes(4)
    expect(b.answerSyncOffer.mock.calls[0]?.[0]).toEqual({ directory: '/work/app' })
    expect(openBundle).toHaveBeenCalledExactlyOnceWith(BUNDLE)
    const focus = () => b.sync.hooks.contextModeSyncFocus.getSnapshot()
    expect(focus()).toEqual({ directory: '/work/app', databaseKey: 'a1', pending: true })
    b.sync.syncFocused()
    expect(focus()).toEqual({ directory: '/work/app', databaseKey: 'a1', pending: false })
    offer.checkOffer('/work/site')
    await vi.waitFor(() => { expect(offers()['/work/site']).toEqual({ show: true, databaseKey: 'a1' }) })
    // The notice closes even when the Host did not record the answer.
    b.answerSyncOffer.mockRejectedValueOnce(new Error('Worker gone'))
    // An answer given while the Host is still being asked is kept.
    offer.checkOffer('/work/site')
    offer.dismissOffer('/work/site')
    await vi.waitFor(() => { expect(b.answerSyncOffer).toHaveBeenCalledTimes(2) })
    expect(offers()['/work/site']).toEqual({ show: false })
    expect(b.answerSyncOffer.mock.calls[1]?.[0]).toEqual({ directory: '/work/site' })
    expect(openBundle).toHaveBeenCalledOnce()
    expect(focus()).toEqual({ directory: '/work/app', databaseKey: 'a1', pending: false })
    await navigation.dispose()
    expect(offer.hooks.contextModeNavigation.getSnapshot()).toBe(false)
  } finally {
    await b.ctx.fiber.dispose()
  }
})
