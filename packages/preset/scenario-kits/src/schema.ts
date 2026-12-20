/**
 * Runtime schemas for stored kits and the checks a schema cannot express: id grammar, list bounds, repeated items,
 * and `extends` chains that name an absent kit or loop.
 * @module @deepseek-ai/dsh-scenario-kits/schema
 */

import z from '@deepseek-ai/schemastery'
import type { ScenarioKit, ScenarioKitIcon, ScenarioKitList } from './types.ts'

/** The `[a-z0-9][a-z0-9-]*` grammar a kit id must match. */
export const KIT_ID = /^[a-z0-9][a-z0-9-]*$/

/** Every {@link ScenarioKitIcon}, in the order an editor offers them. */
export const SCENARIO_KIT_ICONS: readonly ScenarioKitIcon[] = ['layers', 'code', 'globe', 'database', 'terminal', 'mail', 'plan', 'users']

const listSchema: z<ScenarioKitList> = z.object({
  mode: z.union([z.const('only'), z.const('add')]).required(),
  items: z.array(z.string()).default([]),
}) as z<ScenarioKitList>

/** Runtime schema for one stored kit. */
export const ScenarioKitSchema: z<ScenarioKit> = z.object({
  name: z.string().required(),
  description: z.string(),
  icon: z.union(SCENARIO_KIT_ICONS.map(icon => z.const(icon))),
  extends: z.string(),
  agentPreset: z.string(),
  promptTemplates: z.array(z.string()),
  // An object schema defaults to `{}`; an absent list must stay absent, because a list without a mode is meaningless.
  skills: (listSchema as z<ScenarioKitList | undefined>).default(undefined),
  mcp: (listSchema as z<ScenarioKitList | undefined>).default(undefined),
}) as z<ScenarioKit>

/** Bounds every stored kit is judged against. */
export interface KitLimits {
  /** Most kits one deployment stores. */
  readonly maxKits: number
  /** Most entries one kit list or template list holds. */
  readonly maxItems: number
}

/** Why a kit is unusable. */
export interface KitViolation {
  readonly kit: string
  readonly reason: string
}

/**
 * The first violation in a set of stored kits, or undefined when every kit is usable.
 * @param kits - every stored kit by id.
 * @param limits - the deployment bounds.
 * @returns the violation, naming the kit at fault.
 */
export function kitsViolation(kits: Readonly<Record<string, ScenarioKit>>, limits: KitLimits): KitViolation | undefined {
  const ids = Object.keys(kits)
  if (ids.length > limits.maxKits) return { kit: ids[limits.maxKits] ?? '', reason: `this deployment stores at most ${limits.maxKits} scenario kits` }
  for (const [kit, document] of Object.entries(kits)) {
    const reason = documentViolation(kit, document, limits)
    if (reason !== undefined) return { kit, reason }
    if (document.extends !== undefined && !(document.extends in kits)) return { kit, reason: `extends "${document.extends}", which is not stored` }
    const seen = [kit]
    for (let parent = document.extends; parent !== undefined; parent = kits[parent]?.extends) {
      if (seen.includes(parent)) return { kit, reason: `extends chain loops: ${[...seen, parent].join(' > ')}` }
      seen.push(parent)
    }
  }
  return undefined
}

/**
 * Why one kit's own document is unusable, without looking at other kits.
 * @param kit - the kit id.
 * @param document - its document.
 * @param limits - the deployment bounds.
 * @returns the reason, or undefined.
 */
export function documentViolation(kit: string, document: ScenarioKit, limits: KitLimits): string | undefined {
  if (!KIT_ID.test(kit)) return `id "${kit}" must match ${KIT_ID.source}`
  if (document.name.trim() === '') return 'name is empty'
  if (document.extends === kit) return 'extends itself'
  const lists: [string, readonly string[] | undefined][] = [
    ['promptTemplates', document.promptTemplates],
    ['skills', document.skills?.items],
    ['mcp', document.mcp?.items],
  ]
  for (const [field, items] of lists) {
    if (items === undefined) continue
    if (items.length > limits.maxItems) return `${field} holds more than ${limits.maxItems} entries`
    const empty = items.find(item => item.trim() === '')
    if (empty !== undefined) return `${field} holds an empty name`
    const repeated = items.find((item, index) => items.indexOf(item) !== index)
    if (repeated !== undefined) return `${field} lists "${repeated}" twice`
  }
  if (document.agentPreset?.trim() === '') return 'agentPreset is empty'
  return undefined
}
