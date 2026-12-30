/**
 * Load-time validation and routed-model policy resolution for compaction-basic.
 *
 * @module @deepseek-ai/dsh-compaction-basic/config
 */

import {
  compactAtTokens,
  DEFAULT_MAX_SUMMARY_TOKENS,
  DEFAULT_MIN_SUMMARY_TOKENS,
  DEFAULT_THRESHOLD_CAP_TOKENS,
  DEFAULT_THRESHOLD_RATIO,
  defaultRoomTokens,
  KEEP_SHARES,
  maxCompactTokens,
} from '@deepseek-ai/dsh-compaction'
import type { CompactAt, CompactionBalance } from '@deepseek-ai/dsh-compaction'
import type { LlmCallConfig } from '@deepseek-ai/dsh-llm'
import { deepFreeze } from '@deepseek-ai/dsh-util-values'
import type {
  BasicCompactionConfig,
  CompactionPolicyConfig,
  ModelCompactPolicyConfig,
  ResolvedCompactSpec,
  ResolvedConfig,
  ResolvedRetention,
  ResolvedTargetPolicy,
  ToolResultLimits,
} from './types.ts'

/** Default verbatim-tail fraction for every routed model. */
const DEFAULT_RETAIN_RATIO = 0.16

/** Default window fraction capping a checkpoint's recent dialogue for every routed model. */
const DEFAULT_QUOTE_RATIO = 0.16

/** Default absolute cap on that dialogue for every routed model. */
const DEFAULT_QUOTE_TOKENS = 32_768

/** Default absolute cap on the earlier user messages a checkpoint repeats. */
const DEFAULT_USER_MESSAGE_TOKENS = 16_384

/** Stands for no cap; larger than any context window. */
const NO_THRESHOLD_CAP = Number.MAX_SAFE_INTEGER

/** What a checkpoint repeats while the user made no choice. */
const STANDARD_AMOUNTS: KeptAmounts = { keepRecent: 'standard', keepUserMessages: 'standard' }

/** The amounts of a user's balance that scale a policy. */
export type KeptAmounts = Pick<CompactionBalance, 'keepRecent' | 'keepUserMessages'>

/** Shipped tools whose result is the user's own answer. */
const DEFAULT_USER_REPLY_TOOLS = ['ask_user_question', 'exit_plan_mode']

const DEFAULT_SUMMARY_TOOL_RESULT_LIMITS = { thresholdChars: 2048, headChars: 1536, tailChars: 448 }

/**
 * Code-point length of `PRUNE_MARKER` in `dsh-compaction-tool-result-pruner`,
 * `'\n\n[... tool result middle pruned ...]\n\n'`: 35 characters of text between two pairs of line breaks.
 * A cut tool result is its kept head, this marker, and its kept tail, so the marker counts toward
 * `thresholdChars`. The pruner is an optional peer that this package cannot import at runtime, so the
 * length is repeated here and must stay equal to the pruner's; a package test compares the two checks.
 */
const PRUNE_MARKER_CHARS = 39

/** Fields shared by top-level defaults and exact-target overrides. */
const POLICY_CONFIG_KEYS = [
  'thresholdRatio',
  'thresholdCapTokens',
  'headroomTokens',
  'retainTail',
  'retainRatio',
  'retainTokens',
  'quoteRatio',
  'quoteTokens',
  'userMessageTokens',
  'quoteBeforeSummary',
  'includeFailedToolCalls',
  'summarizationProvider',
  'summarizationModel',
  'maxTokens',
  'minSummaryTokens',
  'maxSummaryOmissions',
  'summaryToolResultLimits',
  'maxPressureFailures',
  'maxOverflowRetries',
] as const

/** Complete public top-level configuration key set. */
const BASIC_COMPACT_CONFIG_KEYS: ReadonlySet<string> = new Set([
  ...POLICY_CONFIG_KEYS,
  'modelPolicies',
  'userReplyTools',
  'saveRecord',
  'auto',
  'maxConsecutiveFailures',
  'rapidRefillTurnWindow',
  'maxRapidRefills',
  'enablePrecompute',
  'precomputeThresholdRatio',
  'idlePrecomputeDelayMs',
  'cacheExpiryPrecomputeMs',
])

/** Complete exact-target override key set. */
const MODEL_POLICY_KEYS: ReadonlySet<string> = new Set([
  'provider',
  'model',
  ...POLICY_CONFIG_KEYS,
])

/** Target-specific pressure configuration failure eligible for warning suppression. */
export class TargetPressureConfigError extends Error {
  /**
   * @param targetKey - exact provider/model route used as the warning key.
   * @param message - actionable configuration failure detail.
   */
  constructor(readonly targetKey: string, message: string) {
    super(message)
  }
}

