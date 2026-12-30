// @vitest-environment jsdom
/** The debugger's Plugins page entry: a summary line, grouped switches, and the scope that each write at once. */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { SettingsCard } from '../src/client/SettingsCard.tsx'
import type { SubagentDebuggerSettings } from '@deepseek-ai/dsh-subagent-message-debugger/settings'
import { t } from './locale.client.ts'

// jsdom has no layout to scroll.
beforeAll(() => { Element.prototype.scrollIntoView = vi.fn() })
afterEach(() => { cleanup() })

/** The `useX(select)` hook of a constant snapshot. */
const selecting = <T,>(snapshot: T) => (select: (value: T) => unknown): unknown => select(snapshot)

function card(options: {
  view?: 'summary' | 'page'
  writable?: boolean
  save?: () => Promise<boolean>
  value?: Partial<SubagentDebuggerSettings>
} = {}) {
  const save = vi.fn(options.save ?? (() => Promise.resolve(true)))
  const openWindow = vi.fn()
  const props = (value: Partial<SubagentDebuggerSettings> | undefined) => ({
    view: options.view ?? 'page',
    useDebuggerSettings: selecting({ status: 'ready', value, writable: options.writable ?? true }),
    useWorkspaceList: selecting({ items: [], phase: 'ready' }), useSessionList: selecting({ ids: [], byId: {} }),
    useWorkspaceGrouping: selecting(null), useHostInfo: selecting({ home: '/home/u' }), useLocale: selecting({ active: 'en' }),
    save, openWindow, t,
  } as never as ComponentProps<typeof SettingsCard>)
  const view = render(<div><SettingsCard {...props(options.value)} /></div>)
  const accept = (value: Partial<SubagentDebuggerSettings>): void => { view.rerender(<div><SettingsCard {...props(value)} /></div>) }
  return { save, openWindow, accept }
}

const toggle = (name: string): HTMLElement => screen.getByRole('switch', { name })

describe('debugger settings card', () => {
  it('summarizes the plugin', () => {
    card({ view: 'summary' })
    expect(screen.getByText(t('description'))).toBeTruthy()
  })

  it('groups the switches under their headings and writes a setting on change', () => {
    const { save, openWindow } = card()
    const messages = within(screen.getByRole('region', { name: t('settings.intercept') }))
    fireEvent.click(messages.getByRole('switch', { name: t('type.task') }))
    expect(save).toHaveBeenCalledExactlyOnceWith({ initialTasks: true })
    const directions = within(screen.getByRole('region', { name: t('settings.type') }))
    expect(directions.getByRole('switch', { name: t('direction.mainToSub') }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: t('open') }))
    expect(openWindow).toHaveBeenCalledOnce()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('answers at once and shows the accepted values after the last write', async () => {
    const answers: ((stored: boolean) => void)[] = []
    const { accept } = card({ save: () => new Promise((resolve) => { answers.push(resolve) }) })
    toggle(t('type.task')).focus()
    fireEvent.click(toggle(t('type.task')))
    fireEvent.click(toggle(t('type.message')))
    expect(toggle(t('type.task')).getAttribute('aria-checked')).toBe('true')
    expect(document.activeElement).toBe(toggle(t('type.task')))
    // The first answer leaves the second write staged.
    await act(async () => { answers[0]!(true); await Promise.resolve() })
    expect(toggle(t('type.message')).getAttribute('aria-checked')).toBe('true')
    accept({ initialTasks: true })
    await act(async () => { answers[1]!(true); await Promise.resolve() })
    expect(toggle(t('type.task')).getAttribute('aria-checked')).toBe('true')
    expect(toggle(t('type.message')).getAttribute('aria-checked')).toBe('false')
  })

  it.each([
    ['refused', () => Promise.resolve(false)], ['failed', () => Promise.reject(new Error('offline'))],
  ])('takes a %s write back and says so', async (_, save) => {
    card({ save })
    fireEvent.click(toggle(t('type.task')))
    expect((await screen.findByRole('alert')).textContent).toBe(t('settings.error'))
    expect(toggle(t('type.task')).getAttribute('aria-checked')).toBe('false')
  })

  it('takes the failure notice away after a while', async () => {
    vi.useFakeTimers()
    try {
      card({ save: () => Promise.resolve(false) })
      fireEvent.click(toggle(t('type.task')))
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      expect(screen.getByRole('alert')).toBeTruthy()
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
      expect(screen.queryByRole('alert')).toBeNull()
    } finally { vi.useRealTimers() }
  })

  it('disables the switches while the settings are read-only', () => {
    card({ writable: false })
    expect(toggle(t('type.task'))).toHaveProperty('disabled', true)
  })

  it('covers every session by default and offers a list once it is limited', () => {
    const { save } = card()
    expect(screen.getByText(t('settings.scope.limitOff'))).toBeTruthy()
    expect(screen.queryByRole('tree')).toBeNull()
    fireEvent.click(toggle(t('settings.scope.limit')))
    expect(save).toHaveBeenCalledExactlyOnceWith({ scope: 'selected' })
    expect(screen.getByRole('tree', { name: t('scope.list') })).toBeTruthy()
    expect(screen.getByText(t('settings.scope.limitEmpty'))).toBeTruthy()
    fireEvent.click(screen.getByRole('treeitem', { name: t('scope.outside') }))
    expect(save).toHaveBeenLastCalledWith({ scopeGroupIds: [], scopeWorkspaceIds: [], scopeOutsideWorkspaces: true })
    expect(screen.getByText(t('settings.scope.limitOn'))).toBeTruthy()
    fireEvent.click(toggle(t('settings.scope.limit')))
    expect(save).toHaveBeenLastCalledWith({ scope: 'all' })
  })

  it('covers sessions from the moment the new-sessions switch turns on', () => {
    vi.useFakeTimers({ now: new Date('2026-05-04T03:02:00Z') })
    try {
      const { save } = card()
      expect(screen.getByText(t('settings.scope.newOnlyDescription'))).toBeTruthy()
      fireEvent.click(toggle(t('settings.scope.newOnly')))
      expect(save).toHaveBeenCalledExactlyOnceWith({ newSessionsSince: Date.now() })
      const time = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(Date.now())
      expect(screen.getByText(t('settings.scope.newOnlySince', { time }))).toBeTruthy()
      fireEvent.click(toggle(t('settings.scope.newOnly')))
      expect(save).toHaveBeenLastCalledWith({ newSessionsSince: 0 })
    } finally { vi.useRealTimers() }
  })
})
