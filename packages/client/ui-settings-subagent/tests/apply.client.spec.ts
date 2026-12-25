/** What the browser half registers, when, what refreshes the model catalogue, and that it all leaves with the fiber. */

import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { RemoteError, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { ModelDirectoryResolver } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import { apply as settingsApply, inject as settingsInject } from '@deepseek-ai/dsh-client-ui-settings/client'
import { apply, inject, NS } from '../src/client/index.ts'
import type { SubagentCardFace } from '../src/client/index.ts'
import { apply as hostApply } from '../src/index.ts'

/** Host catalog answer: the listed provider ids, each with one model. */
function catalog(providers: readonly string[]) {
  return { ok: true as const, value: {
    default: { provider: 'deepseek-account', model: 'chat' }, routableProviders: [], failures: [],
    groups: providers.map(id => ({ id, name: id, models: [{ id: 'chat', name: 'Chat' }] })),
  } }
}

/** One Host view of a served namespace. */
function view(ns: string, revision = 0) {
  return { ns, schema: {}, value: {}, applies: 'live', secrets: [], revision }
}

/** @param served - namespaces the Host describes; omitted answers a failed read. */
async function bench(served?: string[]) {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('zh')
  ctx.provide('locale', locale)
  const models = vi.fn(() => Promise.resolve(catalog(['deepseek-account'])))
  const describeSettings = vi.fn(() => Promise.resolve(served === undefined
    ? { ok: false, error: new RemoteError('gateway/internal', 'no provider', {}) }
    : { ok: true, value: { writable: true, hasDocument: true, namespaces: served.map(ns => view(ns)) } }))
  const remote = new TestRemote(ctx, {
    models: { catalog: models },
    settings: { describe: describeSettings },
    session: {},
    subagents: {},
  })
  ctx.provide('sessions', {} as never)
  await ctx.plugin(ModelDirectoryResolver).await()
  await ctx.plugin({ inject: [...settingsInject], apply: settingsApply }).await()
  return { ctx, slots: ctx.get('slots') as SlotRegistry, describeSettings, models, remote }
}

/** The Plugins page's item slot, as its owner declares it. */
function declareRoot(slots: SlotRegistry): () => void {
  return slots.register({
    name: 'root',
    children: { 'plugins.item': { kind: 'list', scope: 'root' } },
  } as never, () => null)
}

/** The page's inject face once the Host's namespaces are known. */
async function pageFace(slots: SlotRegistry): Promise<SubagentCardFace> {
  await vi.waitFor(() => { expect(slots.entries('plugins.item')).toHaveLength(1) })
  const { inject } = slots.entries('plugins.item')[0]!
  return (inject as (() => SubagentCardFace) & NonNullable<typeof inject>)()
}

describe('ui-settings-subagent apply', () => {
  it('keeps the host Loader entry inert', () => {
    expect(hostApply).not.toThrow()
  })

  it('declares the services it uses', () => {
    expect(inject).toEqual(['slots', 'locale', 'configForms', 'modelDirectories'])
  })

  it('registers one page for both namespaces while the Host serves either, titled in the active locale', async () => {
    const { ctx, slots } = await bench(['subagent', 'subagent-model-selection-settings'])
    declareRoot(slots)

    await ctx.plugin({ inject: [...inject], apply }).await()

    await vi.waitFor(() => { expect(slots.entries('plugins.item')).toHaveLength(1) })
    const entry = slots.entries('plugins.item')[0]!
    expect(entry.options).toMatchObject({ id: 'subagent', order: 10 })
    expect(resolveSlotLabel(entry.options.label)).toBe('子智能体')
    expect(entry.locale).toBe(NS)
    const face = (entry.inject as () => Pick<SubagentCardFace, 'hooks'>)()
    expect(Object.keys(face.hooks).sort()).toEqual(['subagentLimitsCard', 'subagentModelSelectionCard'])
  })

  it('registers the page when only the model namespace is served, and nothing when neither is', async () => {
    const { ctx, slots, describeSettings } = await bench(['subagent-model-selection-settings'])
    declareRoot(slots)
    await ctx.plugin({ inject: [...inject], apply }).await()
    await vi.waitFor(() => { expect(slots.entries('plugins.item')).toHaveLength(1) })
    await ctx.plugin({ inject: [...inject], apply }).dispose()
    expect(slots.entries('plugins.item')).toHaveLength(1)

    const other = await bench(['shell'])
    declareRoot(other.slots)
    await other.ctx.plugin({ inject: [...inject], apply }).await()
    await vi.waitFor(() => { expect(other.describeSettings).toHaveBeenCalled() })
    expect(other.slots.entries('plugins.item')).toHaveLength(0)
    expect(describeSettings).toHaveBeenCalled()
  })

  it.each([
    ['a stored provider key', 'credentials/reference-updated'],
    ['a stored sign-in', 'credentials/record-updated'],
    ['a synchronized model list', 'llm/models-updated'],
    ['a changed adapter', 'llm/adapters-updated'],
    ['a changed settings document', 'settings/document-updated'],
  ] as const)('lists the models %s adds without reopening the page', async (_change, event) => {
    const { ctx, slots, remote, models } = await bench(['subagent-model-selection-settings'])
    declareRoot(slots)
    await ctx.plugin({ inject: [...inject], apply }).await()
    const face = await pageFace(slots)
    const providers = () => face.hooks.subagentModelSelectionCard.getSnapshot().candidates.map(({ provider }) => provider)
    await vi.waitFor(() => { expect(providers()).toEqual(['deepseek-account']) })

    models.mockResolvedValue(catalog(['deepseek-account', 'anthropic']))
    remote.emit(event, [] as never)

    await vi.waitFor(() => { expect(providers()).toEqual(['deepseek-account', 'anthropic']) })
  })

  it('retries a failed catalog and reads its badges in the page language', async () => {
    const { ctx, slots, remote, models } = await bench(['subagent-model-selection-settings'])
    declareRoot(slots)
    await ctx.plugin({ inject: [...inject], apply }).await()
    const face = await pageFace(slots)
    const state = () => face.hooks.subagentModelSelectionCard.getSnapshot()
    await vi.waitFor(() => { expect(state().catalogStatus).toBe('ready') })
    models.mockResolvedValue({ ok: false, error: new RemoteError('gateway/internal', 'offline', {}) } as never)
    remote.emit('llm/models-updated', [] as never)
    await vi.waitFor(() => { expect(state().catalogStatus).toBe('error') })
    expect(state().candidates).toHaveLength(1)

    const answer = catalog(['deepseek-account'])
    Object.assign(answer.value.groups[0]!.models[0]!, { badge: { text: { zh: '新', en: 'New' }, tone: 'info' } })
    models.mockResolvedValue(answer)
    face.retryCatalog()
    await vi.waitFor(() => { expect(state().candidates[0]?.badge).toEqual({ text: '新', tone: 'info' }) })
  })

  it('renames providers with the language and drops drafts with the connection', async () => {
    const { ctx, slots } = await bench(['subagent-model-selection-settings'])
    declareRoot(slots)
    await ctx.plugin({ inject: [...inject], apply }).await()
    const face = await pageFace(slots)
    const state = () => face.hooks.subagentModelSelectionCard.getSnapshot()
    await vi.waitFor(() => { expect(state().candidates).toHaveLength(1) })
    const pickerGroups = vi.spyOn(ctx.get('modelDirectories') as ModelDirectoryResolver, 'pickerGroups')
      .mockImplementation(groups => groups.map(group => ({ ...group, name: 'Renamed' })))
    ;(ctx.get('locale') as LocaleRuntime).setLocale('en')
    expect(state().candidates[0]?.providerName).toBe('Renamed')
    pickerGroups.mockRestore()

    const { draftGeneration } = state()
    ctx.emit('connection/reset')
    expect(state().draftGeneration).not.toBe(draftGeneration)
  })

  it('collapses the page on teardown', async () => {
    const { ctx, slots } = await bench(['subagent'])
    declareRoot(slots)
    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    await vi.waitFor(() => { expect(slots.entries('plugins.item')).toHaveLength(1) })

    await fiber.dispose()

    expect(slots.entries('plugins.item')).toHaveLength(0)
  })
})
