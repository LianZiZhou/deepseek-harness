// @vitest-environment jsdom
/** The settings page's figures, project rows, staged overrides, and per-project management. */
import { act, cleanup, fireEvent, render, screen, waitFor, within, type BoundFunctions, type queries } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { ContextModeStatus, WorkspaceTotals } from '@deepseek-ai/dsh-context-mode/types'
import { afterEach, expect, it, vi } from 'vitest'
import { ContextModeSettings, type ContextModeSettingsProps } from '../src/client/ContextModeSettings.tsx'
import type { StatusView } from '../src/client/ContextModeStatus.tsx'
import type { SyncFocus, SyncView } from '../src/client/sync.ts'
import { ContextModeSettingsForm, type ContextModeSettingsValues } from '../src/client/settings-form.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const app: WorkspaceTotals = {
  directory: '/work/app', replaced: 3, originalBytes: 1000, pointerBytes: 100, updatedAt: 3,
  calls: 9, sources: 2, chunks: 24, days: [
    { date: '2025-03-31', replaced: 1, originalBytes: 500, pointerBytes: 50 },
    { date: '2025-03-02', replaced: 1, originalBytes: 300, pointerBytes: 30 },
    { date: '2025-03-01', replaced: 1, originalBytes: 200, pointerBytes: 20 },
  ],
}
const docs: WorkspaceTotals = {
  directory: '/work/Dócs', replaced: 1, originalBytes: 100, pointerBytes: 80, updatedAt: 2,
  days: [
    { date: '2025-03-31', replaced: 1, originalBytes: 100, pointerBytes: 80 },
    { date: '2025-01-01', replaced: 0, originalBytes: 0, pointerBytes: 0 },
    { date: '2024-12-31', replaced: 0, originalBytes: 0, pointerBytes: 0 },
  ],
}
const empty = { directory: '/work/new', updatedAt: 0, originalBytes: 0, pointerBytes: 0, replaced: 0, purgeBlocked: true }
const values: ContextModeSettingsValues = {
  enabledByDefault: true, projectOverrides: [{ directory: docs.directory, enabled: true }],
  syncByDefault: false, syncOverrides: [], syncConflicts: 'ask',
  gate: true, instructions: true, executionTools: true, replaceTriggerBytes: 4096,
}
/** A sync section with nothing to list, so rows and switches on the page belong to the project list. */
const NO_SYNC: SyncView = {
  phase: 'ready', home: undefined, stale: false,
  overview: { sharedDir: '/home/me/.context-mode', detected: false, schemaVersion: 1, databases: [], directories: [] },
}

function ready(workspaces: ContextModeStatus['workspaces'], more: { stale?: boolean; home?: string } = {}): StatusView {
  const status = { version: '2.2.22', storageDir: '/data/context-mode', workspaces }
  return { phase: 'ready', today: '2025-03-31', home: undefined, stale: false, ...more, status }
}

function draw(status = ready([app, docs, empty]), view: 'page' | 'summary' = 'page', writable = true, user = {}) {
  const source = createSnapshotStore<ConfigFormSnapshot<ContextModeSettingsValues>>({
    status: 'ready', value: values, revision: 7, writable, base: values, user,
  })
  const mutate = vi.fn(async () => true)
  const form = new ContextModeSettingsForm({ ...source, mutate })
  const { hooks, ...actions } = form.inject()
  const state = createSnapshotStore(status)
  const selection = createSnapshotStore<string | undefined>(undefined)
  const refresh = vi.fn(async () => {})
  const report = vi.fn(async (directory: string, kind: string) => `${directory} ${kind}`)
  const purge = vi.fn(async (_directory: string) => {})
  const props = {
    ...actions, view, t: makeTranslate(en), refresh, report, purge,
    useContextModeForm: bindSnapshotSelector(hooks.contextModeForm),
    useContextModeStatus: bindSnapshotSelector(state),
    useContextModeProject: bindSnapshotSelector(selection),
    selectProject: (directory: string | undefined) => { selection.set(directory) },
    useContextModeSync: bindSnapshotSelector(createSnapshotStore(NO_SYNC)),
    useContextModeSyncFocus: bindSnapshotSelector(createSnapshotStore<SyncFocus | undefined>(undefined)),
    refreshSync: async () => {}, syncNow: async () => {}, readConflicts: async () => [], resolveConflicts: async () => 0,
    deleteShared: async () => undefined, syncFocused: () => {},
  } as ContextModeSettingsProps
  render(<ContextModeSettings {...props} />)
  return { refresh, report, purge, mutate, state }
}

