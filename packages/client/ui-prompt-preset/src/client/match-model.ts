/**
 * Pure model of a template's `match` selectors as the editor shows them: the
 * selector each node of the models.dev tree stands for, whether a node is
 * picked, covered by a broader pick, or free, the chips a selector reads as,
 * and the search that narrows the tree.
 *
 * A pick on a parent node is a selector on that parent's own facts, so it
 * covers every model the catalog later adds below it.
 */

import type {
  ModelCatalogEntry, ModelCatalogFamilyNode, ModelCatalogHierarchy, ModelCatalogVendorNode,
} from '@deepseek-ai/dsh-api-remotes/client'
import { modelPatternMatches, parseVersionRequirement, versionMatches } from '@deepseek-ai/dsh-prompt-presets/auto-select'
import type { PromptPresetScope, PromptTemplateSelector } from '@deepseek-ai/dsh-prompt-presets/types'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import type { Blocker } from './preset-model.ts'

/** The catalog facts one tree node fixes; a field a node does not fix is absent. */
export interface NodeFacts {
  readonly vendor: string
  /** The family and its `-`-separated prefixes, outermost first; absent above the family level. */
  readonly familyPath?: readonly string[]
  /** The version every model below the node carries; absent above the version level. */
  readonly version?: string
  /** The model, on a model node only. */
  readonly entry?: ModelCatalogEntry
}

/** How one tree node relates to the draft's selectors. */
export type NodePick =
  /** A selector equal to the node's own selector is in the list. */
  | 'picked'
  /** A broader selector already matches every model below the node. */
  | 'covered'
  /** No selector reaches the node as a whole. */
  | 'free'

/**
 * The selector a vendor node stands for.
 * @param vendor - the vendor id, such as `anthropic`.
 * @returns the selector naming only that vendor.
 */
export function vendorSelector(vendor: string): PromptTemplateSelector {
  return { vendor }
}

/**
 * The selector a family node stands for.
 * @param family - the full family name, such as `claude-haiku`.
 * @returns the selector naming that family, which also covers the families extending it.
 */
export function familySelector(family: string): PromptTemplateSelector {
  return { family }
}

/**
 * The selector a version node stands for.
 * @param family - the family the version belongs to.
 * @param version - the version number, such as `5.5`.
 * @returns the selector naming that family and version.
 */
export function versionSelector(family: string, version: string): PromptTemplateSelector {
  return { family, version }
}

/**
 * The selector a model node stands for: its exact model id.
 * @param entry - the catalog entry.
 * @returns the selector matching routes whose model id equals the entry's id.
 */
export function modelSelector(entry: ModelCatalogEntry): PromptTemplateSelector {
  return { model: entry.id }
}

/** Case-folded field, so two spellings Host matching treats alike compare equal. */
function folded(value: string | undefined): string | undefined {
  return value?.toLowerCase()
}

/**
 * Whether two selectors name the same models, ignoring their agent scopes.
 * @param a - one selector.
 * @param b - the other.
 * @returns whether every model field is equal after case folding.
 */
export function sameSelector(a: PromptTemplateSelector, b: PromptTemplateSelector): boolean {
  return folded(a.vendor) === folded(b.vendor)
    && folded(a.family) === folded(b.family)
    && a.version?.trim() === b.version?.trim()
    && folded(a.model) === folded(b.model)
}

/**
 * Whether a selector matches every model below a node, judged only by the
 * facts the node fixes: a selector field the node leaves open does not cover it.
 * @param selector - the selector to test.
 * @param node - the facts the node fixes.
 * @returns whether the selector reaches the node as a whole.
 */
export function selectorCovers(selector: PromptTemplateSelector, node: NodeFacts): boolean {
  if (selector.vendor !== undefined && folded(selector.vendor) !== folded(node.vendor)) return false
  if (selector.family !== undefined) {
    const family = folded(selector.family)
    if (node.familyPath?.some(entry => folded(entry) === family) !== true) return false
  }
  if (selector.version !== undefined && (node.version === undefined || !versionMatches(selector.version, node.version))) {
    return false
  }
  if (selector.model !== undefined) {
    const entry = node.entry
    if (entry === undefined) return false
    const pattern = selector.model
    if (!modelPatternMatches(pattern, entry.id) && !(entry.canonicalId !== undefined && modelPatternMatches(pattern, entry.canonicalId))) {
      return false
    }
  }
  return true
}

/**
 * How a node relates to the draft's selectors.
 * @param own - the node's own selector.
 * @param facts - the facts the node fixes.
 * @param selectors - the draft's selectors.
 * @returns `picked`, `covered`, or `free`.
 */
