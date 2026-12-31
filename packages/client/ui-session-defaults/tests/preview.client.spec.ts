/** 预览、层和目录的计算；合并规则来自 Host 的解析函数，这里只测换算和显示。 */
import { describe, expect, it } from 'vitest'
import type { DefaultsScope, EditableScope, KitDefaults, SessionDefaultsSettings } from '@deepseek-ai/dsh-session-defaults/types'
import {
  layerName, layerShortName, modelChoices, modelName, providerName, routeId, routeOf, type DefaultsCatalog,
} from '../src/client/catalog.ts'
import { FIELDS } from '../src/client/fields.ts'
import { scopeKey, sourceIcon, sourceKey } from '../src/client/layers.ts'
import {
  appliedSource, contextFor, overriddenSources, placeOf, previewOf, rowsOf, unusedOf, type PreviewContext, type PreviewInput,
} from '../src/client/preview.ts'
import {
  APP, BASELINE, BIG, catalogOf, copy, FLASH, FRONT, IDLE, NOTES, PERMISSIONS, PRO, READY_MODES, SITE, viewOf,
} from './fixture.client.tsx'

const SCOPES: readonly DefaultsScope[] = [
  { kind: 'user' },
  { kind: 'group', groupId: FRONT },
  { kind: 'workspace', workspaceId: APP },
  { kind: 'provider', provider: 'deepseek' },
  { kind: 'model', ...PRO },
]

function input(
  settings: Partial<SessionDefaultsSettings> = {},
  context: PreviewContext = { workspaceId: APP, groupId: FRONT },
  catalog: DefaultsCatalog = catalogOf(),
): PreviewInput {
  return { data: viewOf(settings), context, catalog }
}

describe('layers', () => {
  it('gives every object of every layer its own key', () => {
    const scopes: DefaultsScope[] = [{ kind: 'session' }, { kind: 'default' }, ...SCOPES, { kind: 'model', ...FLASH }, { kind: 'workspace', workspaceId: SITE }]
    expect(new Set(scopes.map(scopeKey)).size).toBe(scopes.length)
  })

  it('tells the values of a layer from those of the kit it chose', () => {
    const scope: DefaultsScope = { kind: 'user' }
    expect(sourceKey({ scope })).toBe(scopeKey(scope))
    expect(sourceKey({ scope, via: 'review' })).not.toBe(scopeKey(scope))
    expect(sourceIcon({ scope })).not.toBe(sourceIcon({ scope, via: 'review' }))
  })
})

describe('catalog', () => {
  it('names every layer, and falls back to ids for objects that are gone', () => {
    const catalog = catalogOf()
    const names = (scopes: readonly DefaultsScope[]) => scopes.map(scope => layerName(scope, catalog, copy))
    expect(names([{ kind: 'session' }, { kind: 'default' }, ...SCOPES])).toEqual(['This session', 'Default', 'Global', 'Front', 'App', 'DeepSeek', 'DeepSeek-Pro'])
    expect(names([
      { kind: 'group', groupId: 'g' as typeof FRONT }, { kind: 'workspace', workspaceId: 'w' as typeof APP }, { kind: 'provider', provider: 'p' },
    ])).toEqual(['g', 'w', 'p'])
    expect(layerShortName({ kind: 'model', ...PRO }, catalog, copy)).toBe('Pro')
    expect(layerShortName({ kind: 'provider', provider: 'deepseek' }, catalog, copy)).toBe('DeepSeek')
  })

  it('calls a value unusable only once its catalog is loaded without it', () => {
    const waiting = catalogOf({
      modes: { ...READY_MODES, status: 'loading', options: [], offered: [] }, permissions: { value: null }, models: { value: null, status: 'loading', error: null },
    })
    const loaded = catalogOf()
    const gone = { provider: 'deepseek', model: 'gone' }
    expect([waiting.modes.nameOf('x'), waiting.permissions.nameOf('x'), modelName(waiting, gone)].map(({ usable }) => usable)).toEqual([true, true, true])
    expect([loaded.modes.nameOf('x'), loaded.permissions.nameOf('x'), modelName(loaded, gone)].map(({ usable }) => usable)).toEqual([false, false, false])
    expect(waiting.permissions.choices).toEqual([])
    expect(modelChoices(waiting)).toEqual([])
    expect(providerName(waiting, 'deepseek')).toBe('deepseek')
  })

  it('offers what the composer offers, with its badges, icons, and locked entries', () => {
    const { choices, nameOf } = catalogOf({ permissions: PERMISSIONS }).permissions
    expect(choices.map(({ id, badge, disabled, icon }) => [id, badge, disabled, icon !== undefined])).toEqual([
      ['ask', undefined, false, true], ['write', undefined, false, false], ['auto', 'Trial', false, false], ['locked', undefined, true, false],
    ])
    expect(nameOf('ask').icon).toBeDefined()
    expect(nameOf('write').icon).toBeUndefined()
  })

  it('lists models by provider without the providers that have none', () => {
    expect(modelChoices(catalogOf()).map(({ label, choices }) => [label, ...choices.map(choice => choice.label)]))
      .toEqual([['DeepSeek', 'DeepSeek-Pro', 'Flash'], ['Other', 'Big']])
    expect(routeOf(routeId(BIG))).toEqual(BIG)
  })
})

