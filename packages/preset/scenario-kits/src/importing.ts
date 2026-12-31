/** 决定一次 YAML 导入接受哪些套件。纯函数，写入由服务完成。 */
import { documentViolation, kitsViolation, type KitLimits } from './schema.ts'
import type { ScenarioKit, ScenarioKitImportReport } from './types.ts'
import type { ParsedKit } from './yaml.ts'

/** 一次导入的结果：可以写入的套件，和跳过的套件及原因。 */
export interface ImportPlan {
  readonly accepted: ReadonlyMap<string, ScenarioKit>
  readonly skipped: ScenarioKitImportReport['skipped']
}

/**
 * 选出可以写入的套件，使写入后的全部套件仍然可用。
 * @param entries - 文档中的各项，按文档次序。
 * @param options - `stored` 是已保存的套件；`deployment` 是部署提供的套件 id；`replace` 允许覆盖同名的用户套件。
 * @returns 接受和跳过的套件。
 */
export function planImport(entries: readonly ParsedKit[], options: {
  readonly stored: Readonly<Record<string, ScenarioKit>>
  readonly deployment: ReadonlySet<string>
  readonly limits: KitLimits
  readonly replace: boolean
}): ImportPlan {
  const { stored, deployment, limits, replace } = options
  const skipped: { kit: string; reason: string }[] = []
  const candidates = new Map<string, ScenarioKit>()
  for (const entry of entries) {
    if (!entry.ok) skipped.push({ kit: entry.kit, reason: entry.reason })
    else if (deployment.has(entry.kit)) skipped.push({ kit: entry.kit, reason: 'a deployment kit has this id' })
    else if (Object.hasOwn(stored, entry.kit) && !replace) skipped.push({ kit: entry.kit, reason: 'a kit with this id is stored' })
    else {
      const reason = documentViolation(entry.kit, entry.document, limits)
      if (reason === undefined) candidates.set(entry.kit, entry.document)
      else skipped.push({ kit: entry.kit, reason })
    }
  }
  // Drop the kit each violation names until the merged set is usable; a dropped parent drops its children next.
  while (candidates.size > 0) {
    const violation = kitsViolation({ ...stored, ...Object.fromEntries(candidates) }, limits)
    if (violation === undefined) break
    if (candidates.delete(violation.kit)) {
      skipped.push(violation)
      continue
    }
    // A stored kit broke, because a candidate replaced one of its ancestors: import nothing.
    for (const kit of candidates.keys()) skipped.push({ kit, reason: `stored kit "${violation.kit}" would become unusable: ${violation.reason}` })
    candidates.clear()
  }
  // 部分导入允许新增独立套件，但一次替换不能只写回部分原有套件。
  if (replace && skipped.some(entry => !deployment.has(entry.kit)) && [...candidates.keys()].some(kit => Object.hasOwn(stored, kit))) {
    for (const kit of candidates.keys()) skipped.push({ kit, reason: 'another entry failed validation; no kits were replaced' })
    candidates.clear()
  }
  return { accepted: candidates, skipped }
}
