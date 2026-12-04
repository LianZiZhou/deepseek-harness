/**
 * Automatic preset selection by model id and agent scope, shared by the Host
 * store and the preset editor.
 *
 * @module @deepseek-ai/dsh-prompt-presets/auto-select
 */
import type { PromptPreset, PromptPresetScope } from './types.ts'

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

/**
 * The number of literal characters in a pattern, which ranks competing matches.
 * @param pattern - the stored pattern.
 * @returns its length without `*` characters.
 */
function literalLength(pattern: string): number {
  return pattern.replaceAll('*', '').length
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
 * Choose the preset a session with this model route and scope selects automatically.
 *
 * Among presets whose scope includes `scope` and whose pattern matches
 * `route` (see {@link modelRouteMatches}), the one whose matching pattern has
 * the most literal characters wins; a tie goes to the preset id that sorts
 * first.
 * @param presets - every stored preset, keyed by id.
 * @param route - the provider and model id the session runs.
 * @param scope - the agent scope of the session.
 * @returns the winning preset id, or undefined when no preset matches.
 */
export function autoSelectedPreset(
  presets: Readonly<Record<string, PromptPreset>>,
  route: AutoSelectModelRoute,
  scope: PromptPresetScope,
): string | undefined {
  let best: { id: string; rank: number } | undefined
  for (const [id, preset] of Object.entries(presets)) {
    const auto = preset.autoSelect
    if (auto === undefined || !auto.scopes.includes(scope)) continue
    for (const pattern of auto.models) {
      if (!modelRouteMatches(pattern, route)) continue
      const rank = literalLength(pattern)
      if (best === undefined || rank > best.rank || (rank === best.rank && id < best.id)) best = { id, rank }
    }
  }
  return best?.id
}
