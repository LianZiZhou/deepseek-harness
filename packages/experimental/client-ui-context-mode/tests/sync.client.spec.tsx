// @vitest-environment jsdom
/** The data sync section: staged switches and policy, shared databases with their directories, deletion, and conflict settling. */
import { act, cleanup, fireEvent, render, screen, waitFor, within, type BoundFunctions, type queries } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type {
  SharedDatabase, SharedDeleteBlock, SyncConflict, SyncConflictSide, SyncDirectory, SyncOverview, SyncResolution,
} from '@deepseek-ai/dsh-context-mode/types'
import { afterEach, expect, it, vi } from 'vitest'
import { ContextModeSettings, type ContextModeSettingsProps } from '../src/client/ContextModeSettings.tsx'
import type { StatusView } from '../src/client/ContextModeStatus.tsx'
import { en } from '../src/client/locales.ts'
import { ContextModeSettingsForm, type ContextModeSettingsValues } from '../src/client/settings-form.ts'
import type { SyncFocus, SyncView } from '../src/client/sync.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
})

const HOME = '/home/me'
const APP = `${HOME}/work/app`
const SITE = `${HOME}/work/site`
const NEW = `${HOME}/work/new`

const VALUES: ContextModeSettingsValues = {
  enabledByDefault: true, projectOverrides: [], syncByDefault: false, syncOverrides: [{ directory: APP, enabled: true }], syncConflicts: 'ask',
  gate: true, instructions: true, executionTools: true, replaceTriggerBytes: 4096,
}
/** Saved as syncing, with its own database. */
const synced: SyncDirectory = {
  directory: APP, enabled: true, running: false, databaseKey: 'a1', lastSyncAt: 1000, received: 3, sent: 5, conflicts: 0,
}
/** Follows the default, which is off. */
const idle: SyncDirectory = { directory: SITE, enabled: false, running: false, databaseKey: 'b2', received: 0, sent: 0, conflicts: 0 }
/** Opened in DSH but not indexed yet, so no shared database matches it. */
const fresh: SyncDirectory = { directory: NEW, enabled: false, running: false, received: 0, sent: 0, conflicts: 0 }
const appDb: SharedDatabase = {
  key: 'a1', bytes: 2048, updatedAt: 2000,
  contents: {
    schemaVersion: 4, sources: 12, events: 340, agents: ['claude-code', 'opencode'],
    worktrees: [{ path: APP, exists: true, sources: 8, events: 300 }, { path: `${HOME}/work/app-old`, exists: false, sources: 4, events: 40 }],
  },
}
const siteDb: SharedDatabase = {
  key: 'b2', bytes: 512, updatedAt: 1500,
  contents: { schemaVersion: 4, sources: 1, events: 2, agents: ['codex'], worktrees: [{ path: SITE, exists: true, sources: 1, events: 2 }] },
}
/** No DSH directory matches it and it cannot be read; the Host lists it first as the most recently changed. */
const brokenDb: SharedDatabase = { key: 'c3', bytes: 100, updatedAt: 3000, error: 'file is not a database' }
const STATUS: StatusView = {
  phase: 'ready', today: '2025-03-31', home: HOME, stale: false, status: { version: '2.2.22', storageDir: '/data/context-mode', workspaces: [] },
}

function shown(more: Partial<SyncOverview> = {}, stale = false): SyncView {
  return {
    phase: 'ready', home: HOME, stale,
    overview: {
      sharedDir: `${HOME}/.context-mode`, detected: true, schemaVersion: 4, databases: [brokenDb, appDb, siteDb], directories: [synced, idle], ...more,
    },
  }
}

interface Drawn {
  sync?: SyncView
  status?: StatusView
  /** The directory an offer link named. */
  focus?: SyncFocus
  /** Saved settings that differ from {@link VALUES}. */
  values?: Partial<ContextModeSettingsValues>
  writable?: boolean
}

