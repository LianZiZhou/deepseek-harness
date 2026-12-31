/**
 * Template matching by model and agent scope, and the resolution of the
 * ordered template stack a session runs, shared by the Host store and the
 * template editor.
 *
 * Everything here is pure: the catalog facts of a model are passed in, so the
 * editor can evaluate a selector against a catalog entry it already shows.
 *
 * @module @deepseek-ai/dsh-prompt-presets/auto-select
 */
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type {
  DroppedPromptTemplate,
  PromptPreset,
  PromptPresetScope,
  PromptTemplateDefaults,
  PromptTemplateReason,
  PromptTemplateSelector,
  PromptTemplateStackExplanation,
  PromptTemplateToggles,
} from './types.ts'

/** Every agent scope, in the order the editor lists them. */
export const PROMPT_PRESET_SCOPES: readonly PromptPresetScope[] = ['main', 'subagent']

/**
 * Whether one model-id pattern matches a model id.
 *
 * The comparison is case-insensitive and covers the whole id. `*` matches any
 * run of characters, including none; every other character is literal. The
 * matcher backtracks only to the most recent `*`, so its cost is bounded by the
 * product of the two lengths.
 * @param pattern - the stored pattern.
 * @param model - the provider-owned model id.
 * @returns whether the pattern matches the whole id.
 */
export function modelPatternMatches(pattern: string, model: string): boolean {
  const p = pattern.toLowerCase()
  const m = model.toLowerCase()
  let pi = 0
  let mi = 0
  let star = -1
  let resume = 0
  while (mi < m.length) {
    if (pi < p.length && p[pi] === '*') {
      star = pi
      pi += 1
      resume = mi
    } else if (pi < p.length && p[pi] === m[mi]) {
      pi += 1
      mi += 1
    } else if (star !== -1) {
      pi = star + 1
      resume += 1
      mi = resume
    } else {
      return false
    }
  }
  while (pi < p.length && p[pi] === '*') pi += 1
  return pi === p.length
}

/** The provider route and provider-owned model id a session runs. */
export interface AutoSelectModelRoute {
  /** Registered provider route, such as `deepseek-account`. */
  readonly provider: string
  /** Provider-owned model id, such as `deepseek-v4-pro`. */
  readonly model: string
}

/**
 * Whether one pattern selects a model route.
 *
 * A pattern matches when it matches either the bare model id or the
 * provider-qualified id `<provider>/<model>`, so `deepseek-*` names models of
 * any provider, `magpie/*` names every model of one provider, and
 * `magpie/kimi/k3.1-pro` names one exact route.
 * @param pattern - the stored pattern.
 * @param route - the provider and model the session runs.
 * @returns whether either id form matches.
 */
export function modelRouteMatches(pattern: string, route: AutoSelectModelRoute): boolean {
  return modelPatternMatches(pattern, route.model)
    || modelPatternMatches(pattern, `${route.provider}/${route.model}`)
}

/**
 * The models.dev facts a catalog selector is judged against. A
 * `ModelCatalogEntry` of `@deepseek-ai/dsh-model-catalog-models-dev` carries them.
 */
export interface TemplateModelFacts {
  /** Model maker, such as `anthropic`; absent for a provider-only model. */
  readonly vendor?: string
  /** The family and each of its `-`-separated prefixes, outermost first. */
  readonly familyPath: readonly string[]
  /** Version number such as `5` or `5.5`, when the model carries one. */
  readonly version?: string
}

/** One comparison of a version requirement. */
interface VersionComparison {
  readonly operator: '=' | '>' | '>=' | '<' | '<='
  readonly version: readonly number[]
}

const VERSION_TERM = /^(>=|<=|>|<|=)?(\d{1,6}(?:\.\d{1,6}){0,3})$/u

/**
 * Parse a selector's version requirement.
 * @param requirement - such as `5`, `5.5`, or `>=5 <6`.
 * @returns the comparisons that must all hold, or undefined when the text is not a requirement.
 */
export function parseVersionRequirement(requirement: string): readonly VersionComparison[] | undefined {
  const terms = requirement.trim().split(/\s+/u).filter(term => term !== '')
  if (terms.length === 0) return undefined
  const comparisons: VersionComparison[] = []
  for (const term of terms) {
    const [, operator = '=', number] = VERSION_TERM.exec(term) ?? []
    if (number === undefined) return undefined
    comparisons.push({ operator: operator as VersionComparison['operator'], version: number.split('.').map(Number) })
  }
  return comparisons
}

