/**
 * 厂商工具的压缩点、配置示例、输入价格与检索基准。仅供比较，不修改模型的实际阈值。
 * @module @deepseek-ai/dsh-compaction-insights/model-advice
 */

import { DEFAULT_THRESHOLD_RATIO, MIN_COMPACT_AT_TOKENS } from '@deepseek-ai/dsh-compaction/compact-at'
import type { InputPrices } from './estimate.ts'

/** 参考资料的核对月份。 */
export const ADVICE_CHECKED = '2026-12'

type ReferenceTool = 'api' | 'codex' | 'gemini' | 'kimi' | 'qwen' | 'window' | 'claude'

/** 压缩依据与来源。窗口示例仅供参考，其余大小可用作设置值。 */
export type SizeAdvice = {
  readonly size: string
  readonly source: string
} & (
  | { readonly reason: 'price'; readonly figures: NonNullable<InputPrices['tier']> }
  | { readonly reason: 'accuracy'; readonly figures: { readonly short: number; readonly long: number } }
  | { readonly reason: 'vendor'; readonly figures: { readonly tool: ReferenceTool } }
  | { readonly reason: 'estimate'; readonly figures: { readonly percent: number } }
)

interface Reference {
  readonly tool: ReferenceTool | 'estimate'
  readonly source: string
  readonly tokens: (window: number) => number
}

interface ModelRow {
  readonly models: RegExp
  readonly prices?: InputPrices
  readonly domesticPrices?: InputPrices
  readonly internationalReference?: Reference
  readonly tierSource?: string
  readonly reference?: Reference
  readonly nativeMillion?: boolean
  readonly accuracy?: SizeAdvice
}

/** 工具的触发基数各不相同。用本路由声明的窗口代入，不把总窗和最大输入重复相减。 */
const KIMI_CORE = 'https://github.com/MoonshotAI/kimi-code/blob/5ee2c92e37516b7cb4dbc3315d1e6de9959caee2/packages/agent-core-v2'
const KIMI: Reference = {
  tool: 'kimi',
  source: `${KIMI_CORE}/src/features/compaction/strategy.ts#L17-L149`,
  tokens: window => window <= 50_000 ? Math.ceil(window * 0.85) : Math.min(Math.ceil(window * 0.85), window - 50_000),
}
const GEMINI_CLI: Reference = {
  tool: 'gemini',
  source: 'https://github.com/google-gemini/gemini-cli/blob/v0.74.1/packages/core/src/context/chatCompressionService.ts#L649-L661',
  tokens: window => Math.ceil(window / 2),
}
const CODEX: Reference = {
  tool: 'codex',
  source: 'https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/protocol/src/openai_models.rs#L607-L629',
  tokens: window => Math.floor(window * 9 / 10),
}
const CLAUDE_API: Reference = {
  tool: 'api',
  source: 'https://platform.claude.com/docs/en/build-with-claude/compaction-threshold',
  tokens: () => 150_000,
}
const CLAUDE_AUTO = {
  tool: 'claude' as const,
  source: 'https://code.claude.com/docs/en/model-config#default-auto-compact-thresholds',
  tokens: 367_000,
}
const QWEN_CODE: Reference = {
  tool: 'qwen',
  source: 'https://github.com/QwenLM/qwen-code/blob/v0.31.1/packages/core/src/services/chatCompressionService.ts#L277-L332',
  tokens: window => window <= 33_000 ? Math.ceil(window * 0.85) : Math.min(Math.ceil(window * 0.85), window - 33_000),
}

/** 供应商给 Claude Code 的窗口示例不是压缩触发比例。 */
function example(tokens: number, source: string): Reference {
  return { tool: 'window', tokens: () => tokens, source }
}

const CLAUDE = 'https://platform.claude.com/docs/en/about-claude/pricing'
const OPENAI = 'https://developers.openai.com/api/docs/pricing'
const GEMINI = 'https://aistudio.google.com/docs/pricing'
const GROK = 'https://docs.grok.com/developers/pricing'
const QWEN = 'https://www.alibabacloud.com/help/en/model-studio/model-pricing'
const GROK_TIER = { above: 200_000, factor: 2, inclusive: true }
const FLASH = example(786_432, 'https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code')
const GLM_CN = example(512_000, 'https://docs.bigmodel.cn/cn/coding-plan/latest-model')
const M4 = example(524_288, 'https://platform.minimax.io/docs/m-plan/claude-code')

const GLM: Reference = {
  tool: 'estimate',
  source: 'https://docs.z.ai/devpack/latest-model',
  tokens: window => Math.min(400_000, Math.floor(window * DEFAULT_THRESHOLD_RATIO)),
}
const GLM_INTERNATIONAL = example(1_000_000, GLM.source)
const GLM_PRICES = { prices: { cached: 0.186 }, domesticPrices: { cached: 0.25 } }

