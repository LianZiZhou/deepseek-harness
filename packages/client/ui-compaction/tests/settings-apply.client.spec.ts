/** What the settings module registers, when, and that it all leaves with the services it reads. */

import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { StaticUiResponsive, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { apply as settingsApply, inject as settingsInject } from '@deepseek-ai/dsh-client-ui-settings/client'
import { CompactionSettingsIcon } from '../src/client/settings/CompactionSettingsIcon.tsx'
import type { CompactionSettingsPageInjected } from '../src/client/settings/CompactionSettingsPage.tsx'
import { applySettings } from '../src/client/settings/index.ts'
import type { ProviderSizesFace } from '../src/client/settings/provider-sizes.ts'
import { DEFAULTS, GROUPS, MINI } from './settings-harness.client.ts'

const SEATS = ['settings.section', 'settings.section.icon', 'settings.models.provider-section'] as const

/** @param served - namespaces the Host describes. */
async function bench(served: readonly string[] = ['compaction-control']) {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  await ctx.plugin(StaticUiResponsive).await()
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('zh')
  ctx.provide('locale', locale)
  const selectPanel = vi.fn()
  ctx.provide('layout', { selectPanel } as never)
  const describeSettings = vi.fn(() => Promise.resolve({ ok: true, value: {
    writable: true, hasDocument: true,
    namespaces: served.map(ns => ({ ns, schema: {}, value: DEFAULTS, applies: 'live', secrets: [], revision: 0 })),
  } } as object))
  const catalog = vi.fn(() => Promise.resolve({ ok: true, value: { groups: GROUPS } }))
  const describeProvider = vi.fn((provider: string) => Promise.resolve({ ok: true, value: { provider, models: [MINI] } }))
  const insights = { computedAt: 1, historyDays: 30, minRequests: 50, sessions: 0, unreadSessions: 0, models: [] }
  const readUsage = vi.fn(() => Promise.resolve({ ok: true, value: insights }))
  const refreshUsage = vi.fn(() => Promise.resolve({ ok: true, value: insights }))
  const remote = new TestRemote(ctx, {
    settings: { describe: describeSettings }, models: { catalog }, compactionControl: { describeProvider },
    compactionInsights: { read: readUsage, refresh: refreshUsage },
  })
  await ctx.plugin({ inject: [...settingsInject], apply: settingsApply }).await()
  const slots = ctx.get('slots') as SlotRegistry
  slots.register({
    name: 'root',
    children: {
      ...Object.fromEntries(SEATS.map(seat => [seat, { kind: 'list', scope: 'root' }])),
      main: { kind: 'keyed', scope: 'root' },
    },
  } as never, () => null)
  const fiber = ctx.plugin({ inject: ['slots', 'locale', 'remote', 'remote:compactionControl', 'configForms'], apply: applySettings })
  await fiber.await()
  return { ctx, slots, remote, selectPanel, catalog, describeProvider, readUsage, refreshUsage, fiber }
}

/** What a registration injects into its component. */
function faceOf(slots: SlotRegistry, seat: typeof SEATS[number]): object {
  return (slots.entries(seat)[0]!.inject as () => object)()
}

describe('applySettings', () => {
  it('registers the page, its icon, and the provider section while the Host serves the settings', async () => {
    const { slots, fiber } = await bench()
    await vi.waitFor(() => { for (const seat of SEATS) expect(slots.entries(seat)).toHaveLength(1) })
    const page = slots.entries('settings.section')[0]!
    expect(page.options).toMatchObject({ id: 'compaction', order: 24 })
    expect(resolveSlotLabel(page.options.label)).toBe('上下文压缩')
    expect(page.locale).toBe('settings.compaction')
    const icon = slots.entries('settings.section.icon')[0]!
    expect(icon.options).toMatchObject({ id: 'compaction' })
    expect(icon.component).toBe(CompactionSettingsIcon)

    await fiber.dispose()
    for (const seat of SEATS) expect(slots.entries(seat)).toHaveLength(0)
  })

  it('registers nothing for settings the Host does not serve', async () => {
    const { ctx, slots } = await bench(['shell'])
    await vi.waitFor(() => { expect(ctx.configForms.describe().getSnapshot().status).toBe('ready') })
    for (const seat of SEATS) expect(slots.entries(seat)).toHaveLength(0)
  })

  it('opens the Providers panel and knows whether it is registered', async () => {
    const { slots, selectPanel } = await bench()
    await vi.waitFor(() => { expect(slots.entries('settings.section')).toHaveLength(1) })
    const face = faceOf(slots, 'settings.section') as CompactionSettingsPageInjected
    const listener = vi.fn()
    const release = face.hooks.providersPage.subscribe(listener)
    expect(face.hooks.providersPage.getSnapshot()).toBe(false)
    slots.register({ name: 'main', key: 'providers' } as never, () => null)
    expect(face.hooks.providersPage.getSnapshot()).toBe(true)
    await vi.waitFor(() => { expect(listener).toHaveBeenCalled() })
    release()
    face.openProviders()
    expect(selectPanel).toHaveBeenCalledWith('providers')
    expect(face.progressT('display.fold')).toBe('display.fold')
  })

  it('reads models again after a change of providers, but not after a stored size', async () => {
    const { ctx, slots, remote, catalog, describeProvider } = await bench()
    await vi.waitFor(() => { for (const seat of SEATS) expect(slots.entries(seat)).toHaveLength(1) })
    const page = faceOf(slots, 'settings.section') as CompactionSettingsPageInjected
    const section = faceOf(slots, 'settings.models.provider-section') as ProviderSizesFace
    remote.emit('llm/adapters-updated', [])
    expect(catalog).not.toHaveBeenCalled()
    page.ensureCatalog()
    section.showProvider('openai')
    const reads = () => [catalog.mock.calls.length, describeProvider.mock.calls.length]
    expect(reads()).toEqual([1, 1])
    remote.emit('settings/document-updated', ['compaction-control', 1])
    expect(reads()).toEqual([1, 1])
    remote.emit('settings/document-updated', ['llm-openai', 1])
    expect(reads()).toEqual([2, 2])
    remote.emit('llm/models-updated', [])
    remote.emit('model-catalog/updated', [])
    expect(reads()).toEqual([4, 4])
    remote.emit('credentials/reference-updated', [] as never)
    remote.emit('credentials/record-updated', [] as never)
    expect(reads()).toEqual([6, 6])
    ctx.emit('connection/reset')
    expect(reads()).toEqual([7, 7])
    page.ensureModelFacts(['anthropic'])
    expect(reads()).toEqual([7, 8])
  })

  it('computes the user\'s own figures again after any change of the settings they depend on', async () => {
    const { slots, remote, readUsage, refreshUsage } = await bench()
    await vi.waitFor(() => { expect(slots.entries('settings.section')).toHaveLength(1) })
    const page = faceOf(slots, 'settings.section') as CompactionSettingsPageInjected
    remote.emit('settings/document-updated', ['compaction-control', 1])
    expect(refreshUsage).not.toHaveBeenCalled()
    page.ensureUsage()
    await vi.waitFor(() => { expect(page.hooks.usage.getSnapshot().insights).toBeDefined() })
    expect(readUsage).toHaveBeenCalledTimes(1)
    remote.emit('settings/document-updated', ['compaction-control', 2])
    remote.emit('llm/adapters-updated', [])
    page.updateUsage()
    expect(refreshUsage).toHaveBeenCalledTimes(3)
  })
})