/**
 * Resolve and validate service defaults plus exact-target partial overrides.
 * @param config - untrusted plugin configuration after Loader normalization.
 * @returns detached immutable defaults and validated exact-target overrides.
 */
export function resolveConfig(config: BasicCompactionConfig = {}): ResolvedConfig {
  validateKeys(config, BASIC_COMPACT_CONFIG_KEYS, 'BasicCompactionConfig')
  validatePolicy(config, 'BasicCompactionConfig')
  if (config.auto !== undefined && typeof config.auto !== 'boolean') {
    throw new Error('BasicCompactionConfig: auto must be a boolean')
  }
  if (config.enablePrecompute !== undefined && typeof config.enablePrecompute !== 'boolean') {
    throw new Error('BasicCompactionConfig: enablePrecompute must be a boolean')
  }
  const userReplyTools = config.userReplyTools ?? DEFAULT_USER_REPLY_TOOLS
  if (!Array.isArray(userReplyTools) || userReplyTools.some(name => typeof name !== 'string' || name === '')) {
    throw /* plain-error: Plugin load-time config validation matching sibling checks. */ new Error(
      'BasicCompactionConfig: userReplyTools must be a list of tool names',
    )
  }
  if (config.saveRecord !== undefined) assertBoolean('BasicCompactionConfig.saveRecord', config.saveRecord)
  const maxConsecutiveFailures = config.maxConsecutiveFailures ?? 3
  const rapidRefillTurnWindow = config.rapidRefillTurnWindow ?? 3
  const maxRapidRefills = config.maxRapidRefills ?? 3
  const precomputeThresholdRatio = config.precomputeThresholdRatio ?? 0.7
  const idlePrecomputeDelayMs = config.idlePrecomputeDelayMs ?? 30_000
  const cacheExpiryPrecomputeMs = config.cacheExpiryPrecomputeMs ?? 300_000
  if (!Number.isInteger(maxConsecutiveFailures) || maxConsecutiveFailures < 0) {
    throw new Error('BasicCompactionConfig.maxConsecutiveFailures must be a non-negative integer')
  }
  if (!Number.isInteger(rapidRefillTurnWindow) || rapidRefillTurnWindow < 1) {
    throw new Error('BasicCompactionConfig.rapidRefillTurnWindow must be a positive integer')
  }
  if (!Number.isInteger(maxRapidRefills) || maxRapidRefills < 0) {
    throw new Error('BasicCompactionConfig.maxRapidRefills must be a non-negative integer')
  }
  if (!Number.isFinite(precomputeThresholdRatio) || precomputeThresholdRatio <= 0 || precomputeThresholdRatio >= 1) {
    throw new Error('BasicCompactionConfig.precomputeThresholdRatio must be in (0, 1)')
  }
  if (!Number.isInteger(idlePrecomputeDelayMs) || idlePrecomputeDelayMs < 0) {
    throw new Error('BasicCompactionConfig.idlePrecomputeDelayMs must be a non-negative integer')
  }
  if (!Number.isInteger(cacheExpiryPrecomputeMs) || cacheExpiryPrecomputeMs < 0) {
    throw new Error('BasicCompactionConfig.cacheExpiryPrecomputeMs must be a non-negative integer')
  }

  const maxTokens = config.maxTokens ?? config.headroomTokens ?? DEFAULT_MAX_SUMMARY_TOKENS
  assertPositiveInteger('BasicCompactionConfig.maxTokens (explicit or from headroomTokens)', maxTokens)
  const thresholdRatio = config.thresholdRatio ?? DEFAULT_THRESHOLD_RATIO
  const retainTail = config.retainTail ?? false
  const retention = resolveRetention(config, { retainRatio: DEFAULT_RETAIN_RATIO })
  if (retainTail) validateRatioRetention(thresholdRatio, retention, 'BasicCompactionConfig')
  const summaryToolResultLimits = mergeToolResultLimits(
    DEFAULT_SUMMARY_TOOL_RESULT_LIMITS,
    config.summaryToolResultLimits,
  )
  assertToolResultLimitsFit('BasicCompactionConfig', summaryToolResultLimits)
  const modelPolicies = resolveModelPolicies(config.modelPolicies)
  for (const [index, policy] of modelPolicies.entries()) {
    policy.thresholdCapTokens ??= config.thresholdCapTokens ?? defaultThresholdCap(config, policy)
    if (policy.maxTokens === undefined && config.maxTokens === undefined
      && policy.headroomTokens !== undefined) {
      policy.maxTokens = policy.headroomTokens
    }
    assertPositiveInteger(
      `BasicCompactionConfig: modelPolicies[${index}].maxTokens (explicit or from headroomTokens)`,
      policy.maxTokens ?? maxTokens,
    )
    if (policy.retainTail ?? retainTail) {
      validateRatioRetention(
        policy.thresholdRatio ?? thresholdRatio,
        resolveRetention(policy, retention),
        `BasicCompactionConfig: modelPolicies[${index}]`,
      )
    }
    policy.minSummaryTokens = resolveMinSummaryTokens(
      `BasicCompactionConfig: modelPolicies[${index}]`,
      policy.minSummaryTokens ?? config.minSummaryTokens,
      policy.maxTokens ?? maxTokens,
    )
    assertToolResultLimitsFit(
      `BasicCompactionConfig: modelPolicies[${index}]`,
      mergeToolResultLimits(summaryToolResultLimits, policy.summaryToolResultLimits),
    )
  }

  return deepFreeze({
    thresholdRatio,
    thresholdCapTokens: config.thresholdCapTokens ?? defaultThresholdCap(config),
    ...config.headroomTokens === undefined ? {} : { headroomTokens: config.headroomTokens },
    retainTail,
    ...retention,
    quoteRatio: config.quoteRatio ?? DEFAULT_QUOTE_RATIO,
    userMessageRatio: config.quoteRatio ?? DEFAULT_QUOTE_RATIO,
    quoteTokens: config.quoteTokens ?? DEFAULT_QUOTE_TOKENS,
    userMessageTokens: config.userMessageTokens ?? DEFAULT_USER_MESSAGE_TOKENS,
    quoteBeforeSummary: config.quoteBeforeSummary ?? false,
    includeFailedToolCalls: config.includeFailedToolCalls ?? true,
    summarizationProvider: config.summarizationProvider ?? '',
    summarizationModel: config.summarizationModel ?? '',
    maxTokens,
    minSummaryTokens: resolveMinSummaryTokens('BasicCompactionConfig', config.minSummaryTokens, maxTokens),
    maxSummaryOmissions: config.maxSummaryOmissions ?? 3,
    summaryToolResultLimits,
    maxPressureFailures: config.maxPressureFailures ?? 3,
    maxOverflowRetries: config.maxOverflowRetries ?? 1,
    modelPolicies,
    userReplyTools: [...userReplyTools],
    saveRecord: config.saveRecord ?? true,
    auto: config.auto ?? true,
    maxConsecutiveFailures,
    rapidRefillTurnWindow,
    maxRapidRefills,
    enablePrecompute: config.enablePrecompute ?? false,
    precomputeThresholdRatio,
    idlePrecomputeDelayMs,
    cacheExpiryPrecomputeMs,
  })
}

