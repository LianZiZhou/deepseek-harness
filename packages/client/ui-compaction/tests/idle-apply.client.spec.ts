/** What the idle module registers, and that it leaves with the services it reads. */

import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { RemoteError, StaticUiResponsive, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { apply as settingsApply, inject as settingsInject } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { IdleSettingsPageInjected } from '../src/client/settings/idle/IdleSettingsPage.tsx'
import type { IdleStatusPillInjected } from '../src/client/settings/idle/IdleStatusPill.tsx'
import { applyIdle } from '../src/client/settings/idle/index.ts'
import { IDLE_DEFAULTS } from './idle-harness.client.tsx'
import { GROUPS } from './settings-harness.client.ts'

const SEATS = ['settings.section', 'settings.section.icon', 'settings.models.provider-section', 'conversation.composer.dock'] as const
const ONE = 'one' as SessionId

async function bench(served: readonly string[] = ['idle-context']) {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  await ctx.plugin(StaticUiResponsive).await()
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('zh')
  ctx.provide('locale', locale)
  const binding = {}
  ctx.provide('sessions', { binding: (id: SessionId) => id === ONE ? binding : undefined } as never)
  const describe = vi.fn(() => Promise.resolve({ ok: true, value: {
    writable: true, hasDocument: true,
    namespaces: served.map(ns => ({ ns, schema: {}, value: IDLE_DEFAULTS, applies: 'live', secrets: [], revision: 0 })),
  } } as object))
  const catalog = vi.fn(() => Promise.resolve({ ok: true, value: { groups: GROUPS } }))
  const describeProvider = vi.fn((provider: string) => Promise.resolve({ ok: true, value: { provider, models: [] } }))
  const refreshNow = vi.fn(() => Promise.resolve({ ok: true, value: 'refreshed' } as object))
  const remote = new TestRemote(ctx, {
    settings: { describe }, models: { catalog }, compactionControl: { describeProvider }, idleContext: { refreshNow, follow: vi.fn() },
  })
  await ctx.plugin({ inject: [...settingsInject], apply: settingsApply }).await()
  const slots = ctx.get('slots') as SlotRegistry
  slots.register({
    name: 'root', children: Object.fromEntries(SEATS.map(seat => [seat, { kind: 'list', scope: 'root' }])),
  } as never, () => null)
  const fiber = ctx.plugin({ inject: ['slots', 'sessions', 'locale', 'remote', 'remote:compactionControl', 'configForms'], apply: applyIdle })
  await fiber.await()
  return { ctx, slots, remote, catalog, describeProvider, refreshNow, fiber }
}

/** Read the inject function of a registered row, whose type the slot registry does not keep. */
function injectOf(entry: { readonly inject?: unknown }): unknown {
  return entry.inject
}

describe('applyIdle', () => {
  it('registers every surface while the Host serves the settings', async () => {
    const { slots, fiber } = await bench()
    await vi.waitFor(() => { for (const seat of SEATS) expect(slots.entries(seat)).toHaveLength(1) })
    const page = slots.entries('settings.section')[0]!
    expect(page.options).toMatchObject({ id: 'idle-context' })
    expect(resolveSlotLabel(page.options.label)).toBe('闲置上下文')
    await fiber.dispose()
    for (const seat of SEATS) expect(slots.entries(seat)).toHaveLength(0)
  })

  it('registers no settings that the Host does not serve', async () => {
    const { ctx, slots } = await bench(['shell'])
    await vi.waitFor(() => { expect(ctx.configForms.describe().getSnapshot().status).toBe('ready') })
    expect(slots.entries('settings.section')).toHaveLength(0)
  })

  it('reads the models again after a change of providers, but not after a stored rule', async () => {
    const { slots, remote, catalog, describeProvider } = await bench()
    await vi.waitFor(() => { expect(slots.entries('settings.section')).toHaveLength(1) })
    const page = (injectOf(slots.entries('settings.section')[0]!) as () => IdleSettingsPageInjected)()
    page.ensureCatalog()
    page.ensureModelFacts(['openai'])
    remote.emit('settings/document-updated', ['idle-context', 1])
    expect([catalog.mock.calls.length, describeProvider.mock.calls.length]).toEqual([1, 1])
    remote.emit('settings/document-updated', ['llm-openai', 1])
    expect([catalog.mock.calls.length, describeProvider.mock.calls.length]).toEqual([2, 2])
    page.retryCatalog()
    expect(catalog).toHaveBeenCalledTimes(3)
  })

  it('shares one status between the readers of a conversation, and refreshes its cache', async () => {
    const { slots, refreshNow } = await bench()
    await vi.waitFor(() => { expect(slots.entries('conversation.composer.dock')).toHaveLength(1) })
    const inject = injectOf(slots.entries('conversation.composer.dock')[0]!) as (id: SessionId) => IdleStatusPillInjected
    const face = inject(ONE)
    expect(inject(ONE).hooks.idleStatus).toBe(face.hooks.idleStatus)
    expect(() => inject('gone' as SessionId)).toThrow('unavailable')
    expect(await face.refreshNow()).toBe('refreshed')
    refreshNow.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'down', {}) })
    expect(await face.refreshNow()).toBe('failed')
  })
})
