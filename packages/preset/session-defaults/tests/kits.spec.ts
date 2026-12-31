/** 套件和提示词预设作为默认值时的解析规则，以及从它们一侧编辑设置的操作。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { WorkspaceGroupId, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { describe, expect, it } from 'vitest'
import {
  conflictsOf, DEFAULT_ORDER, layersUsing, planLayers, resolveDefaults, sourcesOf, tidySettings, valuesAt, withoutTarget, withTarget,
} from '../src/resolve.ts'
import type {
  DefaultsBaseline, DefaultsContext, EditableScope, KitDefaults, ResolvedField, SessionDefaults, SessionDefaultsSettings,
} from '../src/types.ts'

const workspaceId = brandString<WorkspaceId>('ws-1')
const groupId = brandString<WorkspaceGroupId>('group-1')
const small = { provider: 'acme', model: 'small' }
const large = { provider: 'acme', model: 'large' }
const baseline: DefaultsBaseline = { agentPreset: 'standard', permission: 'ask', model: small, reasoningEffort: 'low' }
const atUser = { scope: { kind: 'user' } }
const atGroup = { scope: { kind: 'group', groupId } }
const atWorkspace = { scope: { kind: 'workspace', workspaceId } }
const atModel = (model: string) => ({ scope: { kind: 'model', provider: 'acme', model } })

const kit = (values: Partial<KitDefaults>): KitDefaults => ({ promptTemplates: [], ...values })

function settings(part: Partial<SessionDefaultsSettings>): SessionDefaultsSettings {
  return { order: DEFAULT_ORDER, user: {}, groups: {}, workspaces: {}, providers: {}, ...part }
}

interface Given extends Partial<SessionDefaultsSettings> {
  kits?: Record<string, KitDefaults>
  shared?: string
  context?: DefaultsContext
}

function plan({ kits = {}, shared, context, ...part }: Given) {
  const sharedKits = shared === undefined ? {} : { [workspaceId]: shared }
  const planned = planLayers({ settings: settings(part), baseline, kits, sharedKits }, { workspaceId, groupId, ...context })
  return { ...planned, resolved: resolveDefaults(planned.layers) }
}

/** 一个字段的来源，写成 [层, 套件, 值, 去向]。 */
function sources(field: ResolvedField<unknown, unknown> | undefined) {
  return field?.contributions.map(({ scope, via, value, effect }) => [scope.kind, via, value, effect])
}