export function nodePick(
  own: PromptTemplateSelector,
  facts: NodeFacts,
  selectors: readonly PromptTemplateSelector[],
): NodePick {
  if (selectors.some(selector => sameSelector(selector, own))) return 'picked'
  return selectors.some(selector => selectorCovers(selector, facts)) ? 'covered' : 'free'
}

/**
 * Add a node's selector, or remove every selector equal to it.
 * @param selectors - the draft's selectors.
 * @param own - the node's own selector.
 * @param scopes - the scopes a newly added selector carries; empty or both means every agent.
 * @returns the new list; other selectors keep their order.
 */
export function toggleSelector(
  selectors: readonly PromptTemplateSelector[],
  own: PromptTemplateSelector,
  scopes: readonly PromptPresetScope[],
): PromptTemplateSelector[] {
  if (selectors.some(selector => sameSelector(selector, own))) return selectors.filter(selector => !sameSelector(selector, own))
  return [...selectors, withScopes(own, scopes)]
}

/**
 * A selector with the given agent scopes; every scope, or none, stores no scopes.
 * @param selector - the selector.
 * @param scopes - the agent scopes it applies to.
 * @returns the selector with `scopes` set or omitted.
 */
export function withScopes(selector: PromptTemplateSelector, scopes: readonly PromptPresetScope[]): PromptTemplateSelector {
  const { scopes: _previous, ...rest } = selector
  return scopes.length === 0 || (scopes.includes('main') && scopes.includes('subagent')) ? rest : { ...rest, scopes: [...scopes] }
}

/**
 * The scopes the draft's selectors share, for the editor's one set of scope checkboxes.
 * @param selectors - the stored selectors.
 * @returns every scope any selector applies to; both when there is no selector.
 */
export function sharedScopes(selectors: readonly PromptTemplateSelector[]): PromptPresetScope[] {
  if (selectors.length === 0) return ['main', 'subagent']
  const scopes = new Set<PromptPresetScope>()
  for (const selector of selectors) {
    const own = selector.scopes === undefined || selector.scopes.length === 0 ? ['main', 'subagent'] as const : selector.scopes
    for (const scope of own) scopes.add(scope)
  }
  return (['main', 'subagent'] as const).filter(scope => scopes.has(scope))
}

/**
 * A family id as a product name: `claude-haiku` reads `Claude Haiku`, a
 * segment of at most three letters reads in capitals (`gpt` reads `GPT`), and
 * a segment with digits keeps its spelling.
 * @param family - the models.dev family id.
 * @returns the display name.
 */
export function familyName(family: string): string {
  return family.split('-').filter(part => part !== '').map((part) => {
    if (/\d/u.test(part)) return part
    if (part.length <= 3) return part.toUpperCase()
    return `${part.charAt(0).toUpperCase()}${part.slice(1)}`
  }).join(' ')
}

/** One part of a selector's chip. */
export type ChipPart =
  | { readonly kind: 'vendor'; readonly value: string }
  | { readonly kind: 'family'; readonly value: string }
  | { readonly kind: 'version'; readonly value: string; readonly range: boolean }
  | { readonly kind: 'model'; readonly value: string }

/**
 * The parts a selector's chip reads as, broadest first. A family names its
 * maker, so a selector with both shows the family alone.
 * @param selector - the selector.
 * @returns the parts; empty for a selector that names no model field.
 */
export function chipParts(selector: PromptTemplateSelector): ChipPart[] {
  const parts: ChipPart[] = []
  if (selector.vendor !== undefined && selector.family === undefined) parts.push({ kind: 'vendor', value: selector.vendor })
  if (selector.family !== undefined) parts.push({ kind: 'family', value: familyName(selector.family) })
  if (selector.version !== undefined) {
    const version = selector.version.trim()
    parts.push({ kind: 'version', value: version, range: !/^\d+(?:\.\d+)*$/u.test(version) })
  }
  if (selector.model !== undefined) parts.push({ kind: 'model', value: selector.model })
  return parts
}

/** The fields of the custom-selector form, as typed. */
export interface SelectorFields {
  readonly vendor: string
  readonly family: string
  readonly version: string
  readonly model: string
}

/**
 * The selector a filled custom form stands for.
 * @param fields - the typed fields.
 * @returns the selector with each non-blank field trimmed.
 */
export function selectorFromFields(fields: SelectorFields): PromptTemplateSelector {
  const trimmed = (value: string) => value.trim() === '' ? undefined : value.trim()
  const vendor = trimmed(fields.vendor)
  const family = trimmed(fields.family)
  const version = trimmed(fields.version)
  const model = trimmed(fields.model)
  return {
    ...vendor === undefined ? {} : { vendor },
    ...family === undefined ? {} : { family },
    ...version === undefined ? {} : { version },
    ...model === undefined ? {} : { model },
  }
}