type Scope = BoundFunctions<typeof queries>

const button = (name: string) => screen.getByRole('button', { name })
const click = (name: string) => fireEvent.click(button(name))
/** The usage section's refresh; the sync section has its own. */
const refreshUsage = () => within(screen.getByRole('region', { name: en.statusTitle })).getByRole('button', { name: en.refresh })
const row = (directory: string) => screen.getByTitle(directory)
const item = (directory: string) => within(row(directory).closest('li') as HTMLElement)
const toggle = (directory: string) => item(directory).getByRole('switch')
const usage = () => within(screen.getByRole('tabpanel'))
const period = (name: string) => fireEvent.click(screen.getByRole('tab', { name }))
const metric = (scope: Scope, label: string) => scope.getByText(label, { selector: 'dt' }).nextElementSibling?.textContent
const chart = (scope: Scope) => scope.getByRole('slider', { name: en.trend })
const readout = (scope: Scope) => chart(scope).getAttribute('aria-valuetext')
const directories = () => screen.getAllByRole('listitem').map(entry => within(entry).getByRole('switch').getAttribute('aria-label'))

it('reads usage only on the settings page, not in the bundle summary', async () => {
  const summary = draw(ready([]), 'summary')
  expect(screen.getByText(en.summary)).toBeTruthy()
  expect(summary.refresh).not.toHaveBeenCalled()
  cleanup()
  const b = draw()
  expect(b.refresh).toHaveBeenCalledOnce()
  expect(screen.getByText('context-mode 2.2.22 · /data/context-mode')).toBeTruthy()
  const reading = Promise.withResolvers<undefined>()
  b.refresh.mockImplementationOnce(async () => { await reading.promise })
  fireEvent.click(refreshUsage())
  expect(b.refresh).toHaveBeenCalledTimes(2)
  expect(refreshUsage().hasAttribute('disabled')).toBe(true)
  await act(async () => { reading.resolve(undefined) })
  expect(refreshUsage().hasAttribute('disabled')).toBe(false)
})

it('ignores a refresh that settles after the page closed', async () => {
  const b = draw()
  const reading = Promise.withResolvers<undefined>()
  b.refresh.mockImplementationOnce(async () => { await reading.promise })
  fireEvent.click(refreshUsage())
  cleanup()
  await act(async () => { reading.resolve(undefined) })
  expect(screen.queryByRole('button', { name: en.refresh })).toBeNull()
})

it('applies one period to the headline, the counts, the chart, and the project order', () => {
  draw(ready([docs, app, empty]))
  // 30 days: the 2025-03-01 record is one day too old.
  expect(usage().getByText('740B')).toBeTruthy()
  expect(usage().getByText('≈ 185 tokens')).toBeTruthy()
  expect(metric(usage(), en.percent)).toBe('82.2%')
  expect(metric(usage(), en.replaced)).toBe('3')
  expect(directories()).toEqual(['Use context-mode in app', 'Use context-mode in Dócs'])
  expect(readout(usage())).toBe('Mar 31 · 470B')
  period(en.week)
  expect(usage().getByText('470B', { selector: 'span:first-child' })).toBeTruthy()
  period(en.quarter)
  expect(usage().getByText('920B')).toBeTruthy()
  period(en.all)
  expect(metric(usage(), en.percent)).toBe('83.6%')
  expect(metric(usage(), en.original)).toBe('1.1KB')
})

