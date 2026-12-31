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

async function pick(button: HTMLElement, choice: string) {
  fireEvent.click(button)
  const menu = await screen.findByRole('menu')
  await act(async () => { fireEvent.click(within(menu).getByText(choice)) })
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

  it('selects across tabs, narrows by exact suffix and applies a single atomic change', async () => {
    const { settings, value } = await setup()
    expect(row('empty').getByText('No models')).toBeDefined()
    fireEvent.click(row('west').getByRole('checkbox'))
    fireEvent.click(screen.getByRole('radio', { name: 'Models' }))
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'east free' } })
    expect(screen.getAllByRole('group')).toHaveLength(1)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all results' }))
    expect(screen.getByText('2 selected')).toBeDefined()
    expect(settings.mutate).not.toHaveBeenCalled()
    await pick(screen.getByRole('button', { name: /Bulk edit/ }), 'Resume automatically')
    expect(settings.mutate).toHaveBeenCalledExactlyOnceWith([
      { op: 'set', path: ['autoResume'], value: [free, west] },
      { op: 'set', path: ['rateLimitExceptions'], value: [] },
    ], 7)
    expect(screen.queryByText('2 selected')).toBeNull()
    const index = indexRateLimits(value())
    expect(effectiveMode(index, free)).toBe('auto')
    expect(effectiveMode(index, paid)).toBe('ask')
    expect(effectiveMode(index, { provider: 'west', model: 'future' })).toBe('auto')
  })

  it('sets a model exception and returns it to the provider without changing sibling grants', async () => {
    const { value } = await setup({ ...defaults, autoResume: [{ provider: 'east' }, west] })
    fireEvent.click(screen.getByRole('radio', { name: 'Models' }))
    const target = row('east/team/flash')
    expect(target.getByText('Use provider setting')).toBeDefined()
    await pick(target.getByRole('button'), 'Ask every time')
    expect(value().rateLimitExceptions).toEqual([{ ...paid, mode: 'ask' }])
    expect(effectiveMode(indexRateLimits(value()), free)).toBe('auto')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Only show items with rules' }))
    expect(screen.getAllByRole('group')).toHaveLength(1)
    await pick(target.getByRole('button'), 'Use provider setting')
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
    await pick(screen.getByRole('button', { name: /Bulk edit/ }), 'Resume automatically')
    expect(screen.getByRole('alert')).toBeDefined()
    expect(settings.mutate.mock.lastCall?.[1]).toBe(7)
    expect(value()).toEqual(latest)
    expect(screen.getByText('1 selected')).toBeDefined()
    await pick(screen.getByRole('button', { name: /Bulk edit/ }), 'Resume automatically')
    expect(settings.mutate.mock.lastCall?.[1]).toBe(8)
    expect(value()).toEqual({ ...latest, autoResume: [{ provider: 'east' }] })
  })

  it('allows removing unavailable rules while the catalog is offline and retries both reads', async () => {
    const { retry, listProviders, value } = await setup({ ...defaults, autoResume: [free] }, { status: 'error', value: null, error: 'offline' })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry' })) })
    expect(retry).toHaveBeenCalledOnce()
    expect(listProviders).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('radio', { name: 'Models' }))
    const target = row('east/team/flash:free')
    expect(target.getByText('Temporarily unavailable')).toBeDefined()
    await pick(target.getByRole('button'), 'Use provider setting')
    expect(value().autoResume).toEqual([])
  })

  it('keeps read-only controls unavailable and shows registered providers without models', async () => {
    const { save } = await setup(defaults, catalog, false)
    fireEvent.click(screen.getByRole('switch'))
    expect(row('empty').getByRole('button').hasAttribute('disabled')).toBe(true)
    expect(save).not.toHaveBeenCalled()
  })
})