describe('fields', () => {
  it('turns every value into a menu entry and back', () => {
    const values = { agentPreset: 'chat', permission: 'write', model: BIG, reasoningEffort: 'low' } as const
    for (const field of ['agentPreset', 'permission', 'model', 'reasoningEffort'] as const) {
      const id = FIELDS[field].idOf(values)
      expect(FIELDS[field].valuesOf(id as string)).toEqual({ [field]: values[field] })
      expect(FIELDS[field].idOf({})).toBeUndefined()
    }
    expect(FIELDS.startText.idOf(FIELDS.startText.valuesOf('Hi'))).toBe('Hi')
    expect(FIELDS.startText.choices(catalogOf(), PRO)).toEqual([])
  })

  it('offers the efforts of the model in the preview', () => {
    const effort = FIELDS.reasoningEffort
    const catalog = catalogOf()
    const efforts = (route: typeof PRO) => effort.choices(catalog, route)[0]?.choices.map(({ label }) => label)
    expect([efforts(PRO), efforts(BIG), efforts({ provider: 'x', model: 'x' })]).toEqual([['High', 'Low'], ['High'], []])
    expect(effort.nameOf('low', catalog, PRO)).toEqual({ text: 'Low', short: 'Low', usable: true })
    expect(effort.nameOf('low', catalog, BIG).usable).toBe(false)
    expect(effort.nameOf('low', catalog, { provider: 'x', model: 'x' })).toEqual({ text: 'low', short: 'low', usable: true })
    expect(effort.choices(catalog, undefined)[0]?.choices.map(({ label }) => label)).toEqual(['High', 'Low'])
    expect(effort.nameOf('low', catalog, undefined)).toEqual({ text: 'Low', short: 'Low', usable: true })
    expect(effort.choices(catalogOf({ models: { value: null, status: 'loading', error: null } }), undefined)[0]?.choices).toEqual([])
  })
})