/** The shipped cap, which a deployment that places the threshold with a ratio or a headroom of its own does not get. */
function defaultThresholdCap(...policies: readonly CompactionPolicyConfig[]): number {
  return policies.some(policy => policy.thresholdRatio !== undefined || policy.headroomTokens !== undefined)
    ? NO_THRESHOLD_CAP
    : DEFAULT_THRESHOLD_CAP_TOKENS
}

/**
 * Merge the exact provider/model override over the validated default policy.
 * @param config - validated service defaults and override table.
 * @param target - exact durable provider/model route to match.
 * @param amounts - what the user wants a checkpoint to repeat; it scales the configured budgets.
 * @returns detached immutable policy before model-capacity scaling.
 */
export function resolveTargetPolicy(
  config: ResolvedConfig,
  target: Pick<LlmCallConfig, 'provider' | 'model'>,
  amounts: KeptAmounts = STANDARD_AMOUNTS,
): ResolvedTargetPolicy {
  const recentShare = KEEP_SHARES[amounts.keepRecent]
  const userShare = KEEP_SHARES[amounts.keepUserMessages]
  const override = config.modelPolicies.find(policy => (
    policy.provider === target.provider && policy.model === target.model
  ))
  const inheritedRetention: ResolvedRetention = config.retainTokens === undefined
    ? { retainRatio: config.retainRatio }
    : { retainTokens: config.retainTokens }
  const retention = resolveRetention(override ?? {}, inheritedRetention)
  const headroomTokens = override?.headroomTokens ?? config.headroomTokens
  const quoteRatio = override?.quoteRatio ?? config.quoteRatio
  return deepFreeze({
    target: { provider: target.provider, model: target.model },
    thresholdRatio: override?.thresholdRatio ?? config.thresholdRatio,
    thresholdCapTokens: override?.thresholdCapTokens ?? config.thresholdCapTokens,
    ...headroomTokens === undefined ? {} : { headroomTokens },
    retainTail: override?.retainTail ?? config.retainTail,
    ...retention.retainTokens === undefined
      ? { retainRatio: retention.retainRatio * recentShare }
      : { retainTokens: Math.floor(retention.retainTokens * recentShare) },
    quoteRatio: quoteRatio * recentShare,
    quoteTokens: Math.floor((override?.quoteTokens ?? config.quoteTokens) * recentShare),
    userMessageRatio: quoteRatio * userShare,
    userMessageTokens: Math.floor((override?.userMessageTokens ?? config.userMessageTokens) * userShare),
    quoteBeforeSummary: override?.quoteBeforeSummary ?? config.quoteBeforeSummary,
    includeFailedToolCalls: override?.includeFailedToolCalls ?? config.includeFailedToolCalls,
    summarizationProvider: override?.summarizationProvider ?? config.summarizationProvider,
    summarizationModel: override?.summarizationModel ?? config.summarizationModel,
    maxTokens: override?.maxTokens ?? config.maxTokens,
    minSummaryTokens: override?.minSummaryTokens ?? config.minSummaryTokens,
    maxSummaryOmissions: override?.maxSummaryOmissions ?? config.maxSummaryOmissions,
    summaryToolResultLimits: mergeToolResultLimits(config.summaryToolResultLimits, override?.summaryToolResultLimits),
    maxPressureFailures: override?.maxPressureFailures ?? config.maxPressureFailures,
    maxOverflowRetries: override?.maxOverflowRetries ?? config.maxOverflowRetries,
  })
}