describe('the values of the winning kit', () => {
  const kits = { house: kit({ agentPreset: 'plan', permission: 'auto', startText: { mode: 'append', text: 'kit' }, promptTemplates: ['style'] }) }

  it('sit directly below the layer that chose it', () => {
    const { resolved, kit: chosen } = plan({
      kits,
      user: { permission: 'plan', startText: { mode: 'append', text: 'user' } },
      groups: { [groupId]: { kit: 'house', agentPreset: 'chat', startText: { mode: 'append', text: 'group' }, promptPresets: { mode: 'append', items: ['notes', 'style'] } } },
      workspaces: { [workspaceId]: { startText: { mode: 'append', text: 'workspace' } } },
    })
    expect(chosen).toEqual({ id: 'house', ...atGroup, fromSharedFile: false })
    expect(sources(resolved.kit)).toEqual([['group', undefined, 'house', 'applied']])
    expect(sources(resolved.agentPreset)).toEqual([
      ['default', undefined, 'standard', 'overridden'], ['group', 'house', 'plan', 'overridden'], ['group', undefined, 'chat', 'applied'],
    ])
    expect(sources(resolved.permission)?.slice(1)).toEqual([['user', undefined, 'plan', 'overridden'], ['group', 'house', 'auto', 'applied']])
    expect(resolved.startText?.value).toBe('user\nkit\ngroup\nworkspace')
    expect(resolved.promptPresets?.value).toEqual({ mode: 'append', items: ['style', 'notes'] })
    // 层自己的值覆盖它所选套件的值，不是冲突。
    expect(conflictsOf(resolved)).toEqual([{ field: 'permission', applied: { ...atGroup, via: 'house' }, overridden: [atUser] }])
    expect([sourcesOf(resolved.permission), sourcesOf(undefined)]).toEqual([[{ ...atGroup, via: 'house' }], []])
  })

  it('leave nothing behind when another layer chooses a different kit', () => {
    const { resolved, kit: chosen } = plan({
      kits: { ...kits, other: kit({ promptTemplates: ['letter'] }) }, user: { kit: 'house' }, workspaces: { [workspaceId]: { kit: 'other' } },
    })
    expect(chosen?.id).toBe('other')
    expect([resolved.agentPreset?.value, resolved.permission?.value, resolved.startText]).toEqual(['standard', 'ask', undefined])
    expect(resolved.promptPresets?.value.items).toEqual(['letter'])
    expect(conflictsOf(resolved)).toEqual([{ field: 'kit', applied: atWorkspace, overridden: [atUser] }])
  })

  it('are absent when a higher layer explicitly uses no kit', () => {
    const { resolved, kit: chosen } = plan({ kits, user: { kit: 'house' }, workspaces: { [workspaceId]: { kit: '' } } })
    expect(chosen).toBeUndefined()
    expect(resolved.kit?.value).toBe('')
    expect(resolved.agentPreset?.value).toBe('standard')
  })

  it('come from the next lower layer when a kit is not stored or cannot be used', () => {
    const part = { kits: { ...kits, broken: kit({}) }, user: { kit: 'house' }, groups: { [groupId]: { kit: 'broken' } }, workspaces: { [workspaceId]: { kit: 'gone' } } }
    const { resolved, kit: chosen } = plan({ ...part, context: { unusableKits: ['broken'] } })
    expect(chosen?.scope).toEqual({ kind: 'user' })
    expect(resolved.agentPreset?.value).toBe('plan')
    expect(sources(resolved.kit)).toEqual([
      ['user', undefined, 'house', 'applied'], ['group', undefined, 'broken', 'unavailable'], ['workspace', undefined, 'gone', 'unavailable'],
    ])
    expect(conflictsOf(resolved)).toEqual([])
    const none = plan({ workspaces: { [workspaceId]: { kit: 'gone' } } })
    expect(none.kit).toBeUndefined()
    expect(none.resolved.kit).toEqual({ value: '', contributions: [{ ...atWorkspace, value: 'gone', effect: 'unavailable' }] })
  })
})

describe('the model of a kit', () => {
  it('decides the model layers, and stays when the layer of that model chooses another kit', () => {
    const { resolved, route, kit: chosen } = plan({
      kits: {
        a: kit({ model: large, reasoningEffort: 'high', permission: 'auto' }),
        b: kit({ model: small, reasoningEffort: 'medium', agentPreset: 'plan' }),
      },
      workspaces: { [workspaceId]: { kit: 'a' } },
      providers: { acme: { models: { large: { kit: 'b' }, small: { kit: 'a' } } } },
    })
    expect(route).toEqual(large)
    expect(chosen).toEqual({ id: 'b', ...atModel('large'), fromSharedFile: false })
    expect(sources(resolved.model)).toEqual([['default', undefined, small, 'overridden'], ['workspace', 'a', large, 'applied']])
    expect(sources(resolved.reasoningEffort)).toEqual([['model', 'b', 'medium', 'applied']])
    expect([resolved.agentPreset?.value, resolved.permission?.value]).toEqual(['plan', 'ask'])
  })

  it('stays as well when the provider layer uses no kit, unless another value decided the model', () => {
    const part = { kits: { a: kit({ model: large }) }, workspaces: { [workspaceId]: { kit: 'a' } }, providers: { acme: { defaults: { kit: '' } } } }
    const kept = plan(part)
    expect([kept.kit, kept.route]).toEqual([undefined, large])
    const own = plan({ ...part, workspaces: { [workspaceId]: { kit: 'a', model: { provider: 'acme', model: 'medium' } } } })
    expect(sources(own.resolved.model)?.map(([kind, via]) => [kind, via])).toEqual([['default', undefined], ['workspace', undefined]])
  })

  it('is ignored when a provider or model layer chose the kit', () => {
    const { resolved, route } = plan({ kits: { a: kit({ model: large, permission: 'auto' }) }, providers: { acme: { defaults: { kit: 'a' } } } })
    expect(route).toEqual(small)
    expect(resolved.model?.value).toEqual(small)
    expect(resolved.permission?.value).toBe('auto')
  })

  it('keeps the kit of a layer that ranks above the model layers', () => {
    const order = ['default', 'user', 'provider', 'model', 'group', 'workspace'] as const
    const { kit: chosen } = plan({
      kits: { a: kit({ model: large }), b: kit({}) }, order, workspaces: { [workspaceId]: { kit: 'a' } }, providers: { acme: { models: { large: { kit: 'b' } } } },
    })
    expect(chosen?.id).toBe('a')
  })

  it('adds the layers of the given model when nothing else gives one', () => {
    const data = {
      settings: settings({ providers: { acme: { models: { large: { permission: 'full' } } } } }), baseline: { permission: 'ask' }, kits: {}, sharedKits: {},
    }
    expect(resolveDefaults(planLayers(data, { route: large }).layers).permission?.value).toBe('full')
    expect(planLayers(data, {}).layers.map(({ scope }) => scope.kind)).toEqual(['default', 'user'])
  })
})