function draw(options: Drawn = {}) {
  const value = { ...VALUES, ...options.values }
  const source = createSnapshotStore<ConfigFormSnapshot<ContextModeSettingsValues>>({
    status: 'ready', value, revision: 7, writable: options.writable ?? true, base: value, user: {},
  })
  const mutate = vi.fn(async () => true)
  const { hooks, ...actions } = new ContextModeSettingsForm({ ...source, mutate }).inject()
  const sync = createSnapshotStore(options.sync ?? shown())
  const status = createSnapshotStore(options.status ?? STATUS)
  const focus = createSnapshotStore(options.focus)
  const operations = {
    refreshSync: vi.fn(async () => {}),
    syncNow: vi.fn(async (_directory: string) => {}),
    readConflicts: vi.fn(async (_directory: string): Promise<readonly SyncConflict[]> => []),
    resolveConflicts: vi.fn(async (_directory: string, _resolutions: readonly SyncResolution[]) => 0),
    deleteShared: vi.fn(async (_key: string): Promise<SharedDeleteBlock | undefined> => undefined),
    syncFocused: vi.fn(() => {
      const at = focus.getSnapshot()
      if (at !== undefined) focus.set({ ...at, pending: false })
    }),
  }
  const props = {
    ...actions, ...operations, view: 'page', t: makeTranslate(en),
    refresh: async () => {}, report: async () => '', purge: async () => {}, selectProject: () => {},
    useContextModeForm: bindSnapshotSelector(hooks.contextModeForm),
    useContextModeStatus: bindSnapshotSelector(status),
    useContextModeProject: bindSnapshotSelector(createSnapshotStore<string | undefined>(undefined)),
    useContextModeSync: bindSnapshotSelector(sync),
    useContextModeSyncFocus: bindSnapshotSelector(focus),
  } as ContextModeSettingsProps
  render(<ContextModeSettings {...props} />)
  return { ...operations, mutate, source, sync, status }
}

type Scope = BoundFunctions<typeof queries>

const section = () => within(screen.getByRole('region', { name: en.syncTitle }))
const toggle = (name: string) => section().getByRole('switch', { name: `Sync ${name}` })
const directory = (name: string) => within(toggle(name).closest('li') as HTMLElement)
/** A database's line; a directory under it carries the same path as its own title. */
const database = (title: string) => section().getAllByTitle(title).find(node => node.tagName === 'BUTTON') as HTMLElement
const databaseItem = (title: string) => within(database(title).closest('li') as HTMLElement)
const listed = () => section().getAllByRole('button').filter(node => node.hasAttribute('aria-controls')).map(node => node.getAttribute('title'))
const metric = (scope: Scope, label: string) => scope.getByText(label, { selector: 'dt' }).nextElementSibling?.textContent
const moment = (at: number) => new Intl.DateTimeFormat(en.dateLocale, { dateStyle: 'medium', timeStyle: 'short' }).format(at)
const dialog = () => within(screen.getByRole('dialog'))
const apply = (count: number) => dialog().getByRole('button', { name: `Apply choices: ${count}` })
const keep = (label: string, name: string) =>
  within(dialog().getByRole('radiogroup', { name: `Text to keep for ${label}` })).getByRole('radio', { name })
/** jsdom has no AnimationEvent, so React listens for the prefixed name. */
const ended = (node: Element) => {
  for (const type of ['animationend', 'webkitAnimationEnd']) fireEvent(node, new Event(type, { bubbles: true }))
}
const settle = (name: string) => fireEvent.click(directory(name).getByRole('button', { name: en.syncResolve }))

const side = (agent: string, text: string, more: Partial<SyncConflictSide> = {}): SyncConflictSide =>
  ({ bytes: text.length, createdAt: 5000, agent, text, truncated: false, ...more })
const file: SyncConflict = {
  id: 'c1', kind: 'path', label: `${APP}/notes.md`, detectedAt: 9000,
  dsh: side('opencode', 'alpha\nfrom dsh\n'), shared: side('claude-code', 'alpha\nfrom claude\n'),
}
/** The shared text is longer than the Host sends. */
const page: SyncConflict = {
  id: 'c2', kind: 'url', label: 'https://example.com/guide', detectedAt: 9000,
  dsh: side('opencode', 'short'), shared: side('codex', 'long', { bytes: 80_000, truncated: true }),
}
const conflicted = (): SyncView => shown({ directories: [{ ...synced, conflicts: 2 }, idle] })

