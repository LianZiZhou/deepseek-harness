// @vitest-environment jsdom
/** The Plugins page card: a summary line, and switches that write each preference and report a refused write. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ComponentProps } from 'react'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import { SettingsCard } from '../src/client/SettingsCard.tsx'
import type { ContextEditorSettings } from '../src/settings.ts'
import { fixedHook } from './harness.client.ts'
import { t } from './locale.client.ts'

afterEach(() => { cleanup() })

function card(options: { view?: 'summary' | 'page'; snapshot?: Partial<ConfigFormSnapshot<ContextEditorSettings>>; setField?: () => Promise<boolean> } = {}) {
  const setField = vi.fn(options.setField ?? (() => Promise.resolve(true)))
  const snapshot = {
    status: 'ready', value: { chatEditing: true, toolResults: 'ask' }, base: undefined, user: undefined, revision: 1, writable: true,
    ...options.snapshot,
  }
  const props = { view: options.view ?? 'page', useEditorSettings: fixedHook(snapshot), setField, t } as never as ComponentProps<typeof SettingsCard>
  render(<div><SettingsCard {...props} /></div>)
  return { setField }
}

describe('context editor settings card', () => {
  it('summarizes the plugin', () => {
    card({ view: 'summary' })
    expect(screen.getByText(t('description'))).toBeTruthy()
  })

  it('writes each preference on change', async () => {
    const { setField } = card()
    fireEvent.click(screen.getByRole('switch', { name: t('settings.chatEditing') }))
    await waitFor(() => { expect(setField).toHaveBeenCalledWith('chatEditing', false) })
    await waitFor(() => { expect(screen.getByRole('switch', { name: t('settings.chatEditing') })).toHaveProperty('disabled', false) })
    fireEvent.click(screen.getByRole('tab', { name: t('settings.toolResults.always') }))
    await waitFor(() => { expect(setField).toHaveBeenCalledWith('toolResults', 'always') })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('reports a refused or failed write', async () => {
    card({ setField: () => Promise.resolve(false) })
    fireEvent.click(screen.getByRole('switch', { name: t('settings.chatEditing') }))
    expect((await screen.findByRole('alert')).textContent).toBe(t('settings.error'))
    cleanup()
    card({ setField: () => Promise.reject(new Error('offline')) })
    fireEvent.click(screen.getByRole('switch', { name: t('settings.chatEditing') }))
    expect(await screen.findByRole('alert')).toBeTruthy()
  })

  it('shows defaults and disables controls until the form is writable', () => {
    card({ snapshot: { status: 'loading', value: undefined, writable: false } })
    const toggle = screen.getByRole('switch', { name: t('settings.chatEditing') })
    expect(toggle).toHaveProperty('disabled', true)
    expect(toggle.getAttribute('aria-checked')).toBe('true')
  })
})