describe('a kit picked in the session', () => {
  const kits = { a: kit({ model: large, permission: 'auto' }), b: kit({ permission: 'plan' }) }

  it('ranks above every layer, whatever their order', () => {
    const { resolved, route, kit: chosen } = plan({
      kits, context: { kit: 'a' }, workspaces: { [workspaceId]: { permission: 'ask' } }, providers: { acme: { models: { large: { kit: 'b', permission: 'ask' } } } },
    })
    expect(chosen?.scope).toEqual({ kind: 'session' })
    expect([route, resolved.permission?.value]).toEqual([large, 'auto'])
    expect(conflictsOf(resolved).map(({ field }) => field)).toEqual(['kit', 'permission'])
  })

  it('may be no kit', () => {
    const { resolved, kit: chosen } = plan({ kits, context: { kit: '' }, user: { kit: 'a' } })
    expect(chosen).toBeUndefined()
    expect([resolved.kit?.value, resolved.model?.value]).toEqual(['', small])
  })
})

describe('a kit from the project file', () => {
  const kits = { strict: kit({ permission: 'plan' }), team: kit({ permission: 'auto', agentPreset: 'chat', model: large }) }

  it('is the workspace layer, without its permission', () => {
    const { resolved, kit: chosen } = plan({ kits, shared: 'team', workspaces: { [workspaceId]: { startText: { mode: 'append', text: 'hi' } } } })
    expect(chosen).toEqual({ id: 'team', ...atWorkspace, fromSharedFile: true })
    expect([resolved.agentPreset?.value, resolved.model?.value, resolved.permission?.value]).toEqual(['chat', large, 'ask'])
    expect(plan({ kits, shared: 'team', workspaces: { [workspaceId]: { kit: 'strict' } } }).kit?.id).toBe('strict')
    expect(plan({ kits, shared: 'team', workspaces: { [workspaceId]: { kit: '' } } }).kit).toBeUndefined()
  })

  it('does not change the permission that the kit chosen without the file gives', () => {
    expect(sources(plan({ kits, shared: 'team', user: { kit: 'strict' } }).resolved.permission))
      .toEqual([['default', undefined, 'ask', 'overridden'], ['user', 'strict', 'plan', 'applied']])
    // 同一个套件的权限保持在用户自己选择它的那一层，不会因为文件越过分组层。
    const same = plan({ kits, shared: 'team', user: { kit: 'team' }, groups: { [groupId]: { permission: 'ask' } } })
    expect(same.kit).toMatchObject({ id: 'team', fromSharedFile: true })
    expect(sources(same.resolved.permission)).toEqual([
      ['default', undefined, 'ask', 'same'], ['user', 'team', 'auto', 'overridden'], ['group', undefined, 'ask', 'applied'],
    ])
    expect(plan({ kits: { ...kits, plain: kit({}) }, shared: 'team', user: { kit: 'plain' } }).resolved.permission?.value).toBe('ask')
  })
})