it('reads the shared directory when the page opens and tells loading, failed, missing, and empty readings apart', () => {
  const b = draw({ sync: { phase: 'loading' } })
  expect(b.refreshSync).toHaveBeenCalledOnce()
  expect(section().getByRole('status', { name: en.loading })).toBeTruthy()
  expect(section().queryByRole('button', { name: en.refresh })).toBeNull()
  // The default and the policy do not depend on the reading.
  expect(section().getByRole('switch', { name: en.syncByDefault }).hasAttribute('disabled')).toBe(false)
  act(() => { b.sync.set({ phase: 'failed' }) })
  expect(section().getByText(en.syncLoadFailed)).toBeTruthy()
  fireEvent.click(section().getByRole('button', { name: en.retry }))
  expect(b.refreshSync).toHaveBeenCalledTimes(2)
  act(() => { b.sync.set(shown({ detected: false, databases: [], directories: [] })) })
  expect(section().getByText(en.syncNotDetected.replace('{path}', '~/.context-mode'))).toBeTruthy()
  act(() => { b.sync.set(shown({ databases: [], directories: [] })) })
  expect(section().getByText(en.syncNoDatabases)).toBeTruthy()
})

it('keeps the earlier list when a refresh fails and locks the refresh while one runs', async () => {
  const b = draw()
  act(() => { b.sync.set(shown({}, true)) })
  expect(section().getByText(en.syncRefreshFailed)).toBeTruthy()
  expect(toggle('app')).toBeTruthy()
  const refresh = () => section().getByRole('button', { name: en.refresh })
  const reading = Promise.withResolvers<undefined>()
  b.refreshSync.mockImplementationOnce(async () => { await reading.promise })
  fireEvent.click(refresh())
  expect(refresh().hasAttribute('disabled')).toBe(true)
  await act(async () => { reading.resolve(undefined) })
  expect(refresh().hasAttribute('disabled')).toBe(false)
})

it('lists databases that sync with a DSH directory first and opens one at a time', () => {
  draw()
  expect(section().getByRole('heading', { name: `${en.syncDatabases}3` })).toBeTruthy()
  expect(listed()).toEqual([APP, SITE, 'c3'])
  expect(databaseItem('c3').getByText(en.syncUnreadable)).toBeTruthy()
  expect(database(APP).textContent).toContain('2.0KB')
  fireEvent.click(database(APP))
  const details = databaseItem(APP)
  expect(metric(details, en.sources)).toBe('12')
  expect(metric(details, en.syncEvents)).toBe('340')
  expect(details.getByText(`Last changed: ${moment(2000)}`)).toBeTruthy()
  // DSH writes under the name OpenCode uses.
  expect(details.getByText('Written by: Claude Code and DSH or OpenCode')).toBeTruthy()
  expect(details.getByText('Location: ~/.context-mode/projects/a1')).toBeTruthy()
  const removed = within(details.getByText('~/work/app-old').closest('li') as HTMLElement)
  expect(removed.getByText(en.syncWorktreeMissing)).toBeTruthy()
  expect(removed.getByText('Sources: 4 · Events: 40')).toBeTruthy()
  fireEvent.click(database('c3'))
  expect(database(APP).getAttribute('aria-expanded')).toBe('false')
  expect(databaseItem('c3').getByRole('alert').textContent).toBe('file is not a database')
  fireEvent.click(database('c3'))
  expect(database('c3').getAttribute('aria-expanded')).toBe('false')
})

it('folds directories without a shared database until asked for, and opens the fold when no database is listed', () => {
  draw({ sync: shown({ directories: [synced, idle, fresh] }) })
  const fold = () => section().getByRole('button', { name: `${en.syncLoose}1` })
  expect(section().queryByRole('switch', { name: 'Sync new' })).toBeNull()
  fireEvent.click(fold())
  expect(directory('new').getByText(en.syncOff)).toBeTruthy()
  fireEvent.click(fold())
  expect(section().queryByRole('switch', { name: 'Sync new' })).toBeNull()
  cleanup()
  // A directory whose database is gone from the shared directory is listed with the ones that never had one.
  draw({ sync: shown({ databases: [], directories: [fresh, synced] }) })
  expect(section().getByRole('button', { name: `${en.syncLoose}2` }).getAttribute('aria-expanded')).toBe('true')
  expect(toggle('new')).toBeTruthy()
  expect(toggle('app')).toBeTruthy()
})