it('shows a dash for call counts that some records lack instead of counting them as zero', () => {
  draw()
  period(en.all)
  expect(metric(usage(), en.calls)).toBe('—')
  fireEvent.click(row(app.directory))
  expect(metric(item(app.directory), en.calls)).toBe('9')
  expect(metric(item(app.directory), en.chunks)).toBe('24')
  expect(metric(item(app.directory), en.percent)).toBe('90%')
  fireEvent.click(row(docs.directory))
  expect(metric(item(docs.directory), en.sources)).toBe('—')
})

it('moves the chart readout by keyboard and pointer, and tells a day without a record from a zero', () => {
  draw()
  const plot = chart(usage())
  fireEvent.keyDown(plot, { key: 'ArrowLeft' })
  expect(readout(usage())).toBe(`Mar 30 · ${en.noRecord}`)
  fireEvent.keyDown(plot, { key: 'Home' })
  expect(readout(usage())).toBe('Mar 2 · 270B')
  fireEvent.keyDown(plot, { key: 'ArrowLeft' })
  fireEvent.keyDown(plot, { key: 'a' })
  expect(readout(usage())).toBe('Mar 2 · 270B')
  fireEvent.keyDown(plot, { key: 'ArrowRight' })
  expect(readout(usage())).toBe(`Mar 3 · ${en.noRecord}`)
  // The shorter period has no bar at the old position.
  fireEvent.keyDown(plot, { key: 'End' })
  period(en.week)
  expect(readout(usage())).toBe('Mar 31 · 470B')
  fireEvent.blur(plot)
  fireEvent.focus(plot)
  expect(plot.getAttribute('aria-valuenow')).toBe('6')
  fireEvent.pointerMove(plot, { clientX: 5 })
  expect(plot.getAttribute('aria-valuenow')).toBe('6')
  vi.spyOn(plot, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 70, 10))
  fireEvent.pointerMove(plot, { clientX: 5 })
  expect(readout(usage())).toBe(`Mar 25 · ${en.noRecord}`)
  fireEvent.pointerMove(plot, { clientX: 500 })
  expect(plot.getAttribute('aria-valuenow')).toBe('6')
  // The readout repeats the axis's end date only while a bar is active.
  expect(plot.textContent).toBe('470B Mar 31')
  fireEvent.pointerLeave(plot)
  expect(plot.textContent).toBe('')
})

it('puts several days in one bar when all time is longer than the chart', () => {
  draw()
  period(en.all)
  // 91 recorded days fill 46 bars, so the oldest bar covers the odd day.
  fireEvent.keyDown(chart(usage()), { key: 'Home' })
  expect(readout(usage())).toBe('Dec 31 · 0B')
  fireEvent.keyDown(chart(usage()), { key: 'ArrowRight' })
  expect(readout(usage())).toBe('Jan 1\u2009–\u20092 · 0B')
})

it('shows calls on a zero-savings row for the selected period', () => {
  const day = { date: '2025-03-15', calls: 7, replaced: 0, originalBytes: 0, pointerBytes: 0 }
  draw(ready([{ ...empty, updatedAt: 1, calls: 7, days: [day] }]))
  expect(metric(usage(), en.calls)).toBe('7')
  expect(metric(usage(), en.replaced)).toBe('0')
  expect(row(empty.directory).textContent).toContain('Calls: 7')
  period(en.week)
  expect(row(empty.directory).textContent).not.toContain('Calls: 7')
})

