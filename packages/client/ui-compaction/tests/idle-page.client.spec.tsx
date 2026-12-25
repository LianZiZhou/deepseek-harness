// @vitest-environment jsdom

/** The idle page, its preview, the provider section, and the composer's countdown as the user works with them. */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { IdleRefreshOutcome } from '@deepseek-ai/dsh-idle-context/types'
import { IdleSettingsController } from '../src/client/settings/idle/controller.ts'
import { IdleStatusPill, type IdleStatusPillProps } from '../src/client/settings/idle/IdleStatusPill.tsx'
import { ProviderIdleSection, type ProviderIdleSectionProps } from '../src/client/settings/idle/ProviderIdleSection.tsx'
import type { LiveIdleStatus } from '../src/client/settings/idle/status-source.ts'
import { idleForm, renderIdlePage, t } from './idle-harness.client.tsx'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const MINUTE = 60_000

/** Choose a row of a menu by its button's id. */
function choose(id: string, row: string): void {
  fireEvent.click(document.getElementById(id)!)
  fireEvent.click(screen.getByRole('menuitem', { name: row }))
}

describe('IdleSettingsPage', () => {
  it('has both features off and stores a switch at once', async () => {
    const { form } = renderIdlePage()
    const refresh = screen.getByRole('switch', { name: 'Refresh the cache while idle' })
    const compact = screen.getByRole('switch', { name: 'Compact after a while' })
    expect([refresh, compact].map(control => control.getAttribute('aria-checked'))).toEqual(['false', 'false'])
    fireEvent.click(refresh)
    await waitFor(() => { expect(form.value().rule).toEqual({ refresh: true }) })
    expect(refresh.getAttribute('aria-checked')).toBe('true')
  })

  it('stores offered and typed values, and refuses one the Host would refuse', async () => {
    const { form } = renderIdlePage()
    choose('idle-compactAfter', '30 min')
    await waitFor(() => { expect(form.value().rule.compactAfter).toBe('30m') })
    choose('idle-compactAfter', 'Custom')
    const field = screen.getByRole('textbox', { name: 'Compact after: custom value' })
    fireEvent.change(field, { target: { value: '10' } })
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.blur(field)
    expect(screen.getByRole('alert').textContent).toContain('from 1 min to 7 d')
    fireEvent.change(field, { target: { value: '45m' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => { expect(form.value().rule.compactAfter).toBe('45m') })
    choose('idle-compactAfter', 'Automatic')
    await waitFor(() => { expect(form.value().rule.compactAfter).toBe('') })
    choose('idle-refreshLimit', '3')
    await waitFor(() => { expect(form.value().rule.refreshLimit).toBe(3) })
    choose('idle-afterMiss', 'Continue')
    await waitFor(() => { expect(form.value().rule.afterMiss).toBe('continue') })
    choose('idle-sessions', 'No limit')
    await waitFor(() => { expect(form.value().maxRefreshedSessions).toBe(0) })
    fireEvent.click(screen.getByRole('switch', { name: 'Show the countdown below the message box' }))
    await waitFor(() => { expect(form.value().showStatus).toBe(false) })
  })

  it('gives up a typed value on Escape', () => {
    const { form } = renderIdlePage()
    choose('idle-cacheLifetime', 'Custom')
    const field = screen.getByRole('textbox', { name: 'Cache lifetime: custom value' })
    fireEvent.change(field, { target: { value: 'x' } })
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(screen.queryByRole('textbox', { name: 'Cache lifetime: custom value' })).toBeNull()
    expect(form.mutate).not.toHaveBeenCalled()
  })

  it('gives a model its own rule on top of the inherited one, and drops it again', async () => {
    const { form, ensureModelFacts } = renderIdlePage({ value: { rule: { refresh: true, compactAfter: '2h' } } })
    choose('idle-scope-add', 'GPT-5.6 mini')
    expect(ensureModelFacts).toHaveBeenCalledWith(['openai'])
    expect(document.getElementById('idle-refresh')?.textContent).toBe('Inherit (On)')
    expect(document.getElementById('idle-compactAfter')?.textContent).toBe('Inherit (2 h)')
    choose('idle-refresh', 'Off')
    choose('idle-compactAfter', 'Automatic')
    const own = { refresh: false, compactAfter: '' }
    await waitFor(() => { expect(form.value().providers.openai?.models?.['gpt-5.6-mini']).toEqual(own) })
    choose('idle-compactAfter', 'Inherit (2 h)')
    await waitFor(() => { expect(form.value().providers.openai?.models?.['gpt-5.6-mini']).toEqual({ refresh: false }) })
    fireEvent.click(screen.getByRole('button', { name: 'Reset to inherited' }))
    await waitFor(() => { expect(form.value().providers.openai?.models?.['gpt-5.6-mini']).toEqual({}) })
    expect(screen.getByRole('button', { name: 'Every model' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByRole('button', { name: 'GPT-5.6 mini · OpenAI' })).toBeNull()
  })

  it('reports a write that was not stored', async () => {
    const { form } = renderIdlePage()
    form.mutate.mockResolvedValueOnce(false)
    fireEvent.click(screen.getByRole('switch', { name: 'Compact after a while' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Not saved. Try again')
  })

  it('locks the rows but not the preview when the settings are read-only', () => {
    renderIdlePage({ writable: false })
    expect(screen.getByRole<HTMLButtonElement>('switch', { name: 'Compact after a while' }).disabled).toBe(true)
    expect(screen.getByRole<HTMLButtonElement>('switch', { name: 'Compact' }).disabled).toBe(false)
  })
})

describe('preview', () => {
  const preview = () => within(screen.getByRole('region', { name: 'Preview' }))
  const slider = () => preview().getByRole<HTMLInputElement>('slider', { name: 'Time away' })

  it('shows both features while they are off, without a write', () => {
    const { form } = renderIdlePage()
    fireEvent.change(slider(), { target: { value: String(60 * MINUTE) } })
    expect(preview().getByText('Back after 1 h')).toBeTruthy()
    expect(preview().getByText(/^Still cached for .* after 2 refreshes$/)).toBeTruthy()
    fireEvent.click(preview().getByRole('switch', { name: 'Refresh cache' }))
    fireEvent.click(preview().getByRole('switch', { name: 'Compact' }))
    expect(preview().getByText(/The cache expired/)).toBeTruthy()
    expect(preview().getByText('Same')).toBeTruthy()
    expect(form.mutate).not.toHaveBeenCalled()
  })

  it('follows the stored rule and says why a feature would not run', () => {
    renderIdlePage({ value: { rule: { compact: true, compactAfter: '1h' } } })
    expect(preview().getByRole('switch', { name: 'Refresh cache' }).getAttribute('aria-checked')).toBe('false')
    fireEvent.change(slider(), { target: { value: slider().max } })
    expect(preview().getByText(/^Compacted\. /)).toBeTruthy()
    fireEvent.click(preview().getByRole('button', { name: /^Conversation size/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: '50K' }))
    expect(preview().getByText('The conversation is smaller than the size you set')).toBeTruthy()
  })

  it('uses the cache of the model whose rule is open', () => {
    renderIdlePage({ models: [{ model: 'gpt-5.6-mini', name: 'GPT-5.6 mini', promptCache: { kind: 'timed', duration: '45m', reasoningBudget: true } }] })
    choose('idle-scope-add', 'GPT-5.6 mini')
    expect(preview().getByRole('button', { name: 'Example cache: GPT-5.6 mini · 45 min' })).toBeTruthy()
    expect(preview().getByText(/reasoning budget/)).toBeTruthy()
  })

  it('plays once, stops when dragged, and starts over at the end', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] })
    renderIdlePage({ still: false })
    expect(slider().value).toBe('0')
    act(() => { vi.advanceTimersByTime(3_000) })
    expect(Number(slider().value)).toBeGreaterThan(0)
    fireEvent.click(preview().getByRole('button', { name: 'Pause' }))
    const paused = slider().value
    act(() => { vi.advanceTimersByTime(1_000) })
    expect(slider().value).toBe(paused)
    fireEvent.click(preview().getByRole('button', { name: 'Play' }))
    act(() => { vi.advanceTimersByTime(10_000) })
    expect(slider().value).toBe(slider().max)
    fireEvent.click(preview().getByRole('button', { name: 'Play' }))
    expect(slider().value).toBe('0')
  })
})

describe('ProviderIdleSection', () => {
  function renderSection(value: Parameters<typeof idleForm>[0], readOnly = false) {
    const form = idleForm(value)
    const { store, actions } = new IdleSettingsController(form.scope)
    const props = {
      t, provider: { provider: 'openai' }, readOnly, setField: actions.setField, useIdleSettings: bindSnapshotSelector(store),
    } as ProviderIdleSectionProps
    render(<ProviderIdleSection {...props} />)
    return form
  }

  it('turns a feature on, off, or back to the inherited value for one provider', async () => {
    const form = renderSection({ rule: { compact: true } })
    const [refresh, compact] = screen.getAllByRole('button')
    expect([refresh?.textContent, compact?.textContent]).toEqual(['Inherit (Off)', 'Inherit (On)'])
    choose(refresh!.id, 'On')
    await waitFor(() => { expect(form.value().providers.openai?.rule).toEqual({ refresh: true }) })
    choose(compact!.id, 'Off')
    await waitFor(() => { expect(form.value().providers.openai?.rule).toEqual({ refresh: true, compact: false }) })
    choose(refresh!.id, 'Inherit (Off)')
    await waitFor(() => { expect(form.value().providers.openai?.rule).toEqual({ compact: false }) })
  })

  it('is locked with its page', () => {
    renderSection({}, true)
    for (const button of screen.getAllByRole<HTMLButtonElement>('button')) expect(button.disabled).toBe(true)
  })
})

describe('IdleStatusPill', () => {
  function renderPill(live: LiveIdleStatus | null, answer: IdleRefreshOutcome = 'refreshed') {
    const store = createSnapshotStore(live)
    const refreshNow = vi.fn(() => Promise.resolve(answer))
    const props = { t, refreshNow, useIdleStatus: bindSnapshotSelector(store) } as IdleStatusPillProps
    render(<IdleStatusPill {...props} />)
    return { store, refreshNow }
  }
  const live = (): LiveIdleStatus => ({
    skewMs: 0,
    status: {
      provider: 'a', model: 'b', answeredAt: Date.now(), cache: { lifetimeMs: 5 * MINUTE, expiresAt: Date.now() + 30_000 },
      refresh: { running: false, sent: 0, cachedTokens: 0 },
    },
  })

  it('is absent while there is nothing to show', () => {
    const { store } = renderPill(null)
    expect(screen.queryByRole('button')).toBeNull()
    act(() => { store.set(live()) })
    expect(screen.getByRole('button').textContent).toBe('Cached for 30 s')
  })

  it('counts down', () => {
    vi.useFakeTimers()
    renderPill(live())
    act(() => { vi.advanceTimersByTime(10_000) })
    expect(screen.getByRole('button').textContent).toBe('Cached for 20 s')
  })

  it('refreshes on a click and shows the answer for a moment', async () => {
    vi.useFakeTimers()
    const { refreshNow } = renderPill(live(), 'cache-lost')
    fireEvent.click(screen.getByRole('button'))
    fireEvent.click(screen.getByRole('button'))
    expect(refreshNow).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(screen.getByRole('status').textContent).toBe('The provider had dropped the cache. It was written again')
    act(() => { vi.advanceTimersByTime(4_000) })
    expect(screen.getByRole('status').textContent).toBe('')
  })

  it('offers no refresh after the conversation was compacted', () => {
    const { refreshNow } = renderPill({
      skewMs: 0, status: { provider: 'a', model: 'b', answeredAt: 0, compact: { running: false, done: true } },
    })
    const pill = screen.getByRole('button')
    expect(pill.textContent).toBe('Compacted while idle')
    fireEvent.click(pill)
    expect(refreshNow).not.toHaveBeenCalled()
  })
})
