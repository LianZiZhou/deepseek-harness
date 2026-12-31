/**
 * 对整份设置的检查和整理。纯函数，Host 保存和客户端编辑共用。
 * @module @deepseek-ai/dsh-session-defaults/settings
 */
import type { CapabilityLayerOrder } from '@deepseek-ai/dsh-capability-library/types'
import type {
  DefaultsScopeKind, EditableScope, ProviderDefaults, RouteDefaults, SessionDefaults, SessionDefaultsSettings,
} from './types.ts'

/** 用户没有拖动过时的次序，从最低到最高。 */
export const DEFAULT_ORDER: readonly DefaultsScopeKind[] = ['default', 'user', 'group', 'workspace', 'provider', 'model']

/**
 * 说明层的次序为什么不能使用。
 * @param order - 从最低到最高的层。
 * @returns 原因；每一层恰好出现一次时为 undefined。
 */
export function orderProblem(order: readonly string[]): string | undefined {
  const missing = DEFAULT_ORDER.filter(kind => !order.includes(kind))
  if (missing.length > 0) return `order is missing ${missing.join(', ')}`
  const repeated = order.find((kind, index) => order.indexOf(kind) !== index)
  if (repeated !== undefined) return `order repeats ${repeated}`
  return undefined
}

/**
 * 能力库里分组的技能和 MCP 服务器开关的位置：分组层高于工作区层时，它高于工作区自己的开关。
 * @param order - 从最低到最高的层。
 * @returns 分组开关的位置。
 */
export function capabilityOrder(order: readonly DefaultsScopeKind[]): CapabilityLayerOrder {
  return order.indexOf('group') > order.indexOf('workspace') ? 'group-first' : 'project-first'
}

/**
 * 判断一层是否没有填写任何字段。
 * @param values - 一层的值。
 * @returns 没有任何字段时为 true。
 */
export function isEmptyLayer(values: SessionDefaults): boolean {
  return Object.values(values).every(value => value === undefined)
}

/**
 * 去掉没有填写的字段和空的层，使相同的设置总是写成同一份内容。
 * @param settings - 编辑后的设置。
 * @returns 整理后的设置。
 */
export function tidySettings(settings: SessionDefaultsSettings): SessionDefaultsSettings {
  const providers = Object.entries(settings.providers).flatMap(([provider, { defaults, models }]): [string, ProviderDefaults][] => {
    const kept = tidyLayers<RouteDefaults>(models ?? {})
    const own = tidyLayer<RouteDefaults>(defaults ?? {})
    if (isEmptyLayer(own) && Object.keys(kept).length === 0) return []
    return [[provider, {
      ...isEmptyLayer(own) ? {} : { defaults: own },
      ...Object.keys(kept).length === 0 ? {} : { models: kept },
    }]]
  })
  return {
    order: [...settings.order],
    user: tidyLayer(settings.user),
    groups: tidyLayers(settings.groups),
    workspaces: tidyLayers(settings.workspaces),
    providers: Object.fromEntries(providers),
  }
}

/**
 * 判断是否有任何一层填写了值。
 * @param settings - 用户保存的全部层。
 * @returns 至少填写了一个字段时为 true。
 */
export function hasDefaults(settings: SessionDefaultsSettings): boolean {
  const { user, groups, workspaces, providers } = tidySettings(settings)
  return !isEmptyLayer(user) || [groups, workspaces, providers].some(layers => Object.keys(layers).length > 0)
}

/**
 * 读出一层保存的值。
 * @param settings - 用户保存的全部层。
 * @param scope - 要读的层。
 * @returns 这一层的值；没有填写时为空对象。
 */
export function valuesAt(settings: SessionDefaultsSettings, scope: EditableScope): SessionDefaults {
  switch (scope.kind) {
    case 'user': return settings.user
    case 'group': return settings.groups[scope.groupId] ?? {}
    case 'workspace': return settings.workspaces[scope.workspaceId] ?? {}
    case 'provider': return settings.providers[scope.provider]?.defaults ?? {}
    case 'model': return settings.providers[scope.provider]?.models?.[scope.model] ?? {}
  }
}

/**
 * 换掉一层的值。
 * @param settings - 用户保存的全部层。
 * @param scope - 要写的层。
 * @param values - 这一层的新值；供应商层和模型层忽略其中的 `model`。
 * @returns 整理后的新设置。
 */
export function withValuesAt(settings: SessionDefaultsSettings, scope: EditableScope, values: SessionDefaults): SessionDefaultsSettings {
  switch (scope.kind) {
    case 'user': return tidySettings({ ...settings, user: values })
    case 'group': return tidySettings({ ...settings, groups: { ...settings.groups, [scope.groupId]: values } })
    case 'workspace': return tidySettings({ ...settings, workspaces: { ...settings.workspaces, [scope.workspaceId]: values } })
    case 'provider':
    case 'model': {
      const { model: _model, ...route } = values
      const previous = settings.providers[scope.provider]
      const provider: ProviderDefaults = scope.kind === 'provider'
        ? { ...previous, defaults: route }
        : { ...previous, models: { ...previous?.models, [scope.model]: route } }
      return tidySettings({ ...settings, providers: { ...settings.providers, [scope.provider]: provider } })
    }
  }
}

function tidyLayer<Layer extends SessionDefaults>(values: Layer): Layer {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as Layer
}

function tidyLayers<Layer extends SessionDefaults>(layers: Readonly<Record<string, Layer>>): Record<string, Layer> {
  const filled = Object.entries(layers).filter(([, values]) => !isEmptyLayer(values))
  return Object.fromEntries(filled.map(([id, values]) => [id, tidyLayer(values)]))
}
