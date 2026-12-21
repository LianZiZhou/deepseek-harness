// @vitest-environment jsdom
/** 在同一设置表单中检查指标、目录选择和清理的作用范围。 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { ContextModeStatus, WorkspaceTotals } from '@deepseek-ai/dsh-context-mode/types'
import { afterEach, expect, it, vi } from 'vitest'
import { ContextModeSettings, type ContextModeSettingsProps } from '../src/client/ContextModeSettings.tsx'
import type { StatusView } from '../src/client/ContextModeStatus.tsx'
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
  gate: true, instructions: true, executionTools: true, replaceTriggerBytes: 4096,
}

function ready(workspaces: ContextModeStatus['workspaces']): StatusView {
  return { phase: 'ready', today: '2025-03-31', status: { version: '2.2.22', storageDir: '/data/context-mode', workspaces } }
}

function draw(status = ready([app, docs, empty]), view: 'page' | 'summary' = 'page', writable = true) {
  const source = createSnapshotStore<ConfigFormSnapshot<ContextModeSettingsValues>>({
    status: 'ready', value: values, revision: 7, writable, base: {}, user: {},
  })
  const mutate = vi.fn(async () => true)
  const form = new ContextModeSettingsForm({ ...source, mutate })
  const { hooks, ...actions } = form.inject()
  const state = createSnapshotStore(status)
  const selection = createSnapshotStore<string | undefined>(undefined)
  const refresh = vi.fn()
  const report = vi.fn(async (directory: string, kind: string) => `${directory} ${kind}`)
  const purge = vi.fn(async (_directory: string) => {})
  const props = {
    ...actions, view, t: makeTranslate(en), refresh, report, purge,
    useContextModeForm: bindSnapshotSelector(hooks.contextModeForm),
    useContextModeStatus: bindSnapshotSelector(state),
    useContextModeProject: bindSnapshotSelector(selection),
    selectProject: (directory: string | undefined) => { selection.set(directory) },
  } as ContextModeSettingsProps
  render(<ContextModeSettings {...props} />)
  return { refresh, report, purge, mutate, state }
}

const button = (name: string) => screen.getByRole('button', { name })
const click = (name: string) => fireEvent.click(button(name))
const metric = (label: string) => screen.getByText(label, { selector: 'dt' }).nextElementSibling?.textContent

it('reads usage only on the settings page, not in the bundle summary', () => {
  const summary = draw(ready([]), 'summary')
  expect(screen.getByText(en.summary)).toBeTruthy()
  expect(summary.refresh).not.toHaveBeenCalled()
  cleanup()
  const b = draw()
  expect(b.refresh).toHaveBeenCalledOnce()
  expect(screen.getByText('context-mode 2.2.22, stored in /data/context-mode')).toBeTruthy()
  click(en.refresh)
  expect(b.refresh).toHaveBeenCalledTimes(2)
})

it('weights percentages by bytes and never substitutes automatic replacements for missing calls', () => {
  draw()
  expect(metric(en.percent)).toBe('83.6%')
  expect(metric(en.keptOut)).toBe('920 B')
  expect(metric(en.tokens)).toBe('230')
  expect(metric(en.replaced)).toBe('4')
  expect(metric(en.calls)).toBe(en.noData)
  expect(metric(en.sources)).toBe(en.noData)
  expect(screen.queryByRole('button', { name: en.purge })).toBeNull()
  click(app.directory)
  expect(metric(en.calls)).toBe('9')
  expect(metric(en.sources)).toBe('2')
  expect(metric(en.chunks)).toBe('24')
  expect(metric(en.percent)).toBe('90%')
  click(en.allProjects)
  expect(metric(en.percent)).toBe('83.6%')
})

it('merges daily savings in UTC and clips both rolling windows without filling gaps', () => {
  draw()
  const day = (name: string) => screen.queryByText(name, { selector: 'dt' })
  expect(day('2025-03-31')?.nextElementSibling?.textContent).toBe('470 B')
  expect(day('2025-03-02')).toBeTruthy()
  expect(day('2025-03-01')).toBeNull()
  expect(day('2025-03-03')).toBeNull()
  fireEvent.click(screen.getByRole('tab', { name: en.quarter }))
  expect(day('2025-01-01')).toBeTruthy()
  expect(day('2024-12-31')).toBeNull()
  fireEvent.click(screen.getByRole('tab', { name: en.all }))
  expect(day('2024-12-31')).toBeTruthy()
  click(app.directory)
  expect(day('2024-12-31')).toBeNull()
  expect(day('2025-03-31')?.nextElementSibling?.textContent).toBe('450 B')
})

it('filters paths independently of selection and stages project overrides with the global switch', async () => {
  const b = draw()
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'docs WORK' } })
  expect(screen.queryByRole('button', { name: app.directory })).toBeNull()
  click(docs.directory)
  expect(button(en.on).getAttribute('aria-pressed')).toBe('true')
  click(en.inherit)
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'missing' } })
  expect(screen.getByText(en.noMatch)).toBeTruthy()
  expect(screen.getByRole('heading', { name: docs.directory })).toBeTruthy()
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } })
  click(empty.directory)
  expect(screen.queryByRole('button', { name: en.doctor })).toBeNull()
  expect(button(en.purge).hasAttribute('disabled')).toBe(true)
  expect(screen.getByText(en.blocked)).toBeTruthy()
  click(en.on)
  click(app.directory)
  click(en.off)
  click(docs.directory)
  expect(button(en.inherit).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByRole('switch', { name: en.enabledByDefault }))
  expect(b.mutate).not.toHaveBeenCalled()
  click(en.save)
  await waitFor(() => { expect(b.mutate).toHaveBeenCalledExactlyOnceWith([
    { op: 'set', path: ['projectOverrides'], value: [{ directory: empty.directory, enabled: true }, { directory: app.directory, enabled: false }] },
    { op: 'set', path: ['enabledByDefault'], value: false },
  ], 7) })
})

it('preserves other overrides and keeps rejected changes editable without changing the active project', async () => {
  const b = draw()
  b.mutate.mockResolvedValueOnce(false)
  click(app.directory)
  click(en.off)
  click(en.save)
  expect(await screen.findByText(en.saveFailed)).toBeTruthy()
  expect(button(en.off).getAttribute('aria-pressed')).toBe('true')
  expect(b.mutate).toHaveBeenCalledExactlyOnceWith([
    { op: 'set', path: ['projectOverrides'], value: [...values.projectOverrides, { directory: app.directory, enabled: false }] },
  ], 7)
  click(docs.directory)
  expect(button(en.on).getAttribute('aria-pressed')).toBe('true')
})

it('requires fresh confirmation after a refresh changes index ownership', () => {
  const b = draw()
  click(app.directory)
  click(en.purge)
  act(() => { b.state.set(ready([{ ...app, purgeBlocked: true }])) })
  expect(button(en.purge).hasAttribute('disabled')).toBe(true)
  act(() => { b.state.set(ready([app])) })
  expect(screen.queryByRole('button', { name: en.purgeYes })).toBeNull()
  expect(b.purge).not.toHaveBeenCalled()
})

it('keeps reports and confirmation local and clears only the confirmed directory', async () => {
  const b = draw()
  click(app.directory)
  click(en.doctor)
  expect(await screen.findByText('/work/app doctor')).toBeTruthy()
  click(en.purge)
  expect(screen.getByRole('group', { name: en.purge }).textContent).toContain(app.directory)
  click(en.purgeNo)
  click(en.purge)
  click(docs.directory)
  expect(screen.queryByText('/work/app doctor')).toBeNull()
  expect(screen.queryByRole('button', { name: en.purgeYes })).toBeNull()
  expect(b.purge).not.toHaveBeenCalled()
  click(en.purge)
  click(en.purgeYes)
  await waitFor(() => { expect(b.purge).toHaveBeenCalledExactlyOnceWith(docs.directory) })
  act(() => { b.state.set(ready([app])) })
  expect(metric(en.keptOut)).toBe('900 B')
  expect(screen.queryByRole('button', { name: en.purge })).toBeNull()
})

it('explains an uncertain store without disabling access to another project', async () => {
  const b = draw(ready([{ ...app, legacy: true, purgeBlocked: true, indexError: 'Missing index' }, docs]))
  click(app.directory)
  expect(screen.getByText(en.blocked)).toBeTruthy()
  expect(screen.getByText(en.legacy)).toBeTruthy()
  expect(screen.getByRole('alert').textContent).toBe('Missing index')
  expect(button(en.purge).hasAttribute('disabled')).toBe(true)
  click(en.purge)
  expect(b.purge).not.toHaveBeenCalled()
  click(docs.directory)
  expect(screen.queryByRole('alert')).toBeNull()
  b.report.mockRejectedValueOnce(new Error('Worker gone'))
  click(en.stats)
  expect((await screen.findByRole('alert')).textContent).toBe(en.reportFailed)
  b.purge.mockRejectedValueOnce(new Error('Refused'))
  click(en.purge)
  click(en.purgeYes)
  expect((await screen.findByRole('alert')).textContent).toBe(en.purgeFailed)
  click(en.allProjects)
  expect(screen.queryByRole('alert')).toBeNull()
})

it('shows missing history and read-only settings, and distinguishes empty status from a failed read', () => {
  const b = draw(ready([{ ...app, days: [] }]), 'page', false)
  click(app.directory)
  expect(button(en.off).hasAttribute('disabled')).toBe(true)
  expect(screen.getByRole('tabpanel').textContent).toBe(en.noData)
  act(() => { b.state.set(ready([])) })
  expect(screen.getByText(en.empty)).toBeTruthy()
  act(() => { b.state.set({ phase: 'failed' }) })
  expect(screen.getByText(en.loadFailed)).toBeTruthy()
})
