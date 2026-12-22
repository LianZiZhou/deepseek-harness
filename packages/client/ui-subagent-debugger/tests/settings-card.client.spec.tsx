// @vitest-environment jsdom
/** The debugger's Plugins page entry: a summary line, and grouped switches that write each setting on change. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { SettingsCard } from '../src/client/SettingsCard.tsx'
import { t } from './locale.client.ts'

afterEach(() => { cleanup() })

function card(options: { view?: 'summary' | 'page'; writable?: boolean; setField?: () => Promise<boolean> } = {}) {
  const setField = vi.fn(options.setField ?? (() => Promise.resolve(true)))
  const openWindow = vi.fn()
  const snapshot = { status: 'ready', value: undefined, writable: options.writable ?? true }
  const props = {
    view: options.view ?? 'page', useDebuggerSettings: (select: (value: typeof snapshot) => unknown) => select(snapshot),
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
})
