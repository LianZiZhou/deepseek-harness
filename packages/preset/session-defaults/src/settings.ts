/**
 * 对整份设置的检查和整理。纯函数，Host 保存和客户端编辑共用。
 * @module @deepseek-ai/dsh-session-defaults/settings
 */
import type { DefaultsScopeKind, ProviderDefaults, RouteDefaults, SessionDefaults, SessionDefaultsSettings } from './types.ts'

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

function tidyLayer<Layer extends SessionDefaults>(values: Layer): Layer {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as Layer
}

function tidyLayers<Layer extends SessionDefaults>(layers: Readonly<Record<string, Layer>>): Record<string, Layer> {
  const filled = Object.entries(layers).filter(([, values]) => !isEmptyLayer(values))
  return Object.fromEntries(filled.map(([id, values]) => [id, tidyLayer(values)]))
}