/**
 * Judge a custom selector before it joins the list.
 * @param selector - the selector the form stands for.
 * @returns the complaint, or undefined when it can be added.
 */
export function selectorBlocker(selector: PromptTemplateSelector): Blocker | undefined {
  if (chipParts(selector).length === 0) return { key: 'match.error.empty' }
  if (selector.version !== undefined && parseVersionRequirement(selector.version) === undefined) {
    return { key: 'match.error.version' }
  }
  return undefined
}

/**
 * Judge a draft's selector list, as the Host would before storing it.
 * @param selectors - the draft's selectors.
 * @returns the first complaint, or undefined when every selector is usable.
 */
export function matchBlocker(selectors: readonly PromptTemplateSelector[]): Blocker | undefined {
  for (const selector of selectors) {
    if (selector.version !== undefined && parseVersionRequirement(selector.version) === undefined) {
      return { key: 'match.error.version' }
    }
  }
  return undefined
}

/** One model of the tree with the path that reaches it, so search can rebuild the tree around the hits. */
interface IndexedModel {
  readonly vendor: string
  readonly entry: ModelCatalogEntry
}

/** Every model of a family node and the families extending it. */
function familyModels(family: ModelCatalogFamilyNode): ModelCatalogEntry[] {
  return [
    ...family.versions.flatMap(version => version.models),
    ...family.families.flatMap(familyModels),
  ]
}

/**
 * Every model below a vendor node.
 * @param vendor - the vendor node.
 * @returns the models of its families and its unfamilied models.
 */
export function vendorModels(vendor: ModelCatalogVendorNode): ModelCatalogEntry[] {
  return [...vendor.families.flatMap(familyModels), ...vendor.models]
}

/**
 * Number of models below a family node.
 * @param family - the family node.
 * @returns how many catalog models it and its extending families hold.
 */
export function familyModelCount(family: ModelCatalogFamilyNode): number {
  return familyModels(family).length
}

/**
 * A search index over every catalog model, keyed by its name, id, family, version, and vendor.
 * @param hierarchy - the catalog hierarchy.
 * @returns the index; its `search` returns the models matching every query term.
 */
export function catalogSearchIndex(hierarchy: ModelCatalogHierarchy): TextSearchIndex<IndexedModel> {
  const models = hierarchy.vendors.flatMap(vendor => vendorModels(vendor).map(entry => ({ vendor: vendor.vendor, entry })))
  return new TextSearchIndex(models, ({ vendor, entry }) => ({
    fuzzy: [entry.name, entry.id, entry.family, entry.family === undefined ? undefined : familyName(entry.family), vendor],
    substring: [entry.version, entry.canonicalId],
  }))
}

/** Keep only the models a predicate admits below a family, dropping what becomes empty. */
function pruneFamily(family: ModelCatalogFamilyNode, keep: (entry: ModelCatalogEntry) => boolean): ModelCatalogFamilyNode | undefined {
  const versions = family.versions
    .map(version => ({ ...version, models: version.models.filter(keep) }))
    .filter(version => version.models.length > 0)
  const families = family.families
    .map(child => pruneFamily(child, keep))
    .filter((child): child is ModelCatalogFamilyNode => child !== undefined)
  return versions.length === 0 && families.length === 0 ? undefined : { ...family, versions, families }
}

/**
 * The tree narrowed to the models a query finds, keeping every node on a path to a hit.
 * @param hierarchy - the catalog hierarchy.
 * @param index - its search index from {@link catalogSearchIndex}.
 * @param query - the search text; blank keeps the whole tree.
 * @returns the narrowed vendors.
 */
export function filterHierarchy(
  hierarchy: ModelCatalogHierarchy,
  index: TextSearchIndex<IndexedModel>,
  query: string,
): readonly ModelCatalogVendorNode[] {
  if (query.trim() === '') return hierarchy.vendors
  const hits = new Set(index.search(query).map(model => model.entry))
  const keep = (entry: ModelCatalogEntry) => hits.has(entry)
  return hierarchy.vendors.flatMap((vendor) => {
    const families = vendor.families
      .map(family => pruneFamily(family, keep))
      .filter((family): family is ModelCatalogFamilyNode => family !== undefined)
    const models = vendor.models.filter(keep)
    return families.length === 0 && models.length === 0 ? [] : [{ ...vendor, families, models }]
  })
}

/**
 * The `-`-separated prefixes of a family, outermost first, as the catalog reports a model's `familyPath`.
 * @param family - the full family name.
 * @returns the prefixes ending with the family itself.
 */
export function familyPathOf(family: string): string[] {
  const parts = family.split('-')
  return parts.map((_, index) => parts.slice(0, index + 1).join('-'))
}