/** 以明确的供应商或代理前缀区分两套不同的 Coding Plan。 */
function glmChannel(model: string, provider: string | undefined): 'cn' | 'international' | undefined {
  const name = (model.includes('/') ? model.split('/').at(-2) : provider)?.toLowerCase()
  if (name === 'zhipuai' || name === 'zhipu' || name === 'bigmodel') return 'cn'
  if (name === 'zai' || name === 'z-ai' || name === 'zai-coding-plan' || name === 'z.ai') return 'international'
  return undefined
}

const LONG_GPT = { above: 272_000, factor: 2 }
const LONG_INPUT = { above: 200_000, factor: 2 }

/** 只匹配列明的文本型号与版本，防止相似前缀把计价或触发点套到别的型号。 */
const ROWS: readonly ModelRow[] = [
  { models: /^claude-haiku-5-5$/, prices: { cached: 0.1, tier: { above: 100_000, factor: 5 } }, tierSource: CLAUDE, nativeMillion: true },
  { models: /^claude-fable-5(-[12])?$/, nativeMillion: true, prices: { cached: 0.025 } },
  { models: /^claude-(opus|sonnet)-5-[56]$/, prices: { cached: 0.05 }, nativeMillion: true, reference: CLAUDE_API },
  { models: /^claude-(opus|sonnet)-4-6$/, reference: CLAUDE_API },
  { models: /^claude-(opus-4-[78]|(opus|sonnet)-5)$/, nativeMillion: true, reference: CLAUDE_API },
  {
    models: /^gpt-6-[123](-(sol|astra|luna))?(-fast)?$/,
    prices: { cached: 0.05, tier: LONG_GPT }, tierSource: OPENAI, reference: CODEX,
  },
  {
    models: /^gpt-(6(-(sol|astra|luna))?(-fast)?|5-6(-(sol|terra))?|5-[45](-pro)?)$/,
    prices: { cached: 0.1, tier: LONG_GPT }, tierSource: OPENAI, reference: CODEX,
  },
  { models: /^gpt-5(-[12])?(-(mini|nano|pro))?$|^gpt-5-4-(mini|nano)$|^gpt-5(-[123])?-codex(-(mini|max|spark))?$/, reference: CODEX },
  { models: /^gemini-(3|3-1)-pro(-preview)?$/, prices: { cached: 0.1, tier: LONG_INPUT }, tierSource: GEMINI, reference: GEMINI_CLI },
  { models: /^gemini-(2-5|3(-[15678])?)-flash(-lite)?(-preview)?$/, reference: GEMINI_CLI },
  { models: /^gemini-4-(argon|carbon|hydrogen|helium|neon)(-fast)?$/, prices: { cached: 0.05 }, reference: GEMINI_CLI },
  { models: /^grok-4-[67]$/, prices: { cached: 0.25, tier: GROK_TIER }, tierSource: GROK },
  { models: /^grok-4-5$/, prices: { cached: 0.15, tier: GROK_TIER }, tierSource: GROK },
  { models: /^grok-4-3$/, prices: { cached: 0.16, tier: GROK_TIER }, tierSource: GROK },
  { models: /^qwen3-7-plus$/, prices: { cached: 0.2, tier: { above: 256_000, factor: 3 } }, tierSource: QWEN, reference: QWEN_CODE },
  { models: /^qwen3-6-plus$/, prices: { cached: 0.2, tier: { above: 256_000, factor: 4 } }, tierSource: QWEN, reference: QWEN_CODE },
  { models: /^qwen(3(-[5-8])?|4)-(plus|flash|max|coder-(plus|next|flash))(-preview)?$/, reference: QWEN_CODE },
  { models: /^deepseek-(v4(-1)?-)?flash(-fast)?$/, prices: { cached: 0.02 }, reference: FLASH },
  {
    models: /^deepseek-v4-pro$/,
    prices: { cached: 0.033 },
    accuracy: { size: '128k', reason: 'accuracy', figures: { short: 92, long: 82 }, source: 'https://arxiv.org/pdf/2606.19348' },
  },
  { models: /^(kimi-)?k3-1-pro-highspeed$/, prices: { cached: 0.05 }, reference: KIMI },
  { models: /^(kimi-)?k3(-1-pro(-prime)?|-256k|-fast)?$/, prices: { cached: 0.1 }, reference: KIMI },
  { models: /^kimi-k2(-(instruct|thinking|5|6|7-code(-highspeed)?|8-preview))?$/, reference: KIMI },
  { models: /^glm-(4-[567]|5(-turbo)?)$/, reference: GLM },
  { models: /^glm-5-3-flash$/, reference: example(1_000_000, GLM_CN.source) },
  { models: /^glm-5-4$/, ...GLM_PRICES, reference: GLM_CN, internationalReference: GLM_INTERNATIONAL },
  { models: /^glm-5-1$/, prices: { cached: 0.186 }, reference: GLM },
  { models: /^glm-5-[23](-fast)?$/, ...GLM_PRICES, reference: GLM },
  { models: /^minimax-m3$/, prices: { cached: 0.2, tier: { above: 512_000, factor: 2 } },
    tierSource: 'https://platform.minimax.io/docs/pricing/overview' },
  { models: /^minimax-m4(-highspeed)?$/, prices: { cached: 0.0625 }, reference: M4 },
]

