import { brandString } from '@deepseek-ai/dsh-brand'
import type { WorkspaceGroupId, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { describe, expect, it } from 'vitest'
import { conflictsOf, DEFAULT_ORDER, orderProblem, planLayers, resolveDefaults } from '../src/resolve.ts'
import type { DefaultsContext, DefaultsData, SessionDefaults, SessionDefaultsSettings } from '../src/types.ts'

const workspaceId = brandString<WorkspaceId>('ws-1')
const groupId = brandString<WorkspaceGroupId>('group-1')
const flash = { provider: 'deepseek', model: 'flash' }
const pro = { provider: 'deepseek', model: 'pro' }
const baseline: SessionDefaults = { agentPreset: 'ptc', permission: 'ask', model: flash, reasoningEffort: 'low' }

function settings(part: Partial<SessionDefaultsSettings>): SessionDefaultsSettings {
  return { order: DEFAULT_ORDER, user: {}, groups: {}, workspaces: {}, providers: {}, ...part }
}

function data(part: Partial<SessionDefaultsSettings>, base: SessionDefaults = baseline): DefaultsData {
  return { settings: settings(part), baseline: base, kits: {}, sharedKits: {} }
}

function resolve(part: Partial<SessionDefaultsSettings>, context: DefaultsContext = { workspaceId, groupId }) {
  return resolveDefaults(planLayers(data(part), context).layers)
}

describe('default order', () => {
  it('uses the deployment values when nothing is set', () => {
    const resolved = resolve({})
    expect([resolved.agentPreset?.value, resolved.permission?.value, resolved.model?.value, resolved.reasoningEffort?.value]).toEqual(['ptc', 'ask', flash, 'low'])
    expect(resolved.startText).toBeUndefined()
    expect(conflictsOf(resolved)).toEqual([])
  })

  it('leaves a field empty that no layer and no deployment value sets', () => {
    expect(resolveDefaults(planLayers(data({ user: { agentPreset: 'chat' } }, {}), {}).layers)).toEqual({
      agentPreset: { value: 'chat', contributions: [{ scope: { kind: 'user' }, value: 'chat', effect: 'applied' }] },
    })
  })

  it('lets each narrower layer win: user, group, workspace, provider, model', () => {
    const layers: Partial<SessionDefaultsSettings>[] = [
      { user: { permission: 'user' } },
      { groups: { [groupId]: { permission: 'group' } } },
      { workspaces: { [workspaceId]: { permission: 'workspace' } } },
      { providers: { deepseek: { defaults: { permission: 'provider' } } } },
      { providers: { deepseek: { defaults: { permission: 'provider' }, models: { flash: { permission: 'model' } } } } },
    ]
    const upTo = (index: number): Partial<SessionDefaultsSettings> =>
      layers.slice(0, index + 1).reduce((all, layer) => ({ ...all, ...layer }), {})
    const winners = layers.map((_, index) => resolve(upTo(index)).permission?.value)
    expect(winners).toEqual(['user', 'group', 'workspace', 'provider', 'model'])
  })

  it('ignores a group, workspace, provider, or model the Session does not belong to', () => {
    const resolved = resolve({
      groups: { other: { permission: 'group' } },
      workspaces: { other: { permission: 'workspace' } },
      providers: { other: { defaults: { permission: 'provider' } }, deepseek: { models: { pro: { permission: 'model' } } } },
    })
    expect(resolved.permission?.value).toBe('ask')
  })
})

describe('model layers', () => {
  it('follow the model that a workspace selects, not the default model', () => {
    const plan = planLayers(data({
      workspaces: { [workspaceId]: { model: pro } },
      providers: { deepseek: { models: { flash: { permission: 'flash' }, pro: { permission: 'pro' } } } },
    }), { workspaceId })
    expect(plan.route).toEqual(pro)
    expect(resolveDefaults(plan.layers).permission?.value).toBe('pro')
  })

  it('follow the model already chosen in the Session', () => {
    const resolved = resolve({ providers: { deepseek: { models: { pro: { permission: 'pro' } } } } }, { route: pro })
    expect(resolved.permission?.value).toBe('pro')
  })

  it('drop the default reasoning effort when another model runs', () => {
    expect(resolve({ user: { model: pro } }).reasoningEffort).toBeUndefined()
    expect(resolve({ user: { model: pro, reasoningEffort: 'high' } }).reasoningEffort?.value).toBe('high')
  })

  it('are absent while no layer names a model', () => {
    const plan = planLayers(data({ providers: { deepseek: { defaults: { permission: 'provider' } } } }, { permission: 'ask' }), {})
    expect(plan.route).toBeUndefined()
    expect(resolveDefaults(plan.layers).permission?.value).toBe('ask')
  })
})

describe('changed order', () => {
  it('lets the user layer win over the model layer when it is dragged above', () => {
    const part = { user: { permission: 'user' }, providers: { deepseek: { models: { flash: { permission: 'model' } } } } }
    expect(resolve(part).permission?.value).toBe('model')
    expect(resolve({ ...part, order: ['default', 'group', 'workspace', 'provider', 'model', 'user'] }).permission?.value).toBe('user')
  })

  it('lets the default layer sit at any position, above the layers below it', () => {
    const kinds = ['user', 'group', 'workspace', 'provider', 'model'] as const
    const everyLayer: Partial<SessionDefaultsSettings> = {
      user: { permission: 'user' }, groups: { [groupId]: { permission: 'group' } }, workspaces: { [workspaceId]: { permission: 'workspace' } },
      providers: { deepseek: { defaults: { permission: 'provider' }, models: { flash: { permission: 'model' } } } },
    }
    for (let position = 0; position <= kinds.length; position += 1) {
      const order = [...kinds.slice(0, position), 'default' as const, ...kinds.slice(position)]
      expect(orderProblem(order)).toBeUndefined()
      const { permission } = resolve({ ...everyLayer, order })
      expect(permission?.contributions.map(({ scope }) => scope.kind)).toEqual(order)
      expect(permission?.value).toBe(position === kinds.length ? 'ask' : 'model')
    }
  })

  it('reports user values hidden by the default layer when it is dragged to the top', () => {
    const resolved = resolve({ user: { permission: 'user' }, order: ['user', 'group', 'workspace', 'provider', 'model', 'default'] })
    expect(resolved.permission?.value).toBe('ask')
    expect(conflictsOf(resolved)).toEqual([{ field: 'permission', applied: { scope: { kind: 'default' } }, overridden: [{ scope: { kind: 'user' } }] }])
  })
})

describe('starting text', () => {
  const user = { startText: { mode: 'replace', text: 'A' } } as const

  it('stacks appended text after the lower layers', () => {
    const resolved = resolve({ user, workspaces: { [workspaceId]: { startText: { mode: 'append', text: 'B' } } } })
    expect(resolved.startText?.value).toBe('A\nB')
    expect(resolved.startText?.contributions.map(entry => entry.effect)).toEqual(['applied', 'applied'])
    expect(conflictsOf(resolved)).toEqual([])
  })

  it('drops the lower layers at a replacement and reports them', () => {
    const resolved = resolve({
      user,
      groups: { [groupId]: { startText: { mode: 'replace', text: 'B' } } },
      workspaces: { [workspaceId]: { startText: { mode: 'append', text: 'C' } } },
    })
    expect(resolved.startText?.value).toBe('B\nC')
    expect(conflictsOf(resolved)).toEqual([{ field: 'startText', applied: { scope: { kind: 'workspace', workspaceId } }, overridden: [{ scope: { kind: 'user' } }] }])
  })

  it('is cleared by an empty replacement', () => {
    expect(resolve({ user, workspaces: { [workspaceId]: { startText: { mode: 'replace', text: '' } } } }).startText?.value).toBe('')
  })
})

describe('conflicts', () => {
  it('name the layer that applies and every different value it covers', () => {
    const resolved = resolve({
      user: { permission: 'full' },
      groups: { [groupId]: { permission: 'plan' } },
      workspaces: { [workspaceId]: { permission: 'full' } },
      providers: { deepseek: { models: { flash: { permission: 'plan' } } } },
    })
    expect(conflictsOf(resolved)).toEqual([{
      field: 'permission',
      applied: { scope: { kind: 'model', ...flash } },
      overridden: [{ scope: { kind: 'user' } }, { scope: { kind: 'workspace', workspaceId } }],
    }])
    expect(resolved.permission?.contributions.map(entry => entry.effect)).toEqual(['overridden', 'overridden', 'same', 'overridden', 'applied'])
  })
})
