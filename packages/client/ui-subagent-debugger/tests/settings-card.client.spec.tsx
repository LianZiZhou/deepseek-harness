// @vitest-environment jsdom
/** The debugger's Plugins page entry: a summary line, and grouped switches that write each setting on change. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { SettingsCard } from '../src/client/SettingsCard.tsx'
import type { SubagentDebuggerSettings } from '@deepseek-ai/dsh-subagent-message-debugger/settings'
import { t } from './locale.client.ts'

afterEach(() => { cleanup() })

/** The `useX(select)` hook of a constant snapshot. */
const selecting = <T,>(snapshot: T) => (select: (value: T) => unknown): unknown => select(snapshot)

const WORKSPACES = [
  { workspaceId: 'w1', title: 'Harness', path: '/home/u/harness' },
  { workspaceId: 'w2', title: 'Notes', path: '/srv/notes' },
]
const GROUPS = [{ id: 'g1', title: 'Work', workspaceIds: ['w1'], sessionIds: [] }]

function card(options: {
  view?: 'summary' | 'page'
  writable?: boolean
  setField?: () => Promise<boolean>
  value?: Partial<SubagentDebuggerSettings>
  grouping?: boolean
  phase?: 'pending' | 'ready'
} = {}) {
  const setField = vi.fn(options.setField ?? (() => Promise.resolve(true)))
  const openWindow = vi.fn()
  const snapshot = { status: 'ready', value: options.value, writable: options.writable ?? true }
  const props = {
    view: options.view ?? 'page', useDebuggerSettings: selecting(snapshot),
    useWorkspaceList: selecting({ items: WORKSPACES, phase: options.phase ?? 'ready' }),
    useWorkspaceGrouping: selecting(options.grouping === false ? null : { groups: GROUPS }),
    useHostInfo: selecting({ home: '/home/u' }), useLocale: selecting({ active: 'en' }),
    setField, openWindow, t,
  } as never as ComponentProps<typeof SettingsCard>
  render(<div><SettingsCard {...props} /></div>)
  return { setField, openWindow }
}

