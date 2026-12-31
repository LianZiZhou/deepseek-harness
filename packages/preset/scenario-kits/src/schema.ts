/**
 * 套件结构、标识符、列表长度、重复项与引用关系校验。
 * @module @deepseek-ai/dsh-scenario-kits/schema
 */

import z from '@deepseek-ai/schemastery'
import { scanKits } from './expand.ts'
import type { ScenarioKit, ScenarioKitIcon, ScenarioKitList, ScenarioKitModel, ScenarioKitStartText } from './types.ts'

/** The `[a-z0-9][a-z0-9-]*` grammar a kit id must match. */
export const KIT_ID = /^[a-z0-9][a-z0-9-]*$/

/** Every {@link ScenarioKitIcon}, in the order an editor offers them. */
export const SCENARIO_KIT_ICONS: readonly ScenarioKitIcon[] = ['layers', 'code', 'globe', 'database', 'terminal', 'mail', 'plan', 'users']

const listSchema: z<ScenarioKitList> = z.object({
  mode: z.union([z.const('only'), z.const('add')]).required(),
  items: z.array(z.string()).default([]),
}) as z<ScenarioKitList>

const modelSchema = z.object({
  provider: z.string().required(),
  model: z.string().required(),
}) as z<ScenarioKitModel>

const startTextSchema = z.object({
  mode: z.union([z.const('replace' as const), z.const('append' as const)]).default('replace'),
  text: z.string().default(''),
}) as z<ScenarioKitStartText>

/** Runtime schema for one stored kit. */
export const ScenarioKitSchema: z<ScenarioKit> = z.object({
  name: z.string().required(),
  description: z.string(),
  icon: z.union(SCENARIO_KIT_ICONS.map(icon => z.const(icon))),
  extends: z.string(),
  includes: (z.array(z.string()) as z<string[] | undefined>).default(undefined),
  agentPreset: z.string(),
  permission: z.string(),
  model: (modelSchema as z<ScenarioKitModel | undefined>).default(undefined),
  reasoningEffort: z.string(),
  startText: (startTextSchema as z<ScenarioKitStartText | undefined>).default(undefined),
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
  /** 起始文本最多的字符数。 */
  readonly maxStartTextLength: number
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
  }
  const result = scanKits(kits, ids)
  return 'reason' in result ? result : undefined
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
  const names: [string, string | undefined][] = [
    ['agentPreset', document.agentPreset],
    ['permission', document.permission],
    ['model.provider', document.model?.provider],
    ['model.model', document.model?.model],
    ['reasoningEffort', document.reasoningEffort],
  ]
  const blank = names.find(([, name]) => name?.trim() === '')
  if (blank !== undefined) return `${blank[0]} is empty`
  if ((document.startText?.text.length ?? 0) > limits.maxStartTextLength) return `startText holds more than ${limits.maxStartTextLength} characters`
  return undefined
}