it('shows a failed first attempt without offering cleanup or counting it as usage', () => {
  const health = { failures: 2, lastFailureAt: 1000, reason: 'index' } as const
  draw(ready([{ ...empty, health }]))
  expect(screen.queryByText(en.empty)).toBeNull()
  expect(row(empty.directory).textContent).toContain('Indexing failed')
  fireEvent.click(row(empty.directory))
  expect(item(empty.directory).getByText('Failures this run: 2')).toBeTruthy()
  expect(item(empty.directory).getByText(en.noSuccess)).toBeTruthy()
  expect(screen.queryByText(en.unused)).toBeNull()
  expect(screen.queryByText(en.purge)).toBeNull()
})

it('keeps the failure count after a later success and distinguishes earlier history', () => {
  const health = { failures: 1, lastFailureAt: 100000, reason: 'processing', lastSuccessAt: 1 } as const
  const { state } = draw(ready([{ ...app, health }]))
  fireEvent.click(row(app.directory))
  expect(row(app.directory).textContent).toContain('Processing failed')
  const time = new Intl.DateTimeFormat(en.dateLocale, { dateStyle: 'medium', timeStyle: 'short' })
  expect(screen.getByText(`Last success: ${time.format(1)}`)).toBeTruthy()
  act(() => { state.set(ready([{ ...app, health: { ...health, lastSuccessAt: 200000 } }])) })
  expect(row(app.directory).textContent).toContain('Recovered')
  expect(screen.getByText('Failures this run: 1')).toBeTruthy()
  expect(screen.getByText(`Last success: ${time.format(200000)}`)).toBeTruthy()
})

it('says a period is quiet instead of drawing an empty chart', () => {
  draw(ready([{ ...app, days: [] }]))
  expect(usage().getByText(en.quiet)).toBeTruthy()
  expect(metric(usage(), en.percent)).toBe('—')
  period(en.all)
  expect(usage().getByText('900B')).toBeTruthy()
  expect(usage().getByText(en.quiet)).toBeTruthy()
})

