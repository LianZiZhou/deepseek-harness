/** 供应商与模型的规则列表。已保存但当前不在目录中的路由仍允许撤销。 */
import type { ModelCatalogState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { RateLimitMode, RateLimitRule, RateLimitSettings } from '@deepseek-ai/dsh-command-continue/types'
import { effectiveMode, indexRateLimits, rateLimitKey } from '@deepseek-ai/dsh-command-continue/rules'

/** 设置页中可单独编辑或与其他项一起提交的路由。 */
export interface RateLimitRow extends RateLimitRule {
  readonly key: string
  readonly name: string
  readonly detail: string
  readonly address: string
  readonly mode: RateLimitMode
  readonly own: boolean
  readonly unavailable: boolean
}

type Catalog = NonNullable<ModelCatalogState['value']>

/** 名称以完整 ID 开头时只留下区分套餐的后缀，其余名称原样保留。 */
function modelDetail(id: string, name: string): string {
  if (!name.startsWith(id)) return name
  const rest = name.slice(id.length)
  return rest === '' || /^[\s·•|(（[:：–—-]/u.test(rest) ? rest.replace(/^[\s·•|:：–—-]+/u, '') : name
}

/**
 * 合并已注册的路由和已保存的选择，不把同名模型合并到其他供应商。
 * @param catalog - 模型菜单的最新目录；加载失败时仍保留已保存规则。
 * @param settings - 当前生效的偏好。
 * @param providers - 当前注册的供应商，包括没有可用模型的供应商。
 * @returns 可操作的供应商和模型，每个目标只出现一次。
 */
export function rateLimitRows(
  catalog: Pick<Catalog, 'groups' | 'failures'> | null, settings: RateLimitSettings, providers: readonly { id: string; name: string }[],
): RateLimitRow[] {
  const index = indexRateLimits(settings)
  const rows = new Map<string, RateLimitRow>()
  function add(target: RateLimitRule, name: string, detail: string, unavailable: boolean): void {
    const key = rateLimitKey(target)
    if (rows.has(key)) return
    const { provider, model } = target
    const address = model === undefined ? provider : `${provider}/${model}`
    rows.set(key, { ...target, key, address, name, detail, unavailable, own: index.has(key), mode: effectiveMode(index, target) })
  }
  function providerRow(id: string, name: string, unavailable: boolean): void {
    add({ provider: id }, name, name === id ? '' : id, unavailable)
  }
  for (const group of catalog?.groups ?? []) {
    providerRow(group.id, group.name, false)
    for (const model of group.models) {
      add({ provider: group.id, model: model.id }, model.id, modelDetail(model.id, model.name), false)
    }
  }
  for (const failure of catalog?.failures ?? []) providerRow(failure.id, failure.name, true)
  for (const { id, name } of providers) providerRow(id, name, false)
  for (const { provider, model } of index.values()) {
    providerRow(provider, provider, true)
    if (typeof model === 'string') add({ provider, model }, model, '', true)
  }
  return [...rows.values()]
}