/** Compare two dotted versions, reading a missing part as `0`. */
function compareVersions(a: readonly number[], b: readonly number[]): number {
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0)
    if (difference !== 0) return difference
  }
  return 0
}

/**
 * Whether a model version meets a selector's version requirement.
 *
 * A bare or `=` number matches that version and every version it prefixes, so
 * `5` matches `5` and `5.5` but not `50`; the other operators compare part by
 * part, a missing part reading as `0`.
 * @param requirement - the selector's requirement.
 * @param version - the model's version, such as `5.5`.
 * @returns whether every comparison holds; false for an unparseable requirement or version.
 */
export function versionMatches(requirement: string, version: string): boolean {
  const comparisons = parseVersionRequirement(requirement)
  if (comparisons === undefined || !/^\d+(?:\.\d+)*$/u.test(version)) return false
  const actual = version.split('.').map(Number)
  return comparisons.every(({ operator, version: wanted }) => {
    switch (operator) {
      case '=': return wanted.every((part, index) => actual[index] === part)
      case '>': return compareVersions(actual, wanted) > 0
      case '>=': return compareVersions(actual, wanted) >= 0
      case '<': return compareVersions(actual, wanted) < 0
      case '<=': return compareVersions(actual, wanted) <= 0
      /* v8 ignore next 2 -- the operator union is closed and set by the parser above. */
      default: return assertNever(operator, 'versionMatches')
    }
  })
}

/**
 * Whether a selector needs catalog facts, because it names a vendor, family, or version.
 * @param selector - the selector to inspect.
 * @returns whether it can match only a model the catalog knows.
 */
export function selectorNeedsCatalog(selector: PromptTemplateSelector): boolean {
  return selector.vendor !== undefined || selector.family !== undefined || selector.version !== undefined
}

/**
 * Whether one selector matches a session's model and scope.
 * @param selector - the selector.
 * @param route - the provider and model the session runs.
 * @param scope - the session's agent scope.
 * @param facts - the catalog facts of that model, or undefined when no catalog knows it.
 * @returns whether every field the selector carries holds.
 */
export function selectorMatches(
  selector: PromptTemplateSelector,
  route: AutoSelectModelRoute,
  scope: PromptPresetScope,
  facts: TemplateModelFacts | undefined,
): boolean {
  if (selector.scopes !== undefined && selector.scopes.length > 0 && !selector.scopes.includes(scope)) return false
  if (selector.model !== undefined && !modelRouteMatches(selector.model, route)) return false
  if (!selectorNeedsCatalog(selector)) return true
  if (facts === undefined) return false
  if (selector.vendor !== undefined && facts.vendor?.toLowerCase() !== selector.vendor.toLowerCase()) return false
  if (selector.family !== undefined) {
    const family = selector.family.toLowerCase()
    if (!facts.familyPath.some(entry => entry.toLowerCase() === family)) return false
  }
  if (selector.version !== undefined && (facts.version === undefined || !versionMatches(selector.version, facts.version))) {
    return false
  }
  return true
}

/**
 * Every automatic selector of a template: its `match` list followed by one
 * model selector per `autoSelect` pattern, scoped as `autoSelect` is.
 * @param preset - the stored template.
 * @returns the selectors, any one of which applies the template.
 */
export function templateSelectors(preset: PromptPreset): readonly PromptTemplateSelector[] {
  const auto = preset.autoSelect
  const fromAuto = auto === undefined ? [] : auto.models.map(model => ({ model, scopes: auto.scopes }))
  return [...preset.match ?? [], ...fromAuto]
}

/**
 * Whether a template applies by itself to a session's model and scope.
 * @param preset - the stored template.
 * @param route - the provider and model the session runs.
 * @param scope - the session's agent scope.
 * @param facts - the catalog facts of that model, when a catalog knows it.
 * @returns whether the template is enabled and one of its selectors matches.
 */
export function templateMatches(
  preset: PromptPreset,
  route: AutoSelectModelRoute,
  scope: PromptPresetScope,
  facts: TemplateModelFacts | undefined,
): boolean {
  if (preset.enabled === false) return false
  return templateSelectors(preset).some(selector => selectorMatches(selector, route, scope, facts))
}

/**
 * Order template ids by the global template order: ascending `order`, absent
 * reading as `0`, then by id.
 * @param presets - every stored template, keyed by id.
 * @param ids - the ids to order; each must be stored.
 * @returns a new array in application order.
 */
export function orderTemplates(presets: Readonly<Record<string, PromptPreset>>, ids: Iterable<string>): string[] {
  return [...ids].sort((a, b) => (presets[a]?.order ?? 0) - (presets[b]?.order ?? 0) || (a < b ? -1 : a > b ? 1 : 0))
}