/**
 * Scale one routed policy into concrete token budgets for its model capacity.
 *
 * Pressure is capped by the window fraction, by an absolute size, and by the
 * capacity remaining after the routed output reservation plus compaction
 * headroom; without a configured headroom, {@link defaultRoomTokens} gives that
 * capacity. With `retainTail` retention scales the message budget before headroom is deducted;
 * without it the recent-dialogue cap scales with the full window.
 *
 * A size the user chose replaces these caps, limited to the largest request
 * that still leaves room for a reply and a summary. The kept tail and the
 * recent dialogue then shrink with the threshold; see {@link scaleToThreshold}.
 * What the user said keeps at least the cap that a window of the chosen size would have.
 *
 * @param policy - merged policy for the exact routed target.
 * @param contextWindow - positive adapter-owned capacity for that target.
 * @param reservedCompletionTokens - output tokens one routed request reserves.
 * @param compactAt - size the user chose for this target; omitted, the policy decides.
 * @returns detached immutable pressure, retention, and recent-dialogue budgets.
 */
export function resolveCompactSpec(
  policy: ResolvedTargetPolicy,
  contextWindow: number,
  reservedCompletionTokens: number,
  compactAt?: CompactAt,
): ResolvedCompactSpec {
  const targetKey = `${policy.target.provider}/${policy.target.model}`
  if (!Number.isInteger(contextWindow) || contextWindow <= 0) {
    throw new TargetPressureConfigError(
      targetKey,
      `BasicCompactionConfig: contextWindow (${contextWindow}) must be a positive integer`,
    )
  }
  if (!Number.isInteger(reservedCompletionTokens) || reservedCompletionTokens < 0) {
    throw new TargetPressureConfigError(
      targetKey,
      `BasicCompactionConfig: reservedCompletionTokens (${reservedCompletionTokens}) `
      + 'must be a non-negative integer',
    )
  }
  const messageBudgetTokens = contextWindow - reservedCompletionTokens
  if (messageBudgetTokens <= 0) {
    throw new TargetPressureConfigError(
      targetKey,
      `compaction-basic: ${targetKey} reserves ${reservedCompletionTokens} completion tokens `
      + `of its ${contextWindow}-token context window, leaving no message budget; configure `
      + "the adapter model's contextWindow above the effective request maxTokens",
    )
  }
  const pressureBudgetTokens = policy.headroomTokens === undefined
    ? defaultRoomTokens(contextWindow, reservedCompletionTokens, policy.minSummaryTokens) ?? 0
    : messageBudgetTokens - policy.headroomTokens
  if (compactAt === undefined && pressureBudgetTokens <= 0) {
    const [headroom, remedy] = policy.headroomTokens === undefined
      ? ['', '']
      : [` and ${policy.headroomTokens} headroom tokens`, ' or compaction headroomTokens']
    throw new TargetPressureConfigError(
      targetKey,
      `compaction-basic: ${targetKey} reserves ${reservedCompletionTokens} completion tokens${headroom} `
      + `of its ${contextWindow}-token context window, leaving no pressure budget; reduce the effective request `
      + `maxTokens${remedy}, or configure a larger adapter model contextWindow`,
    )
  }
  const limitTokens = Math.min(contextWindow * policy.thresholdRatio, policy.thresholdCapTokens)
  const policyThresholdTokens = Math.floor(
    pressureBudgetTokens <= 0 ? limitTokens : Math.min(limitTokens, pressureBudgetTokens),
  )
  const thresholdTokens = compactAt === undefined
    ? policyThresholdTokens
    : chosenThresholdTokens(policy, contextWindow, reservedCompletionTokens, compactAt)
  const scaled = (tokens: number): number => compactAt === undefined
    ? tokens
    : scaleToThreshold(tokens, thresholdTokens, policyThresholdTokens)
  let retainTokens = 0
  if (policy.retainTail) {
    // A capped threshold belongs to a smaller window, so the kept tail takes its share of that one.
    retainTokens = scaled(policy.retainTokens === undefined
      ? Math.floor(Math.min(messageBudgetTokens, policy.thresholdCapTokens / policy.thresholdRatio) * policy.retainRatio)
      : policy.retainTokens)
    if (retainTokens >= thresholdTokens) {
      throw new TargetPressureConfigError(
        targetKey,
        `BasicCompactionConfig: ${policy.target.provider}/${policy.target.model} retainTokens `
        + `(${retainTokens}) must be less than threshold tokens ${thresholdTokens}`,
      )
    }
  }
  return deepFreeze({
    target: { ...policy.target },
    contextWindow,
    retainTail: policy.retainTail,
    thresholdRatio: policy.thresholdRatio,
    thresholdTokens,
    capped: compactAt === undefined && thresholdTokens === policy.thresholdCapTokens,
    largestTokens: maxCompactTokens(contextWindow, reservedCompletionTokens, policy.minSummaryTokens),
    retainTokens,
    quoteTokens: scaled(resolveQuoteTokens(policy, contextWindow)),
    userMessageTokens: compactAt === undefined
      ? resolveUserMessageTokens(policy, contextWindow)
      : Math.max(
        scaled(resolveUserMessageTokens(policy, contextWindow)),
        Math.min(resolveUserMessageTokens(policy, thresholdTokens), Math.floor(thresholdTokens / 2)),
      ),
    quoteBeforeSummary: policy.quoteBeforeSummary,
    includeFailedToolCalls: policy.includeFailedToolCalls,
    summarizationProvider: policy.summarizationProvider,
    summarizationModel: policy.summarizationModel,
    maxTokens: policy.maxTokens,
    minSummaryTokens: policy.minSummaryTokens,
    maxSummaryOmissions: policy.maxSummaryOmissions,
    summaryToolResultLimits: policy.summaryToolResultLimits,
    maxPressureFailures: policy.maxPressureFailures,
    maxOverflowRetries: policy.maxOverflowRetries,
  })
}

