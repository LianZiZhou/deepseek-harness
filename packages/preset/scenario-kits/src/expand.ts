/**
 * Kit expansion: merging a kit with the kits its `extends` chain names. Pure functions shared by the Host service and
 * the settings editor.
 * @module @deepseek-ai/dsh-scenario-kits/expand
 */

import type { ScenarioKit, ScenarioKitExpansion, ScenarioKitList } from './types.ts'

/**
 * Merge one kit with its ancestors. The nearest kit that names an Agent preset decides it; prompt templates and list
 * items join ancestors first, each once; a list's mode comes from the nearest kit that has that list.
 * @param kits - every stored kit by id; the chain must be acyclic and complete, as `kitsViolation` checks.
 * @param kit - the kit to expand.
 * @returns the expansion, or undefined when the kit or an ancestor is absent or the chain loops.
 */
export function expandKit(kits: Readonly<Record<string, ScenarioKit>>, kit: string): ScenarioKitExpansion | undefined {
  const chain: string[] = []
  const documents: ScenarioKit[] = []
  for (let id: string | undefined = kit; id !== undefined; id = documents.at(-1)?.extends) {
    const document = kits[id]
    if (document === undefined || chain.includes(id)) return undefined
    chain.push(id)
    documents.push(document)
  }
  const rootFirst = [...documents].reverse()
  const agentPreset = documents.find(document => document.agentPreset !== undefined)?.agentPreset
  const skills = mergeLists(rootFirst.map(document => document.skills))
  const mcp = mergeLists(rootFirst.map(document => document.mcp))
  return {
    chain,
    ...agentPreset === undefined ? {} : { agentPreset },
    promptTemplates: unique(rootFirst.flatMap(document => document.promptTemplates ?? [])),
    ...skills === undefined ? {} : { skills },
    ...mcp === undefined ? {} : { mcp },
  }
}

function mergeLists(lists: readonly (ScenarioKitList | undefined)[]): ScenarioKitList | undefined {
  const present = lists.filter(list => list !== undefined)
  const nearest = present.at(-1)
  if (nearest === undefined) return undefined
  return { mode: nearest.mode, items: unique(present.flatMap(list => list.items)) }
}

function unique(items: readonly string[]): string[] {
  return [...new Set(items)]
}
