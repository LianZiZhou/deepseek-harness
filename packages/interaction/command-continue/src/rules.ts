/** 限流恢复的精确路由匹配与批量编辑。 */
import type { RateLimitException, RateLimitMode, RateLimitRule, RateLimitSettings } from './types.ts'

type Rule = RateLimitRule & { readonly mode: RateLimitMode }
type Index = ReadonlyMap<string, Rule>

/**
 * 供应商和模型各占一个字段，不拆分模型中的路径或版本后缀。
 * @param target - 供应商或完整模型路由。
 * @returns 标识这一条规则的键。
 */
export function rateLimitKey(target: RateLimitRule): string {
  return JSON.stringify(target.model === undefined ? [target.provider] : [target.provider, target.model])
}

/**
 * 将保存的授权与例外按范围合并；同一范围有冲突时优先采用例外。
 * @param settings - 已接受的偏好。
 * @returns 供 Host 判定和设置页显示的规则索引。
 */
export function indexRateLimits(settings: {
  readonly autoResume: readonly RateLimitRule[]
  readonly rateLimitExceptions: readonly RateLimitException[]
}): Index {
  const rules = new Map<string, Rule>()
  for (const entry of settings.autoResume) rules.set(rateLimitKey(entry), { ...entry, mode: 'auto' })
  for (const entry of settings.rateLimitExceptions) rules.set(rateLimitKey(entry), entry)
  return rules
}

/**
 * 总开关开启时，精确模型覆盖供应商，没有配置的路由每次询问。
 * @param index - 当前规则索引。
 * @param target - 供应商或完整模型路由。
 * @returns 此路由的行为，不包含总开关。
 */
export function effectiveMode(index: Index, target: RateLimitRule): RateLimitMode {
  return index.get(rateLimitKey(target))?.mode ?? index.get(rateLimitKey({ provider: target.provider }))?.mode ?? 'ask'
}

/**
 * 只更新指定的范围。改动供应商不清除它的模型例外。
 * @param settings - 开始编辑时的设置。
 * @param targets - 一次提交涉及的供应商和模型。
 * @param mode - 指定行为；inherit 删除直接设置，重新跟随上级。
 * @returns 保留其他路由的新设置。
 */
export function changeRateLimits(
  settings: RateLimitSettings, targets: readonly RateLimitRule[], mode: RateLimitMode | 'inherit',
): RateLimitSettings {
  const edits = new Map(targets.map(target => [rateLimitKey(target), target]))
  const keep = (entry: RateLimitRule): boolean => !edits.has(rateLimitKey(entry))
  const autoResume = settings.autoResume.filter(keep)
  const rateLimitExceptions: RateLimitException[] = settings.rateLimitExceptions.filter(keep)
  for (const { provider, model } of edits.values()) {
    const target = model === undefined ? { provider } : { provider, model }
    if (mode === 'auto') autoResume.push(target)
    else if (mode === 'off' || (mode === 'ask' && model !== undefined)) rateLimitExceptions.push({ ...target, mode })
  }
  return { ...settings, autoResume, rateLimitExceptions }
}
