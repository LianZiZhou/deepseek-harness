/** 一个大窗口模型可以选的几档大小，以及每一档实际的结果。 */

import type { CompactionModelFacts } from '@deepseek-ai/dsh-compaction-control/types'
import { estimateRun, type InputPrices, type RunEstimate, type RunPlan } from '@deepseek-ai/dsh-compaction-insights/estimate'
import { LARGE_SIZES, sameSize, type OwnSize } from '../sizes.ts'
import { effectiveSizeOf, passesStep, planOf, type ModelRoute } from './plan.ts'
import type { BalanceChoice } from './presets.ts'

/** 一档：不单独设置，或 {@link LARGE_SIZES} 中的一个。 */
export type ModelSizeChoice = 'inherit' | typeof LARGE_SIZES[number]

/** 一档的结果。 */
export interface ModelSizeOption {
  readonly value: ModelSizeChoice
  /** 实际触发压缩的大小。 */
  readonly tokens: number
  /** 超过模型上限、被降到 `tokens` 的原值。 */
  readonly loweredFrom?: number
  /** 这一档会越过的计价阶梯。 */
  readonly step?: NonNullable<InputPrices['tier']>
  readonly plan: RunPlan
}

/** 选中的档位、所有档位，以及比较用的默认大小。 */
export interface ModelSizeOptions {
  /** 模型自己的大小不是任何一档时为空。 */
  readonly selected: ModelSizeChoice | undefined
  readonly options: readonly ModelSizeOption[]
  /** 其他设置不变、大小用出厂默认时的估算；模型没有默认大小时为空。 */
  readonly usual: RunEstimate | undefined
}

/**
 * 算出每一档在这个模型上的结果。
 * @param route - 模型。
 * @param facts - 模型的窗口和上限。
 * @param choice - 页面上暂存的全局大小和保留设置。
 * @param sizes - 页面上暂存的供应商和模型大小。
 * @returns 各档。受上限约束后和前一档相同的不列出，除非它正被选中。
 */
export function modelSizeOptions(
  route: ModelRoute, facts: CompactionModelFacts, choice: BalanceChoice, sizes: readonly OwnSize[],
): ModelSizeOptions {
  const isOwn = (size: OwnSize): boolean => size.provider === route.provider && size.model === route.model
  const own = sizes.find(isOwn)?.value
  const others = sizes.filter(size => !isOwn(size))
  const selected = own === undefined ? 'inherit' : LARGE_SIZES.find(size => sameSize(size, own))
  const options: ModelSizeOption[] = []
  for (const value of ['inherit', ...LARGE_SIZES] as const) {
    const staged = value === 'inherit' ? others : [...others, { ...route, value }]
    const at = effectiveSizeOf(route, facts, choice, staged)
    const plan = planOf(route, facts, choice, staged)
    if (at.kind !== 'at' || plan === undefined) continue
    const { tier } = plan.prices
    const previous = options.at(-1)
    const repeated = previous !== undefined && previous.value !== 'inherit' && previous.tokens === at.tokens
    if (repeated && value !== selected) continue
    options.push({
      value, tokens: at.tokens, plan,
      ...at.loweredFrom === undefined ? {} : { loweredFrom: at.loweredFrom },
      ...tier !== undefined && passesStep(at.tokens, tier) ? { step: tier } : {},
    })
  }
  const usual = planOf(route, facts, { ...choice, compactAt: '' }, [])
  return { selected, options, usual: usual === undefined ? undefined : estimateRun(usual) }
}