/** What {@link resolveTemplateStack} resolves a session's stack from. */
export interface TemplateStackRequest {
  /** Every stored template, keyed by id. */
  readonly presets: Readonly<Record<string, PromptPreset>>
  /** The deployment default, applied when nothing else is; `''` for none. */
  readonly defaultTemplate: string
  /** 新会话默认值添加的模板；没有时只按模型和部署默认模板选择。 */
  readonly defaults?: PromptTemplateDefaults | undefined
  /** The session's hand-made toggles. */
  readonly manual: PromptTemplateToggles
  /** The session's agent scope. */
  readonly scope: PromptPresetScope
  /** The session's model route, when it has one; without one nothing matches automatically. */
  readonly route: AutoSelectModelRoute | undefined
  /** The catalog facts of that route, when a catalog knows it. */
  readonly facts: TemplateModelFacts | undefined
}

/**
 * Resolve the ordered templates one session runs, with the rules of {@link explainTemplateStack}.
 * @param request - the roster, toggles, and model facts.
 * @returns the template ids in application order.
 */
export function resolveTemplateStack(request: TemplateStackRequest): string[] {
  return explainTemplateStack(request).active.map(({ promptPreset }) => promptPreset)
}

/**
 * Resolve the ordered templates one session runs, and say why each one runs or does not.
 *
 * The base set is the enabled templates that match automatically or, when no
 * template matches and none is toggled on, the enabled deployment default.
 * Session defaults that replace drop the base set. Their own templates and
 * those toggled on join it, and those toggled off leave it; with `only`, just
 * the enabled ones toggled on remain. Candidates apply in the global order,
 * except that the first exclusive candidate in that order, when there is one,
 * applies alone. Unknown and disabled ids never run.
 * @param request - the roster, toggles, and model facts.
 * @returns the running and dropped templates with their reasons.
 */
export function explainTemplateStack(request: TemplateStackRequest): PromptTemplateStackExplanation {
  const { presets, manual, defaults } = request
  const usable = (id: string): boolean => presets[id] !== undefined && presets[id].enabled !== false
  const candidates = new Map<string, PromptTemplateReason[]>(manual.on.filter(usable).map(id => [id, ['toggled']]))
  const dropped: DroppedPromptTemplate[] = []
  const unusable: string[] = []
  if (!manual.only) {
    const join = (id: string, reason: PromptTemplateReason): void => {
      const reasons = candidates.get(id)
      if (reasons === undefined) candidates.set(id, [reason])
      else reasons.push(reason)
    }
    for (const id of new Set(defaults?.templates)) {
      if (usable(id)) join(id, 'added')
      else unusable.push(id)
    }
    for (const [id, reason] of baseTemplates(request, usable)) {
      if (defaults?.mode !== 'replace') join(id, reason)
      else if (!candidates.has(id)) dropped.push({ promptPreset: id, reasons: [reason], cause: 'replaced' })
    }
    for (const id of manual.off) {
      const reasons = candidates.get(id)
      if (reasons !== undefined) dropped.push({ promptPreset: id, reasons, cause: 'off' })
      candidates.delete(id)
    }
  }
  const entries = orderTemplates(presets, candidates.keys())
    .map(id => ({ promptPreset: id, reasons: candidates.get(id) as PromptTemplateReason[] }))
  const exclusive = entries.find(({ promptPreset }) => presets[promptPreset]?.exclusive === true)
  if (exclusive === undefined) return { active: entries, dropped, unusable }
  const others = entries.filter(entry => entry !== exclusive)
  return { active: [exclusive], dropped: [...dropped, ...others.map(entry => ({ ...entry, cause: 'exclusive' as const }))], unusable }
}

/** 不考虑新会话默认值时的模板：按模型匹配的；一个也没有、用户也没有打开任何模板时，是部署默认模板。 */
function baseTemplates(
  { presets, manual, route, scope, facts, defaultTemplate }: TemplateStackRequest, usable: (id: string) => boolean,
): readonly (readonly [string, PromptTemplateReason])[] {
  const matched = route === undefined
    ? []
    : Object.entries(presets).flatMap(([id, preset]) => templateMatches(preset, route, scope, facts) ? [id] : [])
  const base = matched.map(id => [id, 'match'] as const)
  const chosen = [...matched, ...manual.on.filter(usable)].some(id => !manual.off.includes(id))
  return chosen || defaultTemplate === '' || !usable(defaultTemplate) ? base : [...base, [defaultTemplate, 'default']]
}