it('stages the default, the conflict policy, and a directory switch, and saves them together', async () => {
  const b = draw()
  expect(screen.queryByRole('button', { name: en.save })).toBeNull()
  expect(toggle('app').getAttribute('aria-checked')).toBe('true')
  expect(toggle('site').getAttribute('aria-checked')).toBe('false')
  expect(directory('site').getByText(en.syncOff)).toBeTruthy()
  fireEvent.click(section().getByRole('switch', { name: en.syncByDefault }))
  // A directory without its own setting follows the default, and nothing syncs before the save.
  expect(toggle('site').getAttribute('aria-checked')).toBe('true')
  expect(directory('site').getByText(en.syncStartsOnSave)).toBeTruthy()
  expect(directory('site').queryByRole('button', { name: en.syncNow })).toBeNull()
  fireEvent.click(toggle('app'))
  expect(directory('app').getByText(en.syncStopsOnSave)).toBeTruthy()
  expect(directory('app').getByRole('button', { name: en.syncNow })).toBeTruthy()
  expect(directory('app').getByText(en.custom)).toBeTruthy()
  fireEvent.click(directory('app').getByRole('button', { name: en.inherit }))
  expect(toggle('app').getAttribute('aria-checked')).toBe('true')
  expect(directory('app').queryByText(en.custom)).toBeNull()
  expect(section().getByText(en.syncPolicyAskHint)).toBeTruthy()
  fireEvent.click(section().getByRole('radio', { name: en.syncPolicyAgent }))
  expect(section().getByText(en.syncPolicyAgentHint)).toBeTruthy()
  expect(b.mutate).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: en.save }))
  await waitFor(() => { expect(b.mutate).toHaveBeenCalledExactlyOnceWith([
    { op: 'set', path: ['syncByDefault'], value: true },
    { op: 'set', path: ['syncOverrides'], value: [] },
    { op: 'set', path: ['syncConflicts'], value: 'agent' },
  ], 7) })
})

it('has nothing to save after a directory returns to its saved choice', () => {
  draw()
  fireEvent.click(toggle('app'))
  expect(screen.getByText(en.unsaved)).toBeTruthy()
  fireEvent.click(toggle('app'))
  expect(screen.queryByText(en.unsaved)).toBeNull()
  expect(directory('app').queryByText(en.syncStopsOnSave)).toBeNull()
})

it('reads the sync state again once the Host applies a saved switch, and not for an unrelated setting', () => {
  const { refreshSync, source } = draw()
  const before = source.getSnapshot()
  const calls = refreshSync.mock.calls.length
  act(() => { source.set({ ...before, value: { ...VALUES, gate: false } }) })
  expect(refreshSync).toHaveBeenCalledTimes(calls)
  act(() => { source.set({ ...before, value: { ...VALUES, syncOverrides: [] } }) })
  expect(refreshSync).toHaveBeenCalledTimes(calls + 1)
})

it('withholds the switch where context-mode itself is off, and locks every staged control on a read-only page', () => {
  draw({ values: { projectOverrides: [{ directory: SITE, enabled: false }], syncByDefault: true } })
  expect(toggle('site').hasAttribute('disabled')).toBe(true)
  expect(toggle('site').getAttribute('aria-checked')).toBe('false')
  expect(directory('site').getByText(en.syncNeedsContextMode)).toBeTruthy()
  expect(toggle('app').hasAttribute('disabled')).toBe(false)
  cleanup()
  draw({ writable: false })
  expect(section().getByRole('switch', { name: en.syncByDefault }).hasAttribute('disabled')).toBe(true)
  expect(section().getByRole('radio', { name: en.syncPolicyAgent }).hasAttribute('disabled')).toBe(true)
  expect(toggle('app').hasAttribute('disabled')).toBe(true)
  expect(directory('app').getByRole('button', { name: en.inherit }).hasAttribute('disabled')).toBe(true)
  // Syncing acts on the saved setting, which a read-only page still has.
  expect(directory('app').getByRole('button', { name: en.syncNow }).hasAttribute('disabled')).toBe(false)
})