describe('debugger settings card', () => {
  it('summarizes the plugin', () => {
    card({ view: 'summary' })
    expect(screen.getByText(t('description'))).toBeTruthy()
  })

  it('groups the switches under their headings and writes a setting on change', async () => {
    const { setField, openWindow } = card()
    const messages = within(screen.getByRole('region', { name: t('settings.intercept') }))
    fireEvent.click(messages.getByRole('switch', { name: t('type.task') }))
    await waitFor(() => { expect(setField).toHaveBeenCalledExactlyOnceWith('initialTasks', true) })
    const directions = within(screen.getByRole('region', { name: t('settings.type') }))
    expect(directions.getByRole('switch', { name: t('direction.mainToSub') }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: t('open') }))
    expect(openWindow).toHaveBeenCalledOnce()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('reports a refused or failed write', async () => {
    card({ setField: () => Promise.resolve(false) })
    fireEvent.click(screen.getByRole('switch', { name: t('type.task') }))
    expect((await screen.findByRole('alert')).textContent).toBe(t('settings.error'))
    cleanup()
    card({ setField: () => Promise.reject(new Error('offline')) })
    fireEvent.click(screen.getByRole('switch', { name: t('type.task') }))
    expect(await screen.findByRole('alert')).toBeTruthy()
  })

  it('disables the switches while the settings are read-only', () => {
    card({ writable: false })
    expect(screen.getByRole('switch', { name: t('type.task') })).toHaveProperty('disabled', true)
  })

  it('covers every session by default and offers the selected scope', async () => {
    const { setField } = card()
    expect(screen.queryByRole('group', { name: t('settings.scope.list') })).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: t('settings.scope.selected') }))
    await waitFor(() => { expect(setField).toHaveBeenCalledExactlyOnceWith('scope', 'selected') })
  })

  it('selects groups, workspaces, and sessions outside every workspace', async () => {
    const { setField } = card({ value: { scope: 'selected', scopeWorkspaceIds: ['w2'] } })
    const list = within(screen.getByRole('group', { name: t('settings.scope.list') }))
    expect(list.getAllByRole('checkbox').map(box => box.closest('label')?.textContent))
      .toEqual(['Work', 'Harness', 'Notes', t('settings.scope.outside')])
    expect(list.getByText('~/harness')).toBeTruthy()
    fireEvent.click(list.getByRole('checkbox', { name: 'Work' }))
    await waitFor(() => { expect(setField).toHaveBeenLastCalledWith('scopeGroupIds', ['g1']) })
    await waitFor(() => { expect(list.getByRole('checkbox', { name: 'Notes' })).toHaveProperty('disabled', false) })
    fireEvent.click(list.getByRole('checkbox', { name: 'Harness' }))
    await waitFor(() => { expect(setField).toHaveBeenLastCalledWith('scopeWorkspaceIds', ['w2', 'w1']) })
    await waitFor(() => { expect(list.getByRole('checkbox', { name: 'Notes' })).toHaveProperty('disabled', false) })
    fireEvent.click(list.getByRole('checkbox', { name: 'Notes' }))
    await waitFor(() => { expect(setField).toHaveBeenLastCalledWith('scopeWorkspaceIds', []) })
    await waitFor(() => { expect(list.getByRole('checkbox', { name: 'Notes' })).toHaveProperty('disabled', false) })
    fireEvent.click(list.getByRole('checkbox', { name: t('settings.scope.outside') }))
    await waitFor(() => { expect(setField).toHaveBeenLastCalledWith('scopeOutsideWorkspaces', true) })
  })

  it('shows the workspaces of a selected group as covered', () => {
    card({ value: { scope: 'selected', scopeGroupIds: ['g1'] } })
    const member = screen.getByRole('checkbox', { name: 'Harness' })
    expect(member).toHaveProperty('checked', true)
    expect(member).toHaveProperty('disabled', true)
    expect(screen.getByText(t('settings.scope.groupHint'))).toBeTruthy()
  })

  it('says that an empty selection covers nothing', () => {
    card({ value: { scope: 'selected' } })
    expect(screen.getByRole('status').textContent).toBe(t('settings.scope.empty'))
  })

  it('keeps selected entries that are gone removable once the list is ready', async () => {
    const value = { scope: 'selected', scopeGroupIds: ['g1'], scopeWorkspaceIds: ['w9'] } as const
    card({ value, grouping: false, phase: 'pending' })
    expect(screen.queryByText(t('settings.scope.missing'))).toBeNull()
    cleanup()
    const { setField } = card({ value, grouping: false })
    expect(screen.getAllByText(t('settings.scope.missing'))).toHaveLength(2)
    fireEvent.click(screen.getByRole('checkbox', { name: 'w9' }))
    await waitFor(() => { expect(setField).toHaveBeenCalledExactlyOnceWith('scopeWorkspaceIds', []) })
  })

  it('covers sessions from the moment the new-sessions switch turns on', async () => {
    const before = Date.now()
    const { setField } = card()
    fireEvent.click(screen.getByRole('switch', { name: t('settings.scope.newOnly') }))
    await waitFor(() => { expect(setField).toHaveBeenCalledExactlyOnceWith('newSessionsSince', expect.any(Number)) })
    const since = (setField.mock.calls[0] as readonly unknown[])[1] as number
    expect(since).toBeGreaterThanOrEqual(before)
    cleanup()
    const on = card({ value: { newSessionsSince: since } })
    const time = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(since)
    expect(screen.getByText(t('settings.scope.newOnlySince', { time }))).toBeTruthy()
    fireEvent.click(screen.getByRole('switch', { name: t('settings.scope.newOnly') }))
    await waitFor(() => { expect(on.setField).toHaveBeenCalledExactlyOnceWith('newSessionsSince', 0) })
  })
})
