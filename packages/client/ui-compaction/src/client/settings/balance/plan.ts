/** From the staged settings and one model's facts to what the estimate follows. */

import type { CompactionModelFacts } from '@deepseek-ai/dsh-compaction-control/types'
import type { ModelProviderGroup } from '@deepseek-ai/dsh-api-settings-controller/types'
import { effectiveSize, type EffectiveSize, type OwnSize } from '../sizes.ts'
import type { InputPrices, RunPlan } from '@deepseek-ai/dsh-compaction-insights/estimate'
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
 * 按暂存的设置算出一个模型在哪里压缩。
 * @param route - 模型；示例模型没有。
 * @param facts - 模型的窗口和上限。
 * @param choice - 没有单独设置的模型所用的全局大小。
 * @param sizes - 供应商和模型自己的大小，优先于全局大小。
 * @returns 实际大小和决定它的那一层设置。
 */
export function effectiveSizeOf(
  route: ModelRoute | undefined,
  facts: CompactionModelFacts,
  choice: Pick<BalanceChoice, 'compactAt'>,
  sizes: readonly OwnSize[],
): EffectiveSize {
  return effectiveSize(facts, {
    model: route === undefined ? undefined : storedSize(sizes, route.provider, route.model),
    provider: route === undefined ? undefined : storedSize(sizes, route.provider),
    global: choice.compactAt,
  })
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
  const { compactAt: _global, ...balance } = choice
  const at = effectiveSizeOf(route, facts, choice, sizes)
  if (at.kind !== 'at' || facts.contextWindow === undefined) return undefined
  return {
    ...balance,
    contextWindow: facts.contextWindow,
    thresholdTokens: at.tokens,
    defaultThresholdTokens: facts.defaultThresholdTokens ?? at.tokens,
    prices: inputPrices(facts.model, route?.provider),
  }
}

/**
 * 判断压缩前的请求会不会进入更贵的计价阶梯。
 * @param tokens - 触发压缩的大小。
 * @param tier - 计价阶梯。
 * @returns 会进入时为 `true`。阶梯含边界时，刚好等于也算。
 */
export function passesStep(tokens: number, tier: NonNullable<InputPrices['tier']>): boolean {
  return tokens > tier.above || (tier.inclusive === true && tokens === tier.above)
}

/** 同一供应商下，默认大小越过同一条价格拐点或论文数据的模型。 */
export interface AdvisedModels {
  readonly provider: string
  readonly models: readonly [string, ...string[]]
  readonly advice: SizeAdvice
}

/**
 * 收集默认大小会越过价格拐点，或有论文数据的模型。各工具的默认值只在选中模型时显示，不在这里列出。
 * @param groups - catalog groups.
 * @param facts - facts read so far; a provider without them is left out.
 * @returns 每个供应商和依据一项；依据完全相同的型号才合在一起，并逐个列出。
 */
export function advisedModels(groups: readonly ModelProviderGroup[], facts: ModelFacts): readonly AdvisedModels[] {
  const found = new Map<string, { provider: string; models: [string, ...string[]]; advice: SizeAdvice }>()
  for (const group of groups) {
    for (const model of group.models) {
      const threshold = facts.get(group.id)?.find(candidate => candidate.model === model.id)?.defaultThresholdTokens
      if (threshold === undefined) continue
      for (const advice of sizeAdvice(model.id, threshold)) {
        // 默认大小没有越过价格拐点时，这条依据只在选中模型后供比较。
        if (advice.reason === 'price' && !passesStep(threshold, advice.figures)) continue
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