it('syncs a saved directory on request and reports a refused request, each failed merge, and a merge that is running', async () => {
  const b = draw()
  const now = () => directory('app').getByRole('button', { name: en.syncNow })
  expect(directory('app').getByText(`Last synced ${moment(1000)} · received 3, sent 5`)).toBeTruthy()
  const merge = Promise.withResolvers<undefined>()
  b.syncNow.mockImplementationOnce(async () => { await merge.promise })
  fireEvent.click(now())
  expect(b.syncNow).toHaveBeenCalledExactlyOnceWith(APP)
  expect(directory('app').getByText(en.syncRunning)).toBeTruthy()
  expect(now().hasAttribute('disabled')).toBe(true)
  await act(async () => { merge.resolve(undefined) })
  expect(now().hasAttribute('disabled')).toBe(false)
  b.syncNow.mockRejectedValueOnce(new Error('Synchronization is off for this directory.'))
  fireEvent.click(now())
  expect((await directory('app').findByRole('alert')).textContent).toBe(en.syncRequestFailed)
  for (const [reason, text] of [['version', en.syncFailedVersion], ['busy', en.syncFailedBusy], ['unreadable', en.syncFailedUnreadable]] as const) {
    act(() => { b.sync.set(shown({ directories: [{ ...synced, failure: { reason, at: 2000, message: 'raw engine text' } }, idle] })) })
    expect(directory('app').getByText(text)).toBeTruthy()
    expect(directory('app').queryByText('raw engine text')).toBeNull()
  }
  act(() => { b.sync.set(shown({ directories: [{ ...synced, running: true, conflicts: 1 }, idle] })) })
  expect(directory('app').getByText(en.syncRunning)).toBeTruthy()
  expect(now().hasAttribute('disabled')).toBe(true)
  expect(directory('app').getByRole('button', { name: en.syncResolve }).hasAttribute('disabled')).toBe(true)
  const { lastSyncAt: _first, ...unsynced } = synced
  act(() => { b.sync.set(shown({ directories: [unsynced, idle] })) })
  expect(directory('app').getByText(en.syncNever)).toBeTruthy()
})

it('deletes a shared database only after confirmation and says why one is kept', async () => {
  const b = draw()
  fireEvent.click(database(SITE))
  const remove = () => databaseItem(SITE).getByRole('button', { name: en.syncDelete })
  const confirm = () => fireEvent.click(screen.getByRole('button', { name: en.syncDeleteYes }))
  fireEvent.click(remove())
  const asked = screen.getByRole('dialog', { name: 'Delete the shared database of site?' })
  expect(asked.textContent).toContain('~/.context-mode/projects/b2')
  fireEvent.click(within(asked).getByRole('button', { name: en.purgeNo }))
  expect(b.deleteShared).not.toHaveBeenCalled()
  fireEvent.click(remove())
  confirm()
  await waitFor(() => { expect(b.deleteShared).toHaveBeenCalledExactlyOnceWith('b2') })
  expect(screen.queryByRole('dialog')).toBeNull()
  await waitFor(() => { expect(remove().hasAttribute('disabled')).toBe(false) })
  // Another program opened the database after the list was read.
  b.deleteShared.mockResolvedValueOnce('open')
  fireEvent.click(remove())
  confirm()
  expect((await databaseItem(SITE).findByRole('alert')).textContent).toBe(en.syncDeleteOpen)
  expect(remove().hasAttribute('disabled')).toBe(true)
  act(() => { b.sync.set(shown({ databases: [brokenDb, appDb, { ...siteDb, deleteBlocked: 'syncing' }] })) })
  expect(databaseItem(SITE).getByText(en.syncDeleteSyncing)).toBeTruthy()
  expect(databaseItem(SITE).queryByRole('alert')).toBeNull()
  expect(remove().hasAttribute('disabled')).toBe(true)
  act(() => { b.sync.set(shown()) })
  b.deleteShared.mockRejectedValueOnce(new Error('EACCES'))
  fireEvent.click(remove())
  confirm()
  expect((await databaseItem(SITE).findByRole('alert')).textContent).toBe(en.syncDeleteFailed)
  expect(remove().hasAttribute('disabled')).toBe(false)
})