/** Share for a model without a row: the discount most vendors give. */
const USUAL_PRICES: InputPrices = { cached: 0.1 }

/** The shorter of the two lengths that the accuracy figures compare; the default is near the longer one, 256K. */
const ACCURATE_TOKENS = 128_000

/** Room below a price step for the difference between the provider's count and the estimate. */
const STEP_MARGIN = 0.05

/** 仅剥离已知的路由、容量标注和快照后缀。 */
function rowOf(model: string): ModelRow | undefined {
  const name = model.toLowerCase().replace(/^.*\//, '').replace(/\[1m\]$/, '')
    .replace(/[._]/g, '-').replace(/-(?:20[0-9]{6}|20[0-9]{2}-[0-9]{2}-[0-9]{2}|[0-9]{4})$/, '')
  return ROWS.find(row => row.models.test(name))
}

/**
 * 读取模型的输入相对价格。
 * @param model - 路由列出的模型标识。
 * @param provider - 供应商路由，用于区分地区计价。
 * @returns 已知的相对价格，未知时沿用常见缓存折扣。
 */
export function inputPrices(model: string, provider?: string): InputPrices {
  const row = rowOf(model)
  if (row?.domesticPrices !== undefined && glmChannel(model, provider) === 'cn') return row.domesticPrices
  return row?.prices ?? USUAL_PRICES
}

function sizeOf(tokens: number): string {
  return tokens % 1_000 === 0 ? `${tokens / 1_000}k` : String(tokens)
}

/**
 * 计算在本路由安全范围内可采用的参考值，无法照搬厂商设置时明确标注为推算。
 * @param model - 路由列出的模型标识。
 * @param defaultThresholdTokens - 未手动设置时的阈值。
 * @param facts - 实际窗口和可选上限。未查到时仅比较现有价格和检索数据。
 * @returns 供用户逐个选择的值和出处；没有匹配依据时为空。
 */
export function sizeAdvice(
  model: string, defaultThresholdTokens: number,
  facts?: { readonly contextWindow: number; readonly maxThresholdTokens: number; readonly provider?: string | undefined },
): readonly SizeAdvice[] {
  const row = rowOf(model)
  if (row === undefined) return []
  const { prices, tierSource, accuracy } = row
  const largest = facts?.maxThresholdTokens ?? Number.POSITIVE_INFINITY
  if (largest < MIN_COMPACT_AT_TOKENS) return []
  const choices: SizeAdvice[] = []
  const tier = prices?.tier
  if (tier !== undefined && tierSource !== undefined) {
    const tokens = Math.floor(tier.above * (1 - STEP_MARGIN) / 5_000) * 5_000
    if (tokens <= largest && (tokens < defaultThresholdTokens || (facts !== undefined && largest >= tier.above))) {
      choices.push({ size: sizeOf(tokens), reason: 'price', figures: tier, source: tierSource })
    }
  }
  if (accuracy !== undefined && ACCURATE_TOKENS < defaultThresholdTokens && ACCURATE_TOKENS <= largest) choices.push(accuracy)
  if (row.nativeMillion === true && facts !== undefined && facts.contextWindow >= 1_000_000 && largest >= CLAUDE_AUTO.tokens) {
    choices.push({ size: sizeOf(CLAUDE_AUTO.tokens), source: CLAUDE_AUTO.source, reason: 'vendor', figures: { tool: CLAUDE_AUTO.tool } })
  }
  const reference = row.internationalReference !== undefined && glmChannel(model, facts?.provider) === 'international'
    ? row.internationalReference
    : row.reference
  if (reference === undefined || facts === undefined) return choices
  const { source, tool } = reference
  let target = reference.tokens(facts.contextWindow)
  if (tool === 'window') {
    choices.push({ size: sizeOf(target), source, reason: 'vendor', figures: { tool } })
    target = Math.floor(Math.min(target, facts.contextWindow) * DEFAULT_THRESHOLD_RATIO)
  }
  if (target < MIN_COMPACT_AT_TOKENS) return choices
  // 原值不可用时以可选上限的九成作为本地估值，不把安全上限当作推荐值。
  const tokens = target > largest ? Math.floor(largest * 0.9) : target
  if (tokens < MIN_COMPACT_AT_TOKENS) return choices
  const size = sizeOf(tokens)
  if (target > largest || tool === 'estimate' || tool === 'window') {
    const percent = Math.round(1_000 * tokens / facts.contextWindow) / 10
    choices.push({ size, source, reason: 'estimate', figures: { percent } })
  } else {
    choices.push({ size, source, reason: 'vendor', figures: { tool } })
  }
  return choices
}