/**
 * Resolve the budgets of a target whose window may have no room for them.
 * @param args - arguments of {@link resolveCompactSpec}.
 * @returns the budgets, or `undefined` for a {@link TargetPressureConfigError}.
 */
export function resolveOptionalSpec(...args: Parameters<typeof resolveCompactSpec>): ResolvedCompactSpec | undefined {
  try {
    return resolveCompactSpec(...args)
  } catch (error: unknown) {
    /* v8 ignore next -- the resolver throws nothing else; a defect in it must stay visible */
    if (!(error instanceof TargetPressureConfigError)) throw error
    return undefined
  }
}

/** A size above every limit, which {@link resolveCompactSpec} lowers to the largest one that can start a compaction. */
const LARGEST_SIZE: CompactAt = { kind: 'percent', percent: 100 }

/**
 * Size that decides whether a model can take over a history. A model without room for the default threshold compacts
 * only on overflow, so the largest request that still leaves room for a reply and a summary decides for it.
 * @param policy - merged policy for the exact routed target.
 * @param contextWindow - positive adapter-owned capacity for that target.
 * @param reservedCompletionTokens - output tokens one routed request reserves.
 * @param compactAt - size the user chose for this target.
 * @returns the size to resolve the budgets with; `undefined` when the configured or default threshold decides.
 */
export function switchCompactAt(
  policy: ResolvedTargetPolicy,
  contextWindow: number,
  reservedCompletionTokens: number,
  compactAt?: CompactAt,
): CompactAt | undefined {
  if (compactAt !== undefined || policy.headroomTokens !== undefined) return compactAt
  const roomTokens = defaultRoomTokens(contextWindow, reservedCompletionTokens, policy.minSummaryTokens)
  return roomTokens === undefined ? LARGEST_SIZE : undefined
}

/**
 * Resolve where a model compacts while the size the user chose is paused.
 * @param policy - merged policy for the exact routed target.
 * @param contextWindow - positive adapter-owned capacity for that target.
 * @param reservedCompletionTokens - output tokens one routed request reserves.
 * @param chosenTokens - threshold of the paused size.
 * @returns the configured threshold with its own budgets when it is larger than the paused size, else the largest size
 *   that can start a compaction; `undefined` when that is not larger either.
 */
