// @vitest-environment jsdom
/** 限流恢复设置：跨列表选择、单项覆盖与同一版本的批量写入。 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { allowAllAccess, bindSnapshotSelector, makeTranslate, stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import type { ModelCatalogState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import { changeRateLimits, effectiveMode, indexRateLimits } from '@deepseek-ai/dsh-command-continue/rules'
import type { RateLimitSettings } from '@deepseek-ai/dsh-command-continue/types'
import { en } from '../src/client/locale.ts'
import { saveRateLimitSettings } from '../src/client/rate-limit-write.ts'
import { rateLimitRows } from '../src/client/settings/rate-limit-list.ts'
import { RateLimitSettingsPage } from '../src/client/settings/RateLimitSettingsPage.tsx'

afterEach(cleanup)

const free = { provider: 'east', model: 'team/flash:free' }
const paid = { provider: 'east', model: 'team/flash' }
const west = { provider: 'west' }
const defaults: RateLimitSettings = { autoResumeEnabled: true, autoResume: [], rateLimitExceptions: [] }
const catalog: ModelCatalogState = {
  status: 'ready', error: null,
  value: {
    default: free, failures: [], routableProviders: ['east', 'west'],
    groups: ['east', 'west'].map(id => ({
      id, name: 'Example', models: [free.model, paid.model].map(model => ({ id: model, name: 'Flash' })),
    })),
  },
}

async function setup(value = defaults, directory = catalog, writable = true) {
  const settings = stubConfigForm<RateLimitSettings>()
  settings.publish({ status: 'ready', value, revision: 7, writable })
  const models = createSnapshotStore(directory)
  const retry = vi.fn()
  const save = vi.fn(async (snapshot: ConfigFormSnapshot<RateLimitSettings>, next: RateLimitSettings) => {
    const ok = await saveRateLimitSettings(settings.scope, snapshot, next)
    if (ok) settings.publish({ value: next, revision: snapshot.revision! + 1 })
    return ok
  })
  const listProviders = vi.fn(async () => [{ id: 'empty', name: 'No models' }])
  const props = {
    ...allowAllAccess, useRateSettings: bindSnapshotSelector(settings.scope), useRateCatalog: bindSnapshotSelector(models),
    save, retry, listProviders, t: makeTranslate(en), close: vi.fn(),
  }
  await act(async () => { render(<RateLimitSettingsPage {...props} />) })
  return { settings, save, retry, listProviders, models, value: () => settings.scope.getSnapshot().value! }
}

function row(name: string) {
  return within(screen.getByRole('group', { name: `Select ${name}` }))
}

async function pick(name: string, choice: string) {
  await act(async () => { fireEvent.click(row(name).getByRole('radio', { name: choice })) })
}

async function pickBatch(choice: string) {
  const button = within(screen.getByRole('toolbar', { name: 'Bulk edit' })).getByRole('button', { name: choice })
  button.focus()
  await act(async () => { fireEvent.click(button) })
}

function expand(name: string) {
  fireEvent.click(row(name).getByRole('button', { name: new RegExp(`^${name} models`) }))
}

describe('Rate limit recovery settings', () => {
  it('turns off recovery without clearing saved rules and preserves them when re-enabled', async () => {
    const saved = { ...defaults, autoResume: [free] }
    const { settings, value } = await setup(saved)
    await act(async () => { fireEvent.click(screen.getByRole('switch', { checked: true })) })
    expect(settings.mutate).toHaveBeenCalledWith([{ op: 'set', path: ['autoResumeEnabled'], value: false }], 7)
    expect(value()).toEqual({ ...saved, autoResumeEnabled: false })
    await act(async () => { fireEvent.click(screen.getByRole('switch', { checked: false })) })
    expect(value()).toEqual(saved)
  })

  it('selects across levels, narrows by exact suffix and applies a single atomic change', async () => {
    const { settings, value } = await setup()
    expect(row('empty').getByText('No models')).toBeDefined()
    fireEvent.click(row('west').getByRole('checkbox'))
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'east free' } })
    expect(screen.getAllByRole('group')).toHaveLength(1)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select visible' }))
    expect(screen.getByText('Providers: 1 · Models: 1')).toBeDefined()
    expect(settings.mutate).not.toHaveBeenCalled()
    await pickBatch('Resume automatically')
    expect(settings.mutate).toHaveBeenCalledExactlyOnceWith([
      { op: 'set', path: ['autoResume'], value: [free, west] },
      { op: 'set', path: ['rateLimitExceptions'], value: [] },
    ], 7)
    expect(screen.queryByText('Providers: 1 · Models: 1')).toBeNull()
    const index = indexRateLimits(value())
    expect(effectiveMode(index, free)).toBe('auto')
    expect(effectiveMode(index, paid)).toBe('ask')
    expect(effectiveMode(index, { provider: 'west', model: 'future' })).toBe('auto')
  })

  it('sets a model exception and returns it to the provider without changing sibling grants', async () => {
    const { value } = await setup({ ...defaults, autoResume: [{ provider: 'east' }, west] })
    expand('east')
    const target = row('east/team/flash')
    expect(target.getByRole('radio', { checked: true }).getAttribute('aria-label')).toBe('Use provider setting: Resume automatically')
    await pick('east/team/flash', 'Ask every time')
    expect(row('east').getByRole('button', { name: 'east models: 2 · Ask every time: 1' })).toBeDefined()
    expect(value().rateLimitExceptions).toEqual([{ ...paid, mode: 'ask' }])
    expect(effectiveMode(indexRateLimits(value()), free)).toBe('auto')
    fireEvent.click(screen.getByRole('button', { name: 'Configured', pressed: false }))
    expect(screen.getAllByRole('group')).toHaveLength(3)
    await pick('east/team/flash', 'Use provider setting')
    expect(value().rateLimitExceptions).toEqual([])
    expect(effectiveMode(indexRateLimits(value()), paid)).toBe('auto')
  })

  it('keeps a newer revision and the batch selection when another editor wins', async () => {
    const { settings, value } = await setup()
    const latest = changeRateLimits(defaults, [west], 'off')
    settings.mutate.mockImplementationOnce(async () => {
      settings.publish({ value: latest, revision: 8 })
      return false
    })
    fireEvent.click(row('east').getByRole('checkbox'))
    await pickBatch('Resume automatically')
    expect(screen.getByRole('alert')).toBeDefined()
    expect(settings.mutate.mock.lastCall?.[1]).toBe(7)
    expect(value()).toEqual(latest)
    expect(screen.getByText('Providers: 1 · Models: 0')).toBeDefined()
    await pickBatch('Resume automatically')
    expect(settings.mutate.mock.lastCall?.[1]).toBe(8)
    expect(value()).toEqual({ ...latest, autoResume: [{ provider: 'east' }] })
  })

  it('allows removing unavailable rules while the catalog is offline and retries both reads', async () => {
    const { retry, listProviders, value } = await setup({ ...defaults, autoResume: [free] }, { status: 'error', value: null, error: 'offline' })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry' })) })
    expect(retry).toHaveBeenCalledOnce()
    expect(listProviders).toHaveBeenCalledTimes(2)
    expand('east')
    const target = row('east/team/flash:free')
    expect(target.getByText('Temporarily unavailable')).toBeDefined()
    await pick('east/team/flash:free', 'Use provider setting')
    expect(value().autoResume).toEqual([])
  })

  it('keeps read-only controls unavailable and shows registered providers without models', async () => {
    const { save } = await setup(defaults, catalog, false)
    fireEvent.click(screen.getByRole('switch'))
    for (const radio of row('empty').getAllByRole('radio')) {
      expect(radio.hasAttribute('disabled')).toBe(true)
      fireEvent.click(radio)
    }
    expect(save).not.toHaveBeenCalled()
  })

  it('selects only listed targets and keeps model overrides when their provider changes', async () => {
    const { value } = await setup({ ...defaults, rateLimitExceptions: [{ ...paid, mode: 'off' }] })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select visible' }))
    expect(screen.getByText('Providers: 3 · Models: 0')).toBeDefined()
    expand('east')
    expect(row('east/team/flash').getByRole<HTMLInputElement>('checkbox').checked).toBe(false)
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Select visible' }).indeterminate).toBe(true)
    await pickBatch('Resume automatically')
    expect(value().rateLimitExceptions).toEqual([{ ...paid, mode: 'off' }])
    expect(document.activeElement).toBe(screen.getByRole('checkbox', { name: 'Select visible' }))
  })

  it('shows the provider only as a heading when a search matches just its models', async () => {
    await setup()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'east free' } })
    expect(screen.queryByRole('group', { name: 'Select east' })).toBeNull()
    expect(screen.getByText('east')).toBeDefined()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select visible' }))
    expect(screen.getByText('Providers: 0 · Models: 1')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }))
    expect(screen.queryByRole('toolbar')).toBeNull()
  })

  it('reviews selections hidden by search and folding without losing the original filter', async () => {
    const { save } = await setup()
    expand('east')
    fireEvent.click(row('east/team/flash:free').getByRole('checkbox'))
    expand('east')
    expect(row('east').getByRole('button', { name: /1 hidden/ })).toBeDefined()
    const query = screen.getByRole('searchbox')
    fireEvent.change(query, { target: { value: 'west' } })
    fireEvent.click(row('west').getByRole('checkbox'))
    const review = screen.getByRole('button', { name: /Review selection.*1 hidden/, pressed: false })
    fireEvent.click(review)
    expect(screen.getAllByRole('group')).toHaveLength(2)
    const checkbox = row('east/team/flash:free').getByRole<HTMLInputElement>('checkbox')
    expect(checkbox.checked).toBe(true)
    fireEvent.click(checkbox)
    expect(checkbox.isConnected).toBe(true)
    fireEvent.click(checkbox)
    fireEvent.click(screen.getByRole('button', { name: /Review selection/, pressed: true }))
    expect(screen.getByRole<HTMLInputElement>('searchbox').value).toBe('west')
    expect(screen.queryByRole('group', { name: 'Select east/team/flash:free' })).toBeNull()
    expect(save).not.toHaveBeenCalled()
  })

  it('keeps selected models available across filters until the batch is accepted', async () => {
    const { value } = await setup()
    expand('east')
    fireEvent.click(row('east/team/flash').getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: 'Configured' }))
    fireEvent.click(screen.getByRole('button', { name: /Review selection.*1 hidden/ }))
    await pickBatch('Resume automatically')
    expect(screen.queryByRole('button', { name: /Review selection/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Configured', pressed: true })).toBeDefined()
    expect(value().autoResume).toEqual([paid])
  })

  it('does not take focus away from a search started while a bulk edit is saving', async () => {
    const { save } = await setup()
    const pending = Promise.withResolvers<boolean>()
    save.mockReturnValueOnce(pending.promise)
    fireEvent.click(row('west').getByRole('checkbox'))
    await pickBatch('Ask every time')
    const search = screen.getByRole('searchbox')
    search.focus()
    await act(async () => { pending.resolve(true); await pending.promise })
    expect(document.activeElement).toBe(search)
    expect(screen.queryByRole('toolbar')).toBeNull()
  })

  it('moves between behaviors with arrow keys without saving', async () => {
    const { save } = await setup()
    const ask = row('west').getByRole('radio', { checked: true })
    ask.focus()
    fireEvent.keyDown(ask, { key: 'a' })
    expect(document.activeElement).toBe(ask)
    fireEvent.keyDown(ask, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(row('west').getByRole('radio', { name: 'Resume automatically' }))
    expect(save).not.toHaveBeenCalled()
  })

  it('states the effect of turning recovery off in place of its requirements', async () => {
    await setup()
    const master = screen.getByRole('switch')
    const describedBy = () => document.getElementById(master.getAttribute('aria-describedby')!)!.textContent
    expect(describedBy()).toBe(en['rateSettings.enableHint'])
    await act(async () => { fireEvent.click(master) })
    expect(describedBy()).toBe(en['rateSettings.paused'])
  })

  it('shows what distinguishes a plan without repeating the model ID', () => {
    const models = [['m/a', 'm/a · Paid'], ['m/a:free', 'm/a:free'], ['m/b', 'm/b2 Pro'], ['m/c', 'm/c (Trial)']]
      .map(([id, name]) => ({ id: id!, name: name! }))
    const rows = rateLimitRows({ groups: [{ id: 'east', name: 'East', models }], failures: [] }, defaults, [])
    expect(rows.slice(1).map(({ name, detail }) => [name, detail])).toEqual([
      ['m/a', 'Paid'], ['m/a:free', ''], ['m/b', 'm/b2 Pro'], ['m/c', '(Trial)'],
    ])
  })

  it('reveals long model lists in steps and never selects a hidden model', async () => {
    const models = Array.from({ length: 45 }, (_, index) => ({ id: `m${index}`, name: `m${index}` }))
    const value = { default: free, failures: [], routableProviders: ['big'], groups: [{ id: 'big', name: 'Big', models }] }
    await setup(defaults, { status: 'ready', error: null, value })
    expand('big')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select visible' }))
    expect(screen.getByText('Providers: 2 · Models: 40')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
    expect(row('big/m44').getByRole<HTMLInputElement>('checkbox').checked).toBe(false)
    expand('big')
    expect(screen.queryByRole('group', { name: 'Select big/m0' })).toBeNull()
    expect(screen.getByText('Providers: 2 · Models: 40')).toBeDefined()
  })

  it('ignores further edits while a save is pending and reports a rejected one', async () => {
    const { save } = await setup()
    let reject = (_error: Error): void => {}
    save.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail }))
    await pick('west', 'Resume automatically')
    const other = row('east').getByRole('radio', { name: 'Don’t prompt' })
    expect(other.getAttribute('aria-disabled')).toBe('true')
    expect(other.hasAttribute('disabled')).toBe(false)
    await pick('east', 'Don’t prompt')
    await pick('east', 'Ask every time')
    expect(save).toHaveBeenCalledOnce()
    await act(async () => { reject(new Error('offline')) })
    expect(screen.getByRole('alert')).toBeDefined()
    expect(other.hasAttribute('aria-disabled')).toBe(false)
  })

  it('distinguishes an empty search from a catalog with nothing to configure', async () => {
    const { settings } = await setup()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nowhere' } })
    expect(screen.getByText('No matching results')).toBeDefined()
    expect(screen.getByRole('checkbox', { name: 'Select visible' }).hasAttribute('disabled')).toBe(true)
    act(() => { settings.publish({ status: 'loading' }) })
    expect(screen.queryByRole('searchbox')).toBeNull()
  })

  it('keeps a provider whose models failed to load editable', async () => {
    const value = { default: free, failures: [{ id: 'down', name: 'Down', message: 'offline' }], routableProviders: [], groups: [] }
    await setup(defaults, { status: 'ready', error: null, value })
    expect(row('down').getByText('Temporarily unavailable')).toBeDefined()
    expect(row('down').getByRole('radio', { checked: true }).hasAttribute('disabled')).toBe(false)
    expect(screen.getByRole('button', { name: 'Retry' })).toBeDefined()
  })
})