describe('prompt presets', () => {
  const items = (mode: 'replace' | 'append', ...ids: string[]) => ({ promptPresets: { mode, items: ids } })

  it('stack without repeats, and a replacement above the default layer drops the matched ones too', () => {
    const appended = plan({ user: items('append', 'a'), workspaces: { [workspaceId]: items('append', 'b', 'a') } }).resolved
    expect(appended.promptPresets?.value).toEqual({ mode: 'append', items: ['a', 'b'] })
    const replaced = plan({
      user: items('append', 'a'), groups: { [groupId]: items('replace', 'b') }, providers: { acme: { models: { small: items('append', 'c') } } },
    }).resolved
    expect(replaced.promptPresets?.value).toEqual({ mode: 'replace', items: ['b', 'c'] })
    expect(conflictsOf(replaced)).toEqual([{ field: 'promptPresets', applied: atModel('small'), overridden: [atUser] }])
  })

  it('keep the matched ones when the default layer ranks above the replacement', () => {
    const { resolved } = plan({
      order: ['user', 'group', 'default', 'workspace', 'provider', 'model'], user: items('append', 'a'), groups: { [groupId]: items('replace', 'b') },
    })
    expect(resolved.promptPresets?.value).toEqual({ mode: 'append', items: ['b'] })
  })
})

describe('editing defaults from a kit or prompt preset', () => {
  const every: readonly EditableScope[] = [
    { kind: 'user' }, { kind: 'group', groupId }, { kind: 'workspace', workspaceId }, { kind: 'provider', provider: 'acme' },
    { kind: 'model', provider: 'acme', model: 'small' },
  ]
  const house = { kind: 'kit', id: 'house' } as const
  const style = { kind: 'prompt-preset', id: 'style' } as const

  it.each([house, style])('adds a $kind to every layer, lists the layers, and takes it back', (target) => {
    const start = settings({ user: { permission: 'plan' }, providers: { acme: { models: { small: { reasoningEffort: 'high' } } } } })
    const added = every.reduce((all, scope) => withTarget(all, scope, target), start)
    expect(layersUsing(added, target)).toEqual(every.map(scope => ({ scope, ...target.kind === 'kit' ? {} : { mode: 'append' } })))
    expect(layersUsing(added, { ...target, id: 'other' })).toEqual([])
    expect(every.reduce((all, scope) => withoutTarget(all, scope, target), added)).toEqual(tidySettings(start))
  })

  it('replaces the kit of a layer and joins its prompt presets, whose mode belongs to the whole layer', () => {
    const [user] = every as [EditableScope]
    const first = withTarget(withTarget(settings({ user: { kit: 'other' } }), user, house), user, style, 'replace')
    expect(first.user).toEqual({ kit: 'house', promptPresets: { mode: 'replace', items: ['style'] } })
    const second = withTarget(withTarget(first, user, { ...style, id: 'notes' }), user, style)
    expect(second.user.promptPresets).toEqual({ mode: 'replace', items: ['style', 'notes'] })
    expect(withTarget(second, user, style, 'append').user.promptPresets?.mode).toBe('append')
    expect(withoutTarget(second, user, style).user).toEqual({ kit: 'house', promptPresets: { mode: 'replace', items: ['notes'] } })
    expect(withoutTarget(second, user, { ...house, id: 'other' })).toEqual(second)
    // 用户明确填写的“不使用任何预设”不会因为取消别的项而消失。
    const cleared = settings({ user: { promptPresets: { mode: 'replace', items: [] } } })
    expect(withoutTarget(cleared, user, style)).toEqual(cleared)
  })

  it('reads the values of a layer that is not filled in as empty', () => {
    expect(every.map(scope => valuesAt(settings({}), scope))).toEqual(every.map((): SessionDefaults => ({})))
  })
})