it('compares both texts, applies the chosen side, and reads again while conflicts remain', async () => {
  const b = draw({ sync: conflicted() })
  expect(directory('app').getByText('Conflicts: 2')).toBeTruthy()
  const reading = Promise.withResolvers<readonly SyncConflict[]>()
  b.readConflicts.mockReturnValueOnce(reading.promise)
  settle('app')
  expect(screen.getByRole('dialog', { name: 'Conflicts in app' })).toBeTruthy()
  expect(dialog().getByRole('status', { name: en.conflictLoading })).toBeTruthy()
  await act(async () => { reading.resolve([file, page]) })
  expect(b.readConflicts).toHaveBeenCalledExactlyOnceWith(APP)
  expect(dialog().getAllByText(new RegExp(`^DSH or OpenCode · ${moment(5000)} · `, 'u'))).toHaveLength(2)
  expect(dialog().getByText(/^Claude Code · /u)).toBeTruthy()
  expect(dialog().getByText(/^Codex · .+, shown in part$/u)).toBeTruthy()
  expect(dialog().getByText(en.conflictLegend)).toBeTruthy()
  expect(dialog().getByText(en.conflictLegendCut)).toBeTruthy()
  const text = screen.getByRole('dialog').textContent
  expect(text).toContain('from dsh')
  expect(text).toContain('from claude')
  expect(apply(0).hasAttribute('disabled')).toBe(true)
  fireEvent.click(keep(file.label, en.sideDsh))
  b.resolveConflicts.mockResolvedValueOnce(1)
  b.readConflicts.mockResolvedValueOnce([page])
  fireEvent.click(apply(1))
  await waitFor(() => { expect(b.readConflicts).toHaveBeenCalledTimes(2) })
  expect(b.resolveConflicts).toHaveBeenCalledExactlyOnceWith(APP, [{ id: 'c1', keep: 'dsh' }])
  expect(await dialog().findByText('All conflicts: 1')).toBeTruthy()
  // Earlier choices do not carry over to the new reading.
  expect(apply(0)).toBeTruthy()
  fireEvent.click(dialog().getByRole('button', { name: en.conflictAllShared }))
  fireEvent.click(apply(1))
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(b.resolveConflicts).toHaveBeenLastCalledWith(APP, [{ id: 'c2', keep: 'shared' }])
})

