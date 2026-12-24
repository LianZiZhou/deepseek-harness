/**
 * Published prices and accuracy figures that make another size than the default the better one for a model.
 *
 * Every row names the vendor page or paper it was read from. A model without a row gets the default size and the usual
 * share for cached input.
 * @module @deepseek-ai/dsh-compaction-insights/model-advice
 */

import type { InputPrices } from './estimate.ts'

/** Month in which the rows were last compared with their sources. */
export const ADVICE_CHECKED = '2026-12'

/** What the page says about one size. */
export interface SizeAdvice {
  /** Size in the form the settings store. */
  readonly size: string
  /** `price`: stays below a price step. `accuracy`: stays in the range in which the model finds more of what it was told. */
  readonly reason: 'price' | 'accuracy'
  /** Figures that the copy names: a size and a factor, or two accuracies in percent. */
  readonly figures: { readonly above: number; readonly factor: number } | { readonly short: number; readonly long: number }
  readonly source: string
}

/** One row: the models whose id starts with `prefix`. */
interface ModelRow {
  readonly prefix: string
  readonly prices: InputPrices
  /** The page that states the prices. */
  readonly source: string
  readonly accuracy?: SizeAdvice
}

const CLAUDE = 'https://platform.claude.com/docs/en/about-claude/pricing'
const OPENAI = 'https://developers.openai.com/api/docs/pricing'
const GEMINI = 'https://aistudio.google.com/docs/pricing'
const GROK = 'https://docs.grok.com/developers/pricing'
const QWEN = 'https://www.alibabacloud.com/help/en/model-studio/model-pricing'
const DEEPSEEK = 'https://api-docs.deepseek.com/quick_start/pricing'
const KIMI = 'https://platform.kimi.ai/docs/guide/context-caching'
const GLM = 'https://docs.z.ai/guides/overview/pricing'
const MINIMAX = 'https://platform.minimax.io/docs/pricing/overview'

/** Rows in order; a longer prefix stands before a shorter one that it contains. */
const ROWS: readonly ModelRow[] = [
  { prefix: 'claude-haiku-5-5', prices: { cached: 0.1, tier: { above: 100_000, factor: 5 } }, source: CLAUDE },
  { prefix: 'claude-fable-5-1', prices: { cached: 0.025 }, source: CLAUDE },
  { prefix: 'claude-fable-5-2', prices: { cached: 0.025 }, source: CLAUDE },
  { prefix: 'claude-opus-5-5', prices: { cached: 0.05 }, source: CLAUDE },
  { prefix: 'claude-opus-5-6', prices: { cached: 0.05 }, source: CLAUDE },
  { prefix: 'claude-sonnet-5-5', prices: { cached: 0.05 }, source: CLAUDE },
  { prefix: 'claude-sonnet-5-6', prices: { cached: 0.05 }, source: CLAUDE },
  { prefix: 'gpt-6-1', prices: { cached: 0.05, tier: { above: 272_000, factor: 2 } }, source: OPENAI },
  { prefix: 'gpt-6-2', prices: { cached: 0.05, tier: { above: 272_000, factor: 2 } }, source: OPENAI },
  { prefix: 'gpt-6-3', prices: { cached: 0.05, tier: { above: 272_000, factor: 2 } }, source: OPENAI },
  { prefix: 'gpt-6', prices: { cached: 0.1, tier: { above: 272_000, factor: 2 } }, source: OPENAI },
  { prefix: 'gpt-5-6', prices: { cached: 0.1, tier: { above: 272_000, factor: 2 } }, source: OPENAI },
  { prefix: 'gpt-5-5', prices: { cached: 0.1, tier: { above: 272_000, factor: 2 } }, source: OPENAI },
  { prefix: 'gemini-3-1-pro', prices: { cached: 0.1, tier: { above: 200_000, factor: 2 } }, source: GEMINI },
  { prefix: 'gemini-4', prices: { cached: 0.05 }, source: GEMINI },
  { prefix: 'grok-4-7', prices: { cached: 0.25, tier: { above: 200_000, factor: 2 } }, source: GROK },
  { prefix: 'grok-4-6', prices: { cached: 0.25, tier: { above: 200_000, factor: 2 } }, source: GROK },
  { prefix: 'grok-4-5', prices: { cached: 0.15, tier: { above: 200_000, factor: 2 } }, source: GROK },
  { prefix: 'grok-4-3', prices: { cached: 0.16, tier: { above: 200_000, factor: 2 } }, source: GROK },
  { prefix: 'qwen3-7-plus', prices: { cached: 0.2, tier: { above: 256_000, factor: 3 } }, source: QWEN },
  { prefix: 'qwen3-6-plus', prices: { cached: 0.2, tier: { above: 256_000, factor: 4 } }, source: QWEN },
  { prefix: 'deepseek-flash', prices: { cached: 0.02 }, source: DEEPSEEK },
  {
    prefix: 'deepseek-v4-pro',
    prices: { cached: 0.033 },
    source: DEEPSEEK,
    accuracy: { size: '128k', reason: 'accuracy', figures: { short: 92, long: 82 }, source: 'https://arxiv.org/pdf/2606.19348' },
  },
  { prefix: 'kimi-k3', prices: { cached: 0.1 }, source: KIMI },
  { prefix: 'glm-5-2', prices: { cached: 0.186 }, source: GLM },
  { prefix: 'glm-5-3', prices: { cached: 0.186 }, source: GLM },
  { prefix: 'glm-5-4', prices: { cached: 0.186 }, source: GLM },
  { prefix: 'minimax-m4', prices: { cached: 0.0625 }, source: MINIMAX },
]

/** Share for a model without a row: the discount most vendors give. */
const USUAL_PRICES: InputPrices = { cached: 0.1 }

/** The shorter of the two lengths that the accuracy figures compare; the default is near the longer one, 256K. */
const ACCURATE_TOKENS = 128_000

/** Room below a price step for the difference between the provider's count and the estimate. */
const STEP_MARGIN = 0.05

/** Reduce a model id to the vendor's own name: without a router's prefix and with one separator. */
function vendorName(model: string): string {
  return model.toLowerCase().replace(/^.*\//, '').replaceAll(/[._]/g, '-')
}

/** Find the row of a model. */
function rowOf(model: string): ModelRow | undefined {
  const name = vendorName(model)
  return ROWS.find(row => name.startsWith(row.prefix))
}

/**
 * Look up what a model's provider charges for input.
 * @param model - model id as the catalog lists it.
 * @returns the published prices; the usual ones for a model without a row.
 */
export function inputPrices(model: string): InputPrices {
  return rowOf(model)?.prices ?? USUAL_PRICES
}

/**
 * Look up the sizes that suit a model better than the default.
 * @param model - model id as the catalog lists it.
 * @param defaultThresholdTokens - where the model compacts without a chosen size.
 * @returns the sizes, none when the default already stays below every published step.
 */
export function sizeAdvice(model: string, defaultThresholdTokens: number): readonly SizeAdvice[] {
  const row = rowOf(model)
  if (row === undefined) return []
  const { prices: { tier }, accuracy, source } = row
  const belowStep = tier === undefined ? Number.POSITIVE_INFINITY : tier.above * (1 - STEP_MARGIN)
  return [
    ...tier !== undefined && belowStep < defaultThresholdTokens
      ? [{ size: `${String(Math.floor(belowStep / 5_000) * 5)}k`, reason: 'price' as const, figures: tier, source }]
      : [],
    ...accuracy !== undefined && ACCURATE_TOKENS < defaultThresholdTokens ? [accuracy] : [],
  ]
}
