/**
 * Pure catalog budgeting and change computation for the session skill catalog: which entries keep their description
 * within a token budget, and how a later observation differs from the catalog the model already holds.
 *
 * @module
 */

import { escapeText } from '@deepseek-ai/dsh-skill'

/** Characters per estimated token, the heuristic the token meter also uses. */
const CHARS_PER_TOKEN = 4

/** One catalog entry: a skill name and its normalized, capped description. */
export interface CatalogEntry {
  readonly name: string
  readonly description: string
}

/** Differences between the catalog the model holds and the current observation, each list in catalog order. */
export interface CatalogChanges {
  /** Names the current observation offers and the held catalog does not. */
  readonly added: readonly string[]
  /** Names the held catalog lists and the current observation no longer offers. */
  readonly removed: readonly string[]
  /** Names in both whose description differs. */
  readonly changed: readonly string[]
}

/**
 * Estimated tokens of a text.
 * @param text - the text the model receives.
 * @returns the character count divided by four, rounded up.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN)
}

/**
 * Description token budget of one catalog or change notice.
 * @param contextWindow - the step model's context window, when the model route reports one.
 * @param ratio - share of the context window the catalog may use.
 * @param maxTokens - ceiling of the budget.
 * @returns `min(floor(ratio * contextWindow), maxTokens)`, or `maxTokens` without a known window.
 */
export function catalogBudget(contextWindow: number | undefined, ratio: number, maxTokens: number): number {
  return contextWindow === undefined ? maxTokens : Math.min(Math.floor(ratio * contextWindow), maxTokens)
}

/**
 * Model-facing line of one described entry. Names are `isSkillName`-validated and carry no escapable character.
 * @param entry - the entry to render.
 * @returns the bullet line with the escaped description.
 */
export function describedLine(entry: CatalogEntry): string {
  return `- \`${entry.name}\`: ${escapeText(entry.description)}`
}

/**
 * Whether every entry fits a budget with its description.
 * @param entries - the entries to list.
 * @param budget - estimated-token budget of the list.
 * @returns true when the fully described lines fit.
 */
export function fitsDescribed(entries: readonly CatalogEntry[], budget: number): boolean {
  return entries.reduce((sum, entry) => sum + estimateTokens(`${describedLine(entry)}\n`), 0) <= budget
}

/** Tokens a name costs when listed without its description. */
function nameTokens(name: string): number {
  return estimateTokens(`\`${name}\`, `)
}

/**
 * Names whose description stays out of a list so the list fits a budget. Every name stays listed. When the fully
 * described list fits, nothing is omitted; otherwise descriptions are added in rank order, skipping one that does
 * not fit the remaining budget.
 * @param entries - the entries to list, in catalog order.
 * @param budget - estimated-token budget of the list.
 * @param calls - recorded uses per name; a name without uses ranks after every used one.
 * @returns the omitted names, in catalog order.
 */
export function omittedDescriptions(
  entries: readonly CatalogEntry[],
  budget: number,
  calls: ReadonlyMap<string, number>,
): string[] {
  if (fitsDescribed(entries, budget)) return []
  const described = entries.map(entry => estimateTokens(`${describedLine(entry)}\n`))
  let remaining = budget - estimateTokens(NAME_ONLY_PREFIX) - entries.reduce((sum, entry) => sum + nameTokens(entry.name), 0)
  const ranked = entries.map((entry, index) => ({ entry, index }))
    .sort((left, right) => (calls.get(right.entry.name) ?? 0) - (calls.get(left.entry.name) ?? 0) || left.index - right.index)
  const kept = new Set<string>()
  for (const { entry, index } of ranked) {
    const extra = (described[index] ?? 0) - nameTokens(entry.name)
    if (extra > remaining) continue
    kept.add(entry.name)
    remaining -= extra
  }
  return entries.filter(entry => !kept.has(entry.name)).map(entry => entry.name)
}

/** Lead of the line that lists the skills whose description a catalog omits. */
const NAME_ONLY_PREFIX = '- Listed by name only to fit the catalog budget; call the `skill` tool with one of these names to read its instructions: '

/**
 * Model-facing lines of a catalog: described entries in catalog order, then one line naming every entry whose
 * description is omitted.
 * @param entries - the listed entries, in catalog order.
 * @param omitted - names rendered without a description.
 * @returns the lines inside the `<available_skills>` block.
 */
export function renderCatalogLines(entries: readonly CatalogEntry[], omitted: ReadonlySet<string>): string[] {
  const described = entries.filter(entry => !omitted.has(entry.name)).map(describedLine)
  const named = entries.filter(entry => omitted.has(entry.name)).map(entry => `\`${entry.name}\``)
  return named.length === 0 ? described : [...described, `${NAME_ONLY_PREFIX}${named.join(', ')}`]
}

/**
 * Differences from the held catalog to the current observation.
 * @param held - entries the model holds.
 * @param current - entries the current observation offers.
 * @returns added and changed names in the current order, removed names in the held order.
 */
export function catalogChanges(held: readonly CatalogEntry[], current: readonly CatalogEntry[]): CatalogChanges {
  const before = new Map(held.map(entry => [entry.name, entry.description]))
  const now = new Set(current.map(entry => entry.name))
  return {
    added: current.filter(entry => !before.has(entry.name)).map(entry => entry.name),
    removed: held.filter(entry => !now.has(entry.name)).map(entry => entry.name),
    changed: current.filter(entry => before.has(entry.name) && before.get(entry.name) !== entry.description).map(entry => entry.name),
  }
}

/**
 * Model-facing lines of a change notice. Added and changed entries keep their description unless `omitted` names
 * them; removed names are listed without one.
 * @param changes - the differences to report.
 * @param current - the current entries, which supply added and changed descriptions.
 * @param omitted - added or changed names rendered without a description.
 * @returns the lines inside the `<skill_catalog_changes>` block.
 */
export function renderChangeLines(
  changes: CatalogChanges,
  current: readonly CatalogEntry[],
  omitted: ReadonlySet<string>,
): string[] {
  const byName = new Map(current.map(entry => [entry.name, entry]))
  const listed = (names: readonly string[]): string[] => names.flatMap((name) => {
    const entry = byName.get(name)
    if (entry === undefined) return []
    return [omitted.has(name) ? `- \`${name}\`` : describedLine(entry)]
  })
  return [
    ...changes.added.length === 0 ? [] : ['Added:', ...listed(changes.added)],
    ...changes.changed.length === 0 ? [] : ['Description changed:', ...listed(changes.changed)],
    ...changes.removed.length === 0 ? [] : [`Removed, no longer available: ${changes.removed.map(name => `\`${name}\``).join(', ')}`],
  ]
}

/**
 * Added or changed names whose description a change notice omits to fit a budget, ranked like a catalog.
 * @param changes - the differences to report.
 * @param current - the current entries.
 * @param budget - estimated-token budget of the notice's descriptions.
 * @param calls - recorded uses per name.
 * @returns the omitted names, in catalog order.
 */
export function omittedChangeDescriptions(
  changes: CatalogChanges,
  current: readonly CatalogEntry[],
  budget: number,
  calls: ReadonlyMap<string, number>,
): string[] {
  const mentioned = new Set([...changes.added, ...changes.changed])
  return omittedDescriptions(current.filter(entry => mentioned.has(entry.name)), budget, calls)
}