export function resolveFallbackSpec(
  policy: ResolvedTargetPolicy,
  contextWindow: number,
  reservedCompletionTokens: number,
  chosenTokens: number,
): ResolvedCompactSpec | undefined {
  // The configured headroom or tail may not fit the window; the largest size needs neither.
  const configured = resolveOptionalSpec(policy, contextWindow, reservedCompletionTokens)
  if (configured !== undefined && configured.thresholdTokens > chosenTokens) return configured
  const largest = resolveCompactSpec(policy, contextWindow, reservedCompletionTokens, LARGEST_SIZE)
  return largest.thresholdTokens > chosenTokens ? largest : undefined
}

/** Threshold for a size the user chose, or a failure when no size leaves room for a reply and a summary. */
function chosenThresholdTokens(
  policy: ResolvedTargetPolicy,
  contextWindow: number,
  reservedCompletionTokens: number,
  compactAt: CompactAt,
): number {
  const maxThresholdTokens = maxCompactTokens(contextWindow, reservedCompletionTokens, policy.minSummaryTokens)
  if (maxThresholdTokens > 0) return compactAtTokens(compactAt, contextWindow, maxThresholdTokens)
  const targetKey = `${policy.target.provider}/${policy.target.model}`
  throw new TargetPressureConfigError(
    targetKey,
    `compaction-basic: the ${contextWindow}-token context window of ${targetKey} has no room for a summary of `
    + `at least ${policy.minSummaryTokens} tokens; reduce compaction minSummaryTokens, or configure `
    + 'a larger adapter model contextWindow',
  )
}

/**
 * Shrink a budget of recent messages in proportion to a threshold the user
 * lowered, so that the request after a compaction starts at about the same
 * share of the threshold. A raised threshold keeps the budget. Half of the
 * threshold is the most any budget takes; the summary, the system prompt, and
 * the tool schemas need the rest.
 */
function scaleToThreshold(tokens: number, thresholdTokens: number, policyThresholdTokens: number): number {
  const share = Math.min(1, thresholdTokens / policyThresholdTokens)
  return Math.floor(Math.min(tokens * share, thresholdTokens / 2))
}

/**
 * Request size at which a background summary starts, below the threshold it prepares for.
 * @param config - supplies `precomputeThresholdRatio`, stated as a fraction of the window like the shipped threshold ratio.
 * @param thresholdTokens - threshold in force.
 * @returns the size in tokens, at most the threshold; it keeps the proportion of the two ratios wherever the threshold is.
 */
export function precomputeThresholdTokens(
  config: Pick<ResolvedConfig, 'precomputeThresholdRatio'>, thresholdTokens: number,
): number {
  return Math.min(thresholdTokens, Math.floor(thresholdTokens * config.precomputeThresholdRatio / DEFAULT_THRESHOLD_RATIO))
}

/** Choose an explicit retention form or inherit the already-resolved fallback. */
function resolveRetention(
  config: CompactionPolicyConfig,
  fallback: ResolvedRetention,
): ResolvedRetention {
  if (config.retainTokens !== undefined) return { retainTokens: config.retainTokens }
  if (config.retainRatio !== undefined) return { retainRatio: config.retainRatio }
  return fallback
}

/** Reject a capacity-independent `retainTail` retention conflict at plugin load. */
function validateRatioRetention(
  thresholdRatio: number,
  retention: ResolvedRetention,
  name: string,
): void {
  if (retention.retainRatio !== undefined && retention.retainRatio >= thresholdRatio) {
    throw new Error(
      `${name}: retainRatio (${retention.retainRatio}) must be less than `
      + `the resolved thresholdRatio (${thresholdRatio})`,
    )
  }
}

/**
 * Scale the recent-dialogue caps to one context window.
 * @param policy - validated retention form and its absolute and window-fraction caps.
 * @param contextWindow - positive capacity of the route that continues the conversation; `undefined` when unknown.
 * @returns the smaller cap in tokens, the absolute cap alone without a window, or `0` with `retainTail`.
 */
export function resolveQuoteTokens(
  policy: Pick<ResolvedConfig, 'retainTail' | 'quoteRatio' | 'quoteTokens'>,
  contextWindow: number | undefined,
): number {
  return policy.retainTail ? 0 : capToWindow(policy.quoteTokens, policy.quoteRatio, contextWindow)
}

