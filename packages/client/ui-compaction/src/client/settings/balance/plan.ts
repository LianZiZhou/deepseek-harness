/** From the staged settings and one model's facts to what the estimate follows. */

import type { CompactionModelFacts } from '@deepseek-ai/dsh-compaction-control/types'
import type { ModelProviderGroup } from '@deepseek-ai/dsh-api-settings-controller/types'
import { effectiveSize, type OwnSize } from '../sizes.ts'
import type { RunPlan } from '@deepseek-ai/dsh-compaction-insights/estimate'
import { inputPrices, sizeAdvice, type SizeAdvice } from '@deepseek-ai/dsh-compaction-insights/model-advice'
import type { ModelFacts } from './model-facts.ts'
import type { BalanceChoice } from './presets.ts'

/** Provider and model of one conversation. */
export interface ModelRoute {
  readonly provider: string
  readonly model: string
}

/** Stands in for a model whose window is not known. */
export const EXAMPLE_MODEL = {
  model: '', contextWindow: 1_000_000, reservedOutputTokens: 32_000, defaultThresholdTokens: 256_000, maxThresholdTokens: 900_000,
} as const satisfies CompactionModelFacts

/** Read the size stored for exactly one provider or model. */
function storedSize(sizes: readonly OwnSize[], provider: string, model?: string): string | undefined {
  return sizes.find(size => size.provider === provider && size.model === model)?.value
}

/**
 * Combine a choice with a model.
 * @param route - the model; absent for the example.
 * @param facts - the model's window and thresholds.
 * @param choice - balance and size for models without one of their own.
 * @param sizes - sizes of single providers and models, which come before the choice's.
 * @returns the plan; `undefined` for a model that does not compact by size.
 */
export function planOf(
  route: ModelRoute | undefined,
  facts: CompactionModelFacts,
  choice: BalanceChoice,
  sizes: readonly OwnSize[],
): RunPlan | undefined {
  const { compactAt, ...balance } = choice
  const at = effectiveSize(facts, {
    model: route === undefined ? undefined : storedSize(sizes, route.provider, route.model),
    provider: route === undefined ? undefined : storedSize(sizes, route.provider),
    global: compactAt,
  })
  if (at.kind !== 'at' || facts.contextWindow === undefined) return undefined
  return {
    ...balance,
    contextWindow: facts.contextWindow,
    thresholdTokens: at.tokens,
    defaultThresholdTokens: facts.defaultThresholdTokens ?? at.tokens,
    prices: inputPrices(facts.model),
  }
}

/** Models of one provider that share a better size. */
export interface AdvisedModels {
  readonly provider: string
  readonly models: readonly [string, ...string[]]
  readonly advice: SizeAdvice
}

/**
 * Collect the sizes that suit the listed models better than the default.
 * @param groups - catalog groups.
 * @param facts - facts read so far; a provider without them is left out.
 * @returns one entry for each provider and size.
 */
export function advisedModels(groups: readonly ModelProviderGroup[], facts: ModelFacts): readonly AdvisedModels[] {
  const found = new Map<string, { provider: string; models: [string, ...string[]]; advice: SizeAdvice }>()
  for (const group of groups) {
    for (const model of group.models) {
      const threshold = facts.get(group.id)?.find(candidate => candidate.model === model.id)?.defaultThresholdTokens
      if (threshold === undefined) continue
      for (const advice of sizeAdvice(model.id, threshold)) {
        const key = JSON.stringify([group.id, advice])
        const entry = found.get(key)
        if (entry === undefined) found.set(key, { provider: group.id, models: [model.id], advice })
        else entry.models.push(model.id)
      }
    }
  }
  return [...found.values()]
}

/**
 * Name the providers whose facts the advice needs.
 * @param groups - catalog groups.
 * @returns ids of the providers that list a model with published advice.
 */
export function providersWithAdvice(groups: readonly ModelProviderGroup[]): readonly string[] {
  return groups
    .filter(group => group.models.some(model => sizeAdvice(model.id, Number.POSITIVE_INFINITY).length > 0))
    .map(group => group.id)
}

/** The model an estimate is for. */
export interface EstimatedModel {
  /** Absent while the catalog names no model. */
  readonly route: ModelRoute | undefined
  readonly facts: CompactionModelFacts & { readonly contextWindow: number }
  /** Whether `facts` are those of {@link EXAMPLE_MODEL}. */
  readonly example: boolean
}

/**
 * Find the facts to estimate with.
 * @param route - the chosen model, or the one of new conversations.
 * @param facts - facts read so far.
 * @returns the model's own facts, or the example while its window is not known.
 */
export function estimatedModel(route: ModelRoute | undefined, facts: ModelFacts): EstimatedModel {
  const own = route === undefined ? undefined : facts.get(route.provider)?.find(candidate => candidate.model === route.model)
  if (own?.contextWindow !== undefined) return { route, facts: { ...own, contextWindow: own.contextWindow }, example: false }
  return { route, facts: route === undefined ? EXAMPLE_MODEL : { ...EXAMPLE_MODEL, model: route.model }, example: true }
}