it('chooses one side for every conflict, leaves one for later, and keeps the choices when applying fails', async () => {
  const b = draw({ sync: conflicted() })
  b.readConflicts.mockRejectedValueOnce(new Error('Worker gone'))
  settle('app')
  expect((await dialog().findByRole('alert')).textContent).toBe(en.conflictLoadFailed)
  b.readConflicts.mockResolvedValueOnce([file, page])
  fireEvent.click(dialog().getByRole('button', { name: en.retry }))
  await dialog().findByRole('radiogroup', { name: `Text to keep for ${file.label}` })
  fireEvent.click(dialog().getByRole('button', { name: en.conflictAllDsh }))
  expect(keep(page.label, en.sideDsh).getAttribute('aria-checked')).toBe('true')
  fireEvent.click(keep(page.label, en.conflictLater))
  expect(apply(1)).toBeTruthy()
  fireEvent.click(keep(page.label, en.sideShared))
  b.resolveConflicts.mockRejectedValueOnce(new Error('Synchronization is off for this directory.'))
  fireEvent.click(apply(2))
  expect((await dialog().findByRole('alert')).textContent).toBe(en.conflictApplyFailed)
  expect(b.resolveConflicts).toHaveBeenCalledExactlyOnceWith(APP, [{ id: 'c1', keep: 'dsh' }, { id: 'c2', keep: 'shared' }])
  expect(apply(2).hasAttribute('disabled')).toBe(false)
  fireEvent.click(dialog().getByRole('button', { name: en.purgeNo }))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('hands conflicts to the agent as a staged policy change', async () => {
  const b = draw({ sync: conflicted() })
  b.readConflicts.mockResolvedValue([file])
  settle('app')
  expect(await dialog().findByText(en.conflictAgentOffer)).toBeTruthy()
  fireEvent.click(dialog().getByRole('button', { name: en.conflictHandOver }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(section().getByRole('radio', { name: en.syncPolicyAgent }).getAttribute('aria-checked')).toBe('true')
  expect(b.resolveConflicts).not.toHaveBeenCalled()
  settle('app')
  expect(await dialog().findByText(en.conflictAgentUnsaved)).toBeTruthy()
  expect(dialog().queryByRole('button', { name: en.conflictHandOver })).toBeNull()
  fireEvent.click(dialog().getByRole('button', { name: en.purgeNo }))
  fireEvent.click(screen.getByRole('button', { name: en.save }))
  await waitFor(() => { expect(b.mutate).toHaveBeenCalledExactlyOnceWith([{ op: 'set', path: ['syncConflicts'], value: 'agent' }], 7) })
  cleanup()
  // Once saved, the row and the dialog say who settles them; choosing here stays possible.
  const saved = draw({ sync: conflicted(), values: { syncConflicts: 'agent' } })
  saved.readConflicts.mockResolvedValue([file])
  expect(directory('app').getByText('Conflicts: 2, left to the agent')).toBeTruthy()
  settle('app')
  expect(await dialog().findByText(en.conflictAgentOn)).toBeTruthy()
  expect(keep(file.label, en.sideDsh).hasAttribute('disabled')).toBe(false)
})

it('scrolls to the directory the offer named once the readings and the layout settle, and flashes it', async () => {
  const scroll = vi.fn<(options: ScrollIntoViewOptions) => void>()
  HTMLElement.prototype.scrollIntoView = scroll
  const motion = vi.fn(() => ({ matches: false }))
  vi.stubGlobal('matchMedia', motion)
  const b = draw({ focus: { directory: NEW, databaseKey: 'b2', pending: true }, sync: { phase: 'loading' }, status: { phase: 'loading' } })
  act(() => { b.sync.set(shown()) })
  // The sections above still change height.
  expect(b.syncFocused).not.toHaveBeenCalled()
  // The newly opened page is still changing height.
  let top = 900
  const place = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, top -= 50, 0, 0))
  act(() => { b.status.set(STATUS) })
  await vi.waitFor(() => { expect(place.mock.calls.length).toBeGreaterThan(8) })
  expect(scroll).not.toHaveBeenCalled()
  place.mockRestore()
  const row = toggle('new').closest('li') as HTMLElement
  await waitFor(() => { expect(row.hasAttribute('data-flash')).toBe(true) })
  expect(b.syncFocused).toHaveBeenCalledOnce()
  expect(scroll.mock.contexts).toEqual([row])
  expect(scroll).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' })
  expect(document.activeElement).toBe(row)
  // The Host matches a directory with its database only after DSH indexes it; the offer already knows the match.
  expect(databaseItem(SITE).getByRole('switch', { name: 'Sync new' })).toBeTruthy()
  // An animation inside the row does not end the flash.
  ended(toggle('new'))
  expect(row.hasAttribute('data-flash')).toBe(true)
  ended(row)
  expect(row.hasAttribute('data-flash')).toBe(false)
  fireEvent.click(toggle('new'))
  expect(directory('new').getByText(en.syncStartsOnSave)).toBeTruthy()
  act(() => { b.sync.set(shown({ directories: [synced, idle, fresh] }, true)) })
  expect(databaseItem(SITE).getByRole('switch', { name: 'Sync new' })).toBeTruthy()
  expect(b.syncFocused).toHaveBeenCalledOnce()
  cleanup()
  // Reduced motion jumps instead of scrolling.
  motion.mockReturnValue({ matches: true })
  draw({ focus: { directory: APP, databaseKey: 'a1', pending: true } })
  await waitFor(() => { expect(scroll).toHaveBeenLastCalledWith({ block: 'center', behavior: 'auto' }) })
})

it('moves to the section heading when the list the offer points into cannot be read', () => {
  const b = draw({ focus: { directory: NEW, databaseKey: 'b2', pending: true }, sync: { phase: 'failed' } })
  expect(b.syncFocused).toHaveBeenCalledOnce()
  expect(document.activeElement).toBe(section().getByRole('heading', { name: en.syncTitle }))
})