it('opens one project at a time and shortens paths under the home directory', () => {
  draw(ready([app, docs], { home: '/work' }))
  expect(row(app.directory).textContent).toContain('~/')
  fireEvent.click(row(app.directory))
  expect(row(app.directory).getAttribute('aria-expanded')).toBe('true')
  fireEvent.click(row(docs.directory))
  expect(row(app.directory).getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(row(docs.directory))
  expect(row(docs.directory).getAttribute('aria-expanded')).toBe('false')
})

it('folds unused projects until asked for, matched, or selected', () => {
  const more = ['a', 'b', 'c'].map(name => ({ ...empty, directory: `/work/${name}` }))
  draw(ready([app, docs, empty, ...more]))
  expect(screen.queryByTitle(empty.directory)).toBeNull()
  const fold = screen.getByRole('button', { name: `${en.unusedProjects}4` })
  fireEvent.click(fold)
  fireEvent.click(row(empty.directory))
  expect(item(empty.directory).getByText(en.unused)).toBeTruthy()
  expect(screen.queryByRole('button', { name: en.doctor })).toBeNull()
  fireEvent.click(fold)
  expect(row(empty.directory)).toBeTruthy()
  fireEvent.click(row(empty.directory))
  expect(screen.queryByTitle(empty.directory)).toBeNull()
  const search = screen.getByRole('searchbox')
  fireEvent.change(search, { target: { value: 'docs WORK' } })
  expect(screen.getAllByRole('listitem')).toHaveLength(1)
  expect(row(docs.directory)).toBeTruthy()
  fireEvent.change(search, { target: { value: 'new' } })
  expect(row(empty.directory)).toBeTruthy()
  fireEvent.change(search, { target: { value: 'missing' } })
  expect(screen.getByText(en.noMatch)).toBeTruthy()
  expect(screen.queryByRole('switch', { name: en.enabledByDefault })).toBeNull()
})

it('switches projects in place, follows the default again on request, and saves everything together', async () => {
  const b = draw()
  expect(screen.queryByRole('button', { name: en.save })).toBeNull()
  fireEvent.click(screen.getByRole('switch', { name: en.enabledByDefault }))
  // Only the project with its own setting ignores the default.
  expect(toggle(app.directory).getAttribute('aria-checked')).toBe('false')
  expect(toggle(docs.directory).getAttribute('aria-checked')).toBe('true')
  fireEvent.click(toggle(app.directory))
  expect(item(app.directory).getByText(en.custom)).toBeTruthy()
  // Switching one project leaves the other override alone.
  fireEvent.click(toggle(app.directory))
  fireEvent.click(toggle(app.directory))
  expect(toggle(docs.directory).getAttribute('aria-checked')).toBe('true')
  fireEvent.click(row(docs.directory))
  expect(item(docs.directory).getByText(en.customOn)).toBeTruthy()
  click(en.inherit)
  expect(toggle(docs.directory).getAttribute('aria-checked')).toBe('false')
  expect(b.mutate).not.toHaveBeenCalled()
  click(en.save)
  await waitFor(() => { expect(b.mutate).toHaveBeenCalledExactlyOnceWith([
    { op: 'set', path: ['enabledByDefault'], value: false },
    { op: 'set', path: ['projectOverrides'], value: [{ directory: app.directory, enabled: true }] },
  ], 7) })
})

it('has nothing to save after a project returns to its saved setting', () => {
  draw()
  fireEvent.click(toggle(docs.directory))
  fireEvent.click(row(docs.directory))
  expect(item(docs.directory).getByText(en.customOff)).toBeTruthy()
  expect(screen.getByText(en.unsaved)).toBeTruthy()
  fireEvent.click(toggle(docs.directory))
  expect(screen.queryByText(en.unsaved)).toBeNull()
})

it('keeps other overrides and a refused change on screen until it is discarded', async () => {
  const b = draw()
  b.mutate.mockResolvedValueOnce(false)
  fireEvent.click(toggle(app.directory))
  click(en.save)
  expect(await screen.findByText(en.saveFailed)).toBeTruthy()
  expect(toggle(app.directory).getAttribute('aria-checked')).toBe('false')
  expect(b.mutate).toHaveBeenCalledExactlyOnceWith([
    { op: 'set', path: ['projectOverrides'], value: [...values.projectOverrides, { directory: app.directory, enabled: false }] },
  ], 7)
  click(en.discard)
  expect(toggle(app.directory).getAttribute('aria-checked')).toBe('true')
  expect(screen.queryByText(en.saveFailed)).toBeNull()
})

it('names the threshold in readable units and rejects one below the minimum', () => {
  draw()
  const input = screen.getByRole('textbox', { name: en.replaceTriggerBytes })
  expect(screen.getByText(en.replaceTriggerBytesHint.replace('{size}', '4.0KB'))).toBeTruthy()
  fireEvent.change(input, { target: { value: '100' } })
  expect(screen.getByText(en.invalidBytes)).toBeTruthy()
  expect(button(en.save).hasAttribute('disabled')).toBe(true)
  fireEvent.change(input, { target: { value: '8192' } })
  expect(screen.getByText(en.replaceTriggerBytesHint.replace('{size}', '8.0KB'))).toBeTruthy()
  fireEvent.change(input, { target: { value: '' } })
  expect(screen.queryByText(/search pointer/u)).toBeNull()
})

it('stages a reset of each overridden setting', async () => {
  const b = draw(ready([]), 'page', true, { gate: true, replaceTriggerBytes: 4096 })
  const resets = screen.getAllByRole('button', { name: en.reset })
  expect(resets).toHaveLength(2)
  for (const reset of resets) fireEvent.click(reset)
  click(en.save)
  await waitFor(() => { expect(b.mutate).toHaveBeenCalledExactlyOnceWith([
    { op: 'unset', path: ['gate'] }, { op: 'unset', path: ['replaceTriggerBytes'] },
  ], 7) })
})

it('requires fresh confirmation after a refresh changes index ownership', () => {
  const b = draw()
  fireEvent.click(row(app.directory))
  click(en.purge)
  expect(screen.getByRole('dialog')).toBeTruthy()
  act(() => { b.state.set(ready([{ ...app, purgeBlocked: true }])) })
  expect(button(en.purge).hasAttribute('disabled')).toBe(true)
  act(() => { b.state.set(ready([app])) })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(b.purge).not.toHaveBeenCalled()
})

it('shows a report in a dialog and clears only the confirmed directory', async () => {
  const b = draw()
  fireEvent.click(row(app.directory))
  click(en.doctor)
  expect(await screen.findByRole('dialog', { name: `${en.doctor} · app` })).toBeTruthy()
  expect(screen.getByText('/work/app doctor')).toBeTruthy()
  const write = vi.fn(async (_text: string) => {})
  vi.stubGlobal('navigator', { clipboard: { writeText: write } })
  click(en.copy)
  expect(await screen.findByRole('button', { name: en.copied })).toBeTruthy()
  expect(write).toHaveBeenCalledExactlyOnceWith('/work/app doctor')
  vi.unstubAllGlobals()
  click(en.close)
  click(en.stats)
  expect(await screen.findByText('/work/app stats')).toBeTruthy()
  click(en.close)
  click(en.purge)
  expect(screen.getByRole('dialog').textContent).toContain(app.directory)
  click(en.purgeNo)
  expect(b.purge).not.toHaveBeenCalled()
  fireEvent.click(row(docs.directory))
  click(en.purge)
  click(en.purgeYes)
  await waitFor(() => { expect(b.purge).toHaveBeenCalledExactlyOnceWith(docs.directory) })
  await waitFor(() => { expect(button(en.purge).hasAttribute('disabled')).toBe(false) })
})

it('explains an uncertain store without disabling access to another project', async () => {
  const b = draw(ready([{ ...app, legacy: true, purgeBlocked: true, indexError: 'Missing index' }, docs]))
  fireEvent.click(row(app.directory))
  expect(screen.getByText(en.blocked)).toBeTruthy()
  expect(screen.getByText(en.legacy, { exact: false })).toBeTruthy()
  expect(screen.getByRole('alert').textContent).toBe('Missing index')
  expect(button(en.purge).hasAttribute('disabled')).toBe(true)
  fireEvent.click(row(docs.directory))
  expect(screen.queryByRole('alert')).toBeNull()
  b.report.mockRejectedValueOnce(new Error('Worker gone'))
  click(en.stats)
  expect((await screen.findByRole('alert')).textContent).toBe(en.reportFailed)
  b.purge.mockRejectedValueOnce(new Error('Refused'))
  click(en.purge)
  click(en.purgeYes)
  await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(en.purgeFailed) })
  fireEvent.click(row(app.directory))
  expect(screen.queryByText(en.purgeFailed)).toBeNull()
})

it('mentions older records in the all-time note', () => {
  draw(ready([{ ...app, legacy: true }]))
  period(en.all)
  fireEvent.click(button(en.estimateLabel))
  expect(screen.getByRole('tooltip').textContent).toContain(en.legacy)
})

it('locks a read-only page and separates loading, empty, failed, and stale readings', () => {
  const b = draw(ready([app]), 'page', false)
  expect(toggle(app.directory).hasAttribute('disabled')).toBe(true)
  act(() => { b.state.set(ready([app], { stale: true })) })
  expect(screen.getByText(en.refreshFailed)).toBeTruthy()
  expect(row(app.directory)).toBeTruthy()
  act(() => { b.state.set(ready([])) })
  expect(screen.getByText(en.empty)).toBeTruthy()
  act(() => { b.state.set({ phase: 'loading' }) })
  expect(screen.getByRole('status', { name: en.loading })).toBeTruthy()
  act(() => { b.state.set({ phase: 'failed' }) })
  expect(screen.getByText(en.loadFailed)).toBeTruthy()
  click(en.retry)
  expect(b.refresh).toHaveBeenCalledTimes(2)
})