/**
 * Scale the cap on repeated user messages to one context window.
 * @param policy - validated absolute cap and window fraction.
 * @param contextWindow - positive capacity of the route that continues the conversation; `undefined` when unknown.
 * @returns the smaller cap in tokens, or the absolute cap alone without a window.
 */
export function resolveUserMessageTokens(
  policy: Pick<ResolvedConfig, 'userMessageRatio' | 'userMessageTokens'>,
  contextWindow: number | undefined,
): number {
  return capToWindow(policy.userMessageTokens, policy.userMessageRatio, contextWindow)
}

function capToWindow(tokens: number, ratio: number, contextWindow: number | undefined): number {
  return contextWindow === undefined ? tokens : Math.min(tokens, Math.floor(contextWindow * ratio))
}

function resolveMinSummaryTokens(name: string, configured: number | undefined, maxTokens: number): number {
  if (configured === undefined) return Math.min(DEFAULT_MIN_SUMMARY_TOKENS, maxTokens)
  if (configured > maxTokens) {
    throw /* plain-error: Plugin load-time config validation matching sibling checks. */ new Error(
      `${name}.minSummaryTokens (${configured}) must not exceed maxTokens (${maxTokens})`,
    )
  }
  return configured
}

/** Validate, detach, and reject duplicate exact-target policies. */
function resolveModelPolicies(configured: unknown): ModelCompactPolicyConfig[] {
  if (configured === undefined) return []
  if (!Array.isArray(configured)) {
    throw new Error('BasicCompactionConfig: modelPolicies must be an array')
  }
  const seen = new Set<string>()
  return configured.map((source: unknown, index) => {
    const name = `BasicCompactionConfig: modelPolicies[${index}]`
    assertModelPolicy(source, name)
    const key = `${source.provider}\u0000${source.model}`
    if (seen.has(key)) {
      throw new Error(
        `BasicCompactionConfig: duplicate model policy for ${source.provider}/${source.model}`,
      )
    }
    seen.add(key)
    return { ...source }
  })
}

/** Validate one untrusted exact-target override and narrow its public type. */
function assertModelPolicy(
  source: unknown,
  name: string,
): asserts source is ModelCompactPolicyConfig {
  if (!isUnknownRecord(source)) throw new Error(`${name} must be an object`)
  validateKeys(source, MODEL_POLICY_KEYS, name)
  assertNonEmptyString(`${name}.provider`, source.provider)
  assertNonEmptyString(`${name}.model`, source.model)
  validatePolicy(source, name)
}

/** Validate the fields common to defaults and exact-target partial overrides. */
function validatePolicy(
  config: CompactionPolicyConfig | Record<string, unknown>,
  name: string,
): void {
  const thresholdRatio = config.thresholdRatio
  const thresholdCapTokens = config.thresholdCapTokens
  const headroomTokens = config.headroomTokens
  const retainTail = config.retainTail
  const retainRatio = config.retainRatio
  const retainTokens = config.retainTokens
  const quoteRatio = config.quoteRatio
  const quoteTokens = config.quoteTokens
  const userMessageTokens = config.userMessageTokens
  const quoteBeforeSummary = config.quoteBeforeSummary
  const includeFailedToolCalls = config.includeFailedToolCalls
  const maxTokens = config.maxTokens
  const minSummaryTokens = config.minSummaryTokens
  const maxSummaryOmissions = config.maxSummaryOmissions
  const summaryToolResultLimits = config.summaryToolResultLimits
  const maxPressureFailures = config.maxPressureFailures
  const maxOverflowRetries = config.maxOverflowRetries
  if (thresholdRatio !== undefined) assertRatio(`${name}.thresholdRatio`, thresholdRatio)
  if (thresholdCapTokens !== undefined) assertPositiveInteger(`${name}.thresholdCapTokens`, thresholdCapTokens)
  if (headroomTokens !== undefined) assertNonNegativeInteger(`${name}.headroomTokens`, headroomTokens)
  if (retainTail !== undefined) assertBoolean(`${name}.retainTail`, retainTail)
  if (retainRatio !== undefined) assertRatio(`${name}.retainRatio`, retainRatio)
  if (retainTokens !== undefined) assertNonNegativeInteger(`${name}.retainTokens`, retainTokens)
  if (retainRatio !== undefined && retainTokens !== undefined) {
    throw new Error(`${name}: retainRatio and retainTokens are mutually exclusive`)
  }
  if (quoteRatio !== undefined) assertRatio(`${name}.quoteRatio`, quoteRatio)
  if (quoteTokens !== undefined) assertNonNegativeInteger(`${name}.quoteTokens`, quoteTokens)
  if (userMessageTokens !== undefined) assertNonNegativeInteger(`${name}.userMessageTokens`, userMessageTokens)
  if (quoteBeforeSummary !== undefined) assertBoolean(`${name}.quoteBeforeSummary`, quoteBeforeSummary)
  if (includeFailedToolCalls !== undefined) assertBoolean(`${name}.includeFailedToolCalls`, includeFailedToolCalls)
  if (maxTokens !== undefined) assertPositiveInteger(`${name}.maxTokens`, maxTokens)
  if (minSummaryTokens !== undefined) assertPositiveInteger(`${name}.minSummaryTokens`, minSummaryTokens)
  if (maxSummaryOmissions !== undefined) {
    assertNonNegativeInteger(`${name}.maxSummaryOmissions`, maxSummaryOmissions)
  }
  if (summaryToolResultLimits !== undefined) {
    if (!isUnknownRecord(summaryToolResultLimits)) {
      throw /* plain-error: Plugin load-time config validation matching sibling checks. */ new Error(
        `${name}.summaryToolResultLimits must be an object`,
      )
    }
    const { thresholdChars, headChars, tailChars } = summaryToolResultLimits
    if (thresholdChars !== undefined) {
      assertPositiveInteger(`${name}.summaryToolResultLimits.thresholdChars`, thresholdChars)
    }
    if (headChars !== undefined) assertNonNegativeInteger(`${name}.summaryToolResultLimits.headChars`, headChars)
    if (tailChars !== undefined) assertNonNegativeInteger(`${name}.summaryToolResultLimits.tailChars`, tailChars)
  }
  if (maxPressureFailures !== undefined) assertPositiveInteger(`${name}.maxPressureFailures`, maxPressureFailures)
  if (maxOverflowRetries !== undefined) {
    assertNonNegativeInteger(`${name}.maxOverflowRetries`, maxOverflowRetries)
  }

  validateSummarizationPair(config, name)
}

