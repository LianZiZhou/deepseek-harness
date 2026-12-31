/**
 * 套件引用校验和依赖优先的展开顺序。保存、导入、预览和应用共用同一次序与模式判定。
 * @module @deepseek-ai/dsh-scenario-kits/expand
 */

import type { KitViolation } from './schema.ts'
import type { ScenarioKit, ScenarioKitExpansion, ScenarioKitListMode, ScenarioKitStartText } from './types.ts'

/** 相邻两段起始文本之间的分隔。 */
const START_TEXT_JOIN = '\n'

type ResolvedKit = { document: ScenarioKit; skills?: ScenarioKitListMode; mcp?: ScenarioKitListMode }

/**
 * 读取直接依赖，不改变原套件文档。
 * @param document - 已解析的套件。
 * @returns 直接引用，旧格式的父项在最前。
 */
export function parentsOf(document: ScenarioKit): readonly string[] {
  const includes = document.includes ?? []
  return document.extends === undefined ? includes : [document.extends, ...includes]
}

/**
 * 按首次完成展开的顺序保存每个套件的有效模式。共享祖先只贡献一次资源，但每条分支都继承其模式。
 * @param kits - 可用的套件。
 * @param roots - 待校验的入口。
 * @returns 依赖优先的套件及其模式，或第一个不能解析的引用路径。
 */
export function scanKits(
  kits: Readonly<Record<string, ScenarioKit>>,
  roots: readonly string[],
): { ordered: Map<string, ResolvedKit> } | KitViolation {
  const ordered = new Map<string, ResolvedKit>()
  const path = new Set<string>()

  function visit(kit: string): KitViolation | undefined {
    if (ordered.has(kit)) return undefined
    const document = kits[kit]
    if (document === undefined || !Object.hasOwn(kits, kit)) {
      return { kit: [...path].at(-1) ?? kit, reason: `kit not stored: ${[...path, kit].join(' > ')}` }
    }
    if (path.has(kit)) return { kit, reason: `kit cycle: ${[...path, kit].join(' > ')}` }
    path.add(kit)
    const parents = parentsOf(document)
    const seen = new Set<string>()
    const modes: ResolvedKit = { document }
    for (const parent of parents) {
      if (seen.has(parent)) return { kit, reason: `repeated reference: ${[...path, parent].join(' > ')}` }
      seen.add(parent)
      const problem = visit(parent)
      if (problem !== undefined) return problem
      for (const field of ['skills', 'mcp'] as const) {
        const inherited = ordered.get(parent)?.[field]
        if (document[field] !== undefined || inherited === undefined) continue
        if (modes[field] !== undefined && modes[field] !== inherited) {
          const sources = parents.filter(id => ordered.get(id)?.[field] !== undefined)
          const details = sources.map(id => `${id}: ${ordered.get(id)?.[field]}`).join(', ')
          return { kit, reason: `${[...path].join(' > ')}: choose ${field}.mode explicitly (${details})` }
        }
        modes[field] = inherited
      }
    }
    if (document.skills !== undefined) modes.skills = document.skills.mode
    if (document.mcp !== undefined) modes.mcp = document.mcp.mode
    path.delete(kit)
    ordered.set(kit, modes)
    return undefined
  }

  for (const root of roots) {
    const problem = visit(root)
    if (problem !== undefined) return problem
  }
  return { ordered }
}

/**
 * 按依赖先于引用方的顺序去重并合并套件。
 * @param kits - 所有套件，以标识符为键。
 * @param kit - 待展开的入口套件。
 * @returns 按依赖顺序去重的资源，以及最后指定的模式、权限、模型和推理强度；引用或列表模式无效时不生成结果。
 */
export function expandKit(kits: Readonly<Record<string, ScenarioKit>>, kit: string): ScenarioKitExpansion | undefined {
  const result = scanKits(kits, [kit])
  if ('reason' in result) return undefined
  const templates = new Set<string>()
  const skills = new Set<string>()
  const mcp = new Set<string>()
  let agentPreset: string | undefined
  let permission: string | undefined
  let model: ScenarioKit['model']
  let reasoningEffort: string | undefined
  let startText: ScenarioKitStartText | undefined
  for (const { document } of result.ordered.values()) {
    if (document.agentPreset !== undefined) agentPreset = document.agentPreset
    if (document.permission !== undefined) permission = document.permission
    // 推理强度由模型定义，换了模型就不再沿用依赖项的强度。
    if (document.model !== undefined) {
      model = document.model
      reasoningEffort = undefined
    }
    if (document.reasoningEffort !== undefined) reasoningEffort = document.reasoningEffort
    if (document.startText !== undefined) startText = joinStartText(startText, document.startText)
    for (const item of document.promptTemplates ?? []) templates.add(item)
    for (const item of document.skills?.items ?? []) skills.add(item)
    for (const item of document.mcp?.items ?? []) mcp.add(item)
  }
  const modes = result.ordered.get(kit)
  return {
    chain: [...result.ordered.keys()].reverse(),
    ...agentPreset === undefined ? {} : { agentPreset },
    ...permission === undefined ? {} : { permission },
    ...model === undefined ? {} : { model },
    ...reasoningEffort === undefined ? {} : { reasoningEffort },
    ...startText === undefined ? {} : { startText },
    promptTemplates: [...templates],
    ...modes?.skills === undefined ? {} : { skills: { mode: modes.skills, items: [...skills] } },
    ...modes?.mcp === undefined ? {} : { mcp: { mode: modes.mcp, items: [...mcp] } },
  }
}

function joinStartText(previous: ScenarioKitStartText | undefined, next: ScenarioKitStartText): ScenarioKitStartText {
  if (previous === undefined || next.mode === 'replace') return next
  return { mode: previous.mode, text: [previous.text, next.text].filter(text => text !== '').join(START_TEXT_JOIN) }
}
