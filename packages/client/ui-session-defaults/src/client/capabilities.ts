/** 把 Host 对技能和 MCP 服务器的答复换成层的列表里的来源，以及没有用上的开关。这里不重新决定哪一层生效。 */
import type { CapabilityLayerMaps, CapabilityOverrides } from '@deepseek-ai/dsh-capability-library/types'
import type { DefaultsSource, PreviewedCapability, PreviewedCapabilityDecision } from '@deepseek-ai/dsh-session-defaults/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { NO_KIT, sourceName, type Copy, type DefaultsCatalog } from './catalog.ts'
import { switchesAt, type SwitchScope } from './capability-store.ts'
import { scopeKey, sourceKey } from './layers.ts'
import { appliedSource, type ComposerPreview, type UnusedGroup, type ValueSource } from './preview.ts'

/** 能力的种类和它所在的列。 */
export const CAPABILITY_FIELDS = { skill: 'skills', mcp: 'mcp' } as const

/** 能力的一列。 */
export type CapabilityField = typeof CAPABILITY_FIELDS[keyof typeof CAPABILITY_FIELDS]

/** 提示里最多写出的名称。 */
const NAMED = 8

/**
 * 判断一层能否保存开关。
 * @param scope - 层。
 * @returns 分组和工作区返回 true。
 */
export function hasSwitches(scope: DefaultsSource['scope']): scope is SwitchScope {
  return scope.kind === 'group' || scope.kind === 'workspace'
}

/**
 * 得出一项结果由哪一层决定。
 * @param decision - Host 给出的依据。
 * @param workspaceId - 预览的工作区。
 * @param kit - 生效的套装的来源。
 * @returns 来源；由能力库的全局开关或项目文件决定时没有对应的层。
 */
export function deciderOf(
  decision: PreviewedCapabilityDecision, workspaceId: WorkspaceId | undefined, kit: DefaultsSource | undefined,
): DefaultsSource | undefined {
  switch (decision.by) {
    case 'default':
    case 'project-file':
    case 'library': return undefined
    case 'group': return { scope: { kind: 'group', groupId: decision.groupId } }
    case 'private':
    case 'shared': return workspaceId === undefined ? undefined : { scope: { kind: 'workspace', workspaceId } }
    case 'kit': return kit === undefined ? undefined : { scope: kit.scope, via: decision.kit }
  }
}

/**
 * 判断一层自己的开关是否没有生效。
 * @param item - Host 给出的一项结果。
 * @param scope - 分组或工作区。
 * @returns 这一层给出了相反的结果时为 true。
 */
export function isLost({ overridden }: PreviewedCapability, scope: SwitchScope): boolean {
  return overridden.some(decision => scope.kind === 'workspace'
    ? decision.by === 'private'
    : decision.by === 'group' && decision.groupId === scope.groupId)
}

/**
 * 补上技能和 MCP 服务器两列：各层自己的开关，以及生效的套装决定的项。
 * @param preview - 聊天框各字段的预览。
 * @param layers - 编辑后的各层开关。
 * @param items - Host 的答复；还没有答复时为空。
 * @param catalog - 页面目录。
 * @param t - 文案。
 * @returns 补上两列的预览。
 */
export function withCapabilities(
  preview: ComposerPreview, layers: CapabilityLayerMaps, items: readonly PreviewedCapability[], catalog: DefaultsCatalog, t: Copy,
): ComposerPreview {
  const kit = appliedSource(preview.sources.kit)
  const sourcesOf = (kind: PreviewedCapability['kind']): readonly ValueSource[] => {
    const listed = new Map(items.filter(item => item.kind === kind).map(item => [item.name, item]))
    const own = preview.rows.toReversed().flatMap(({ scope }): ValueSource[] => {
      if (scope === undefined || !hasSwitches(scope)) return []
      const switches = Object.entries(switchesAt(layers, scope)[CAPABILITY_FIELDS[kind]]).map(([name, value]) => [name, value === 'on'] as const)
      if (switches.length === 0) return []
      const lost = switches.every(([name]) => {
        const item = listed.get(name)
        return item !== undefined && isLost(item, scope)
      })
      return [sourceOf({ scope }, switches, lost ? 'overridden' : 'applied', catalog, t)]
    })
    if (kit === undefined || kit.id === NO_KIT) return own
    const decided = [...listed.values()].filter(({ decidedBy }) => decidedBy.by === 'kit').map(({ name, enabled }) => [name, enabled] as const)
    return decided.length === 0 ? own : [...own, sourceOf({ scope: kit.scope, via: kit.id }, decided, 'applied', catalog, t)]
  }
  return { ...preview, sources: { ...preview.sources, skills: sourcesOf('skill'), mcp: sourcesOf('mcp') } }
}

function sourceOf(
  source: DefaultsSource, switches: readonly (readonly [string, boolean])[], effect: ValueSource['effect'], catalog: DefaultsCatalog, t: Copy,
): ValueSource {
  const on = switches.filter(([, enabled]) => enabled).length
  const off = switches.length - on
  const names = switches.slice(0, NAMED).map(([name, enabled]) => `${enabled ? '+' : '−'}${name}`)
  return {
    ...source, effect, id: '', usable: true, key: sourceKey(source), layerKey: scopeKey(source.scope), layer: sourceName(source, catalog, t),
    short: [on > 0 ? `+${on}` : '', off > 0 ? `−${off}` : ''].filter(text => text !== '').join(' '),
    text: [...names, ...switches.length > NAMED ? [`+${switches.length - NAMED}`] : []].join(t('list.separator')),
  }
}

/**
 * 列出一层没有生效的开关。
 * @param scope - 正在编辑的层。
 * @param switches - 这一层的开关。
 * @param items - Host 的答复。
 * @param workspaceId - 预览的工作区。
 * @param kit - 生效的套装的来源。
 * @returns 按盖住它们的来源归组；套装不受层的次序影响，因此标为 `fixed`。
 */
export function unusedSwitches(
  scope: SwitchScope, switches: CapabilityOverrides, items: readonly PreviewedCapability[], workspaceId: WorkspaceId | undefined,
  kit: DefaultsSource | undefined,
): readonly UnusedGroup[] {
  const groups = new Map<string, { source: DefaultsSource; fields: Set<CapabilityField>; fixed: boolean }>()
  for (const item of items) {
    const field = CAPABILITY_FIELDS[item.kind]
    if (switches[field][item.name] === undefined || !isLost(item, scope)) continue
    const source = deciderOf(item.decidedBy, workspaceId, kit)
    if (source === undefined) continue
    const key = sourceKey(source)
    const group = groups.get(key) ?? { source, fields: new Set(), fixed: item.decidedBy.by === 'kit' }
    group.fields.add(field)
    groups.set(key, group)
  }
  return Array.from(groups.values(), ({ source, fields, fixed }) => ({ source, fields: [...fields], ...fixed ? { fixed } : {} }))
}