/** Require one scope to omit, clear, or replace the summarization target as a pair. */
function validateSummarizationPair(
  config: CompactionPolicyConfig | Record<string, unknown>,
  name: string,
): void {
  const provider = config.summarizationProvider
  const model = config.summarizationModel
  if (provider !== undefined && typeof provider !== 'string') {
    throw new Error(`${name}.summarizationProvider must be a string`)
  }
  if (model !== undefined && typeof model !== 'string') {
    throw new Error(`${name}.summarizationModel must be a string`)
  }
  if (provider === undefined && model === undefined) return
  if (provider === undefined || model === undefined
    || (provider.length === 0) !== (model.length === 0)) {
    throw new Error(
      `${name}: summarizationProvider and summarizationModel must be set together `
      + 'as an empty or non-empty pair',
    )
  }
}

/** Reject stale or misspelled keys before defaults can hide them. */
function validateKeys(config: object, keys: ReadonlySet<string>, name: string): void {
  for (const key of Object.keys(config)) {
    if (!keys.has(key)) throw new Error(`${name}: unknown key "${key}"`)
  }
}

/**
 * Reject budgets the pruner refuses when a summary request needs the cut: the kept head, the
 * marker, and the kept tail together must not exceed the threshold.
 */
function assertToolResultLimitsFit(name: string, limits: ToolResultLimits): void {
  const keptChars = limits.headChars + PRUNE_MARKER_CHARS + limits.tailChars
  if (keptChars > limits.thresholdChars) {
    throw /* plain-error: Plugin load-time config validation matching sibling checks. */ new Error(
      `${name}.summaryToolResultLimits: headChars + marker + tailChars (${keptChars}) `
      + `must be at most thresholdChars (${limits.thresholdChars})`,
    )
  }
}

function mergeToolResultLimits(base: ToolResultLimits, override: Partial<ToolResultLimits> | undefined): ToolResultLimits {
  return {
    thresholdChars: override?.thresholdChars ?? base.thresholdChars,
    headChars: override?.headChars ?? base.headChars,
    tailChars: override?.tailChars ?? base.tailChars,
  }
}

function isUnknownRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertNonEmptyString(name: string, value: unknown): asserts value is string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${name} must be a non-empty string`)
  }
}

function assertPositiveInteger(name: string, value: unknown): asserts value is number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} (${String(value)}) must be a positive integer`)
  }
}

function assertNonNegativeInteger(name: string, value: unknown): asserts value is number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`${name} (${String(value)}) must be a non-negative integer`)
  }
}

function assertBoolean(name: string, value: unknown): asserts value is boolean {
  if (typeof value !== 'boolean') {
    throw /* plain-error: plugin load-time config validation matching sibling checks. */ new Error(
      `${name} (${String(value)}) must be a boolean`,
    )
  }
}

function assertRatio(name: string, value: unknown): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1) {
    throw new Error(`${name} (${String(value)}) must be a number in (0, 1]`)
  }
}