describe('preview', () => {
  it('shows each value with the layer it comes from and the layers it covers', () => {
    const preview = previewOf(input({
      user: { permission: 'write', agentPreset: 'chat' }, workspaces: { [APP]: { permission: 'auto' } },
    }), copy)
    const { permission, agentPreset } = preview.sources
    expect(appliedSource(permission)).toMatchObject({ layer: 'App', text: 'Auto' })
    expect(overriddenSources(permission).map(({ layer }) => layer)).toEqual(['Global'])
    expect(overriddenSources(agentPreset)).toEqual([])
    expect(preview.route).toEqual(PRO)
    expect(preview.sources.startText).toEqual([])
  })

  it('lists the layers from the highest down and leaves a missing place without an object', () => {
    const places = (context?: PreviewContext) => {
      const { data: { settings: { order } }, ...others } = input({}, context)
      return { ...others, order }
    }
    expect(rowsOf(places(), PRO, copy).map(({ name }) => name)).toEqual(['Pro', 'DeepSeek', 'App', 'Front', 'Global', 'Default'])
    expect(rowsOf(places({}), PRO, copy).filter(({ scope }) => scope === undefined).map(({ name }) => name)).toEqual(['Workspace', 'Group'])
  })

  it('replaces a preset model that the catalog no longer has, as the Host does', () => {
    const settings = { user: { model: { provider: 'deepseek', model: 'gone' } } }
    const preview = previewOf(input(settings), copy)
    expect(preview.missing).toEqual({ model: 'gone', fallback: 'DeepSeek-Pro' })
    expect(preview.route).toEqual(PRO)
    expect(previewOf(input(settings, {}, catalogOf({ models: { value: null, status: 'loading', error: null } })), copy).missing).toBeUndefined()
    const baseline = { ...BASELINE, model: settings.user.model }
    expect(previewOf({ ...input(), data: viewOf({}, { baseline }) }, copy).missing).toBeUndefined()
  })

  it('shows the values of a kit as coming from the layer that chose it', () => {
    const review: KitDefaults = {
      agentPreset: 'chat', permission: 'write', startText: { mode: 'append', text: 'List the problems' }, promptTemplates: [],
    }
    const data = viewOf({ user: { startText: { mode: 'append', text: 'Hi' } }, groups: { [FRONT]: { kit: 'review', permission: 'auto' } } }, { kits: { review } })
    const { sources } = previewOf({ ...input(), data }, copy)
    expect(appliedSource(sources.agentPreset)).toMatchObject({ layer: 'Kit · Front', text: 'Chat', via: 'review' })
    expect(sources.startText.map(({ layer, text }) => [layer, text])).toEqual([['Global', 'Hi'], ['Kit · Front', 'List the problems']])
    expect(appliedSource(sources.permission)).toMatchObject({ layer: 'Front', text: 'Auto' })
    expect(overriddenSources(sources.permission).map(({ layer }) => layer)).toEqual(['Kit · Front'])
    const unused = viewOf({ user: { agentPreset: 'standard' }, groups: { [FRONT]: { kit: 'review' } } }, { kits: { review } })
    expect(unusedOf({ ...input(), data: unused }, { kind: 'user' })).toEqual([
      { source: { scope: { kind: 'group', groupId: FRONT }, via: 'review' }, fields: ['agentPreset'] },
    ])
  })

  it('groups the unused values of a layer by the layer that covers them', () => {
    const settings = {
      user: { permission: 'write', agentPreset: 'chat', reasoningEffort: 'low' },
      workspaces: { [APP]: { permission: 'auto', agentPreset: 'standard' } }, providers: { deepseek: { defaults: { reasoningEffort: 'high' } } },
    }
    expect(unusedOf(input(settings), { kind: 'user' })).toEqual([
      { source: { scope: { kind: 'workspace', workspaceId: APP } }, fields: ['agentPreset', 'permission'] },
      { source: { scope: { kind: 'provider', provider: 'deepseek' } }, fields: ['reasoningEffort'] },
    ])
    expect(unusedOf(input(settings), { kind: 'workspace', workspaceId: APP })).toEqual([])
  })
})

describe('preview place', () => {
  it('finds the group of a workspace', () => {
    expect(placeOf(catalogOf(), undefined)).toEqual({})
    expect(placeOf(catalogOf(), SITE)).toEqual({ workspaceId: SITE, groupId: FRONT })
    expect(placeOf(catalogOf(), NOTES)).toEqual({ workspaceId: NOTES })
  })

  it('moves to a place where the picked layer takes part', () => {
    const at = (scope: EditableScope, context: PreviewContext, settings = {}) => contextFor(input(settings, context), scope)
    const notes = { workspaceId: NOTES }
    expect(at({ kind: 'user' }, notes)).toBe(notes)
    expect(at({ kind: 'workspace', workspaceId: SITE }, { ...notes, route: BIG })).toEqual({ workspaceId: SITE, groupId: FRONT })
    expect(at({ kind: 'group', groupId: FRONT }, notes)).toEqual({ workspaceId: APP, groupId: FRONT })
    expect(at({ kind: 'group', groupId: IDLE }, notes)).toEqual({ groupId: IDLE })
    const site = { workspaceId: SITE, groupId: FRONT }
    expect(at({ kind: 'group', groupId: FRONT }, site)).toBe(site)
  })

  it('assumes a model only when the presets do not already lead to the picked provider or model', () => {
    const at = (scope: EditableScope, context: PreviewContext) => contextFor(input({}, context), scope)
    const assumed = { workspaceId: NOTES, route: BIG }
    expect(at({ kind: 'provider', provider: 'other' }, assumed)).toBe(assumed)
    expect(at({ kind: 'provider', provider: 'deepseek' }, assumed)).toEqual({ workspaceId: NOTES })
    expect(at({ kind: 'provider', provider: 'other' }, {})).toEqual({ route: BIG })
    expect(at({ kind: 'provider', provider: 'bare' }, {})).toEqual({ route: { provider: 'bare', model: '' } })
    expect(at({ kind: 'model', ...PRO }, assumed)).toEqual({ workspaceId: NOTES })
    expect(at({ kind: 'model', ...FLASH }, assumed)).toEqual({ workspaceId: NOTES, route: FLASH })
  })
})
