/**
 * Configuration vocabulary for the replay-aware basic compaction backend.
 *
 * @module @deepseek-ai/dsh-compaction-basic/types
 */

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    'compaction': true
  }
}

import type { LlmCallConfig } from '@deepseek-ai/dsh-llm'

/** Policy fields shared by the default policy and exact model overrides. */
export interface CompactionPolicyConfig {
  /** Window fraction for pressure; `thresholdCapTokens` and `headroomTokens` apply too. Defaults to `0.8`. */
  thresholdRatio?: number
  /**
   * Largest pressure threshold in tokens, whatever the window. Positive integer; defaults to `256000`, or to no cap
   * where `thresholdRatio` or `headroomTokens` is configured.
   */
  thresholdCapTokens?: number
  /**
   * Room kept free beside the routed output reservation: the threshold is at most the window minus both. Non-negative
   * integer. By default a tenth of the window without the reservation, or more where the summary of a request of that
   * size needs it.
   */
  headroomTokens?: number
  /**
   * `true` keeps the newest messages after the checkpoint; `false` records the newest messages and tool calls in
   * the checkpoint as text. Defaults to `false`.
   */
  retainTail?: boolean
  /** With `retainTail`: recent context retained as a fraction of context window minus reserved output tokens. Defaults to `0.16`. */
  retainRatio?: number
  /** With `retainTail`: absolute recent-context budget; mutually exclusive with `retainRatio`. */
  retainTokens?: number
  /**
   * Without `retainTail`: window fraction capping the quoted dialogue; the smaller of this and `quoteTokens` applies.
   * Defaults to `0.16`.
   */
  quoteRatio?: number
  /** Without `retainTail`: absolute cap on that dialogue. Non-negative integer; `0` omits the dialogue. Defaults to `32768`. */
  quoteTokens?: number
  /**
   * Cap on the earlier user messages, answers to questions included, that a checkpoint repeats word for word;
   * `quoteRatio` of the window applies too. Non-negative integer; `0` repeats none. Defaults to `16384`.
   */
  userMessageTokens?: number
  /** Without `retainTail`: `true` places the quoted dialogue before the summary instead of after it. Defaults to `false`. */
  quoteBeforeSummary?: boolean
  /**
   * Without `retainTail`: `true` records a tool call whose result is an error, with that result as `[Tool error]`;
   * `false` leaves the call and its result out. Defaults to `true`.
   */
  includeFailedToolCalls?: boolean
  /** Summary provider; set together with `summarizationModel`, or inherit the conversation target. */
  summarizationProvider?: string
  /** Summary model; set together with `summarizationProvider`, or inherit the conversation target. */
  summarizationModel?: string
  /** Provider generation cap for summarization. Positive integer; defaults to `headroomTokens` where configured, else `65536`. */
  maxTokens?: number
  /**
   * Smallest output cap a summary request is sent with; an input that leaves less in the summary model's context
   * window is made smaller first. Defaults to `16384`, or `maxTokens` when lower; an explicit value must be positive
   * and at most `maxTokens`.
   */
  minSummaryTokens?: number
  /** Most times one compaction drops its oldest messages from a summary request that did not fit; `0` never drops. Defaults to `3`. */
  maxSummaryOmissions?: number
  /**
   * Budgets for cutting long tool arguments and results in the recent messages a checkpoint records, and long tool
   * results in a summary request that did not fit. Missing budgets inherit the default policy, then `2048`,
   * `1536`, and `448`.
   */
  summaryToolResultLimits?: Partial<ToolResultLimits>
  /**
   * Consecutive failed step-boundary compactions on one routed model before steps stop requesting summaries; one
   * failure because the summary request does not fit the context window stops them at once. A committed compaction
   * or a model change resumes them. Positive integer; defaults to `3`.
   */
  maxPressureFailures?: number
  /** Maximum retries after canonical context overflow; `0` disables recovery. Defaults to `1`. */
  maxOverflowRetries?: number
}

/** Character budgets for one tool argument string or result, counted in Unicode code points. */
export interface ToolResultLimits {
  /** Text length above which the middle of a result is cut. Positive integer. */
  readonly thresholdChars: number
  /** Leading characters kept. Non-negative integer. */
  readonly headChars: number
  /** Trailing characters kept. Non-negative integer; head, the cut marker, and tail must fit `thresholdChars`. */
  readonly tailChars: number
}

/** Exact provider/model override merged over the default compaction policy. */
export interface ModelCompactPolicyConfig extends CompactionPolicyConfig {
  /** Registered provider route to match. */
  provider: string
  /** Exact routed model id to match within `provider`. */
  model: string
}

/** Basic compaction configuration with an optional exact-target policy table. */
export interface BasicCompactionConfig extends CompactionPolicyConfig {
  /** Exact provider/model overrides; duplicate targets fail plugin load. */
  modelPolicies?: ModelCompactPolicyConfig[]
  /**
   * Tools whose result is the user's own answer, so that a checkpoint repeats it like a user message. Defaults to
   * `['ask_user_question', 'exit_plan_mode']`.
   */
  userReplyTools?: string[]
  /**
   * `true` saves the messages each checkpoint replaces through `ctx.spillStore`, when one is loaded, and names the copy
   * in the checkpoint. Set `false` for agents without a tool that can read it. Defaults to `true`.
   */
  saveRecord?: boolean
  /** Enable automatic step-boundary pressure and overflow-recovery listeners. Defaults to `true`. */
  auto?: boolean
  /** Max consecutive automatic compaction failures before tripping the breaker (`0` disables). Defaults to `3`. */
  maxConsecutiveFailures?: number
  /**
   * Turn gap below which back-to-back compactions count as rapid refills, unless the compaction leaves an eighth of the
   * room for the history free. Defaults to `3`.
   */
  rapidRefillTurnWindow?: number
  /** Max consecutive rapid refills before tripping the thrash breaker (`0` disables). Defaults to `3`. */
  maxRapidRefills?: number
  /** Enable background multi-trigger summary precomputation ahead of blocking threshold. Defaults to `false`. */
  enablePrecompute?: boolean
  /**
   * Where a background summary starts, stated like the shipped `thresholdRatio` of `0.8`: `0.7` starts it at seven
   * eighths of the threshold in force. Defaults to `0.7`.
   */
  precomputeThresholdRatio?: number
  /** Idle delay (ms) before triggering idle precomputation. Defaults to `30000`. */
  idlePrecomputeDelayMs?: number
  /** Delay (ms) before triggering prompt-cache-expiry precomputation. Defaults to `300000`. */
  cacheExpiryPrecomputeMs?: number
}

/** Exactly one validated retention form. */
export type ResolvedRetention =
  | { readonly retainRatio: number; readonly retainTokens?: never }
  | { readonly retainRatio?: never; readonly retainTokens: number }

/** Validated policy fields shared before and after exact-target matching. */
interface ResolvedPolicyFields {
  readonly thresholdRatio: number
  readonly thresholdCapTokens: number
  /** Absent while no headroom is configured. */
  readonly headroomTokens?: number
  readonly retainTail: boolean
  readonly quoteRatio: number
  readonly quoteTokens: number
  /** Window fraction capping the repeated user messages: `quoteRatio`, scaled by what the user wants kept. */
  readonly userMessageRatio: number
  readonly userMessageTokens: number
  readonly quoteBeforeSummary: boolean
  readonly includeFailedToolCalls: boolean
  readonly summarizationProvider: string
  readonly summarizationModel: string
  readonly maxTokens: number
  readonly minSummaryTokens: number
  readonly maxSummaryOmissions: number
  readonly summaryToolResultLimits: ToolResultLimits
  readonly maxPressureFailures: number
  readonly maxOverflowRetries: number
}

/** Validated immutable config whose target-specific defaults remain unresolved. */
export type ResolvedConfig = ResolvedPolicyFields & ResolvedRetention & {
  readonly modelPolicies: readonly Readonly<ModelCompactPolicyConfig>[]
  readonly userReplyTools: readonly string[]
  readonly saveRecord: boolean
  readonly auto: boolean
  readonly maxConsecutiveFailures: number
  readonly rapidRefillTurnWindow: number
  readonly maxRapidRefills: number
  readonly enablePrecompute: boolean
  readonly precomputeThresholdRatio: number
  readonly idlePrecomputeDelayMs: number
  readonly cacheExpiryPrecomputeMs: number
}

/** Fully merged policy for one routed conversation target, before capacity scaling. */
export type ResolvedTargetPolicy = ResolvedPolicyFields & ResolvedRetention & {
  readonly target: Pick<LlmCallConfig, 'provider' | 'model'>
}

/** One routed model's concrete pressure and retention budget. */
export type ResolvedCompactSpec = Omit<
  ResolvedTargetPolicy,
  'retainRatio' | 'retainTokens' | 'quoteRatio' | 'quoteTokens' | 'userMessageRatio' | 'userMessageTokens'
  | 'headroomTokens' | 'thresholdCapTokens'
> & {
  /** Adapter-declared full window. */
  readonly contextWindow: number
  /** Pressure threshold; excludes reserved output tokens and headroom. */
  readonly thresholdTokens: number
  /** Whether `thresholdCapTokens`, a limit on cost and accuracy, sets the threshold, so that the window has room above it. */
  readonly capped: boolean
  /** Largest request that leaves room for a reply and for a summary of the same history; not positive in a window without that room. */
  readonly largestTokens: number
  /** Newest messages kept after the checkpoint; `0` without `retainTail`. */
  readonly retainTokens: number
  /** Recent dialogue a checkpoint may quote for this window; `0` with `retainTail`. */
  readonly quoteTokens: number
  /** Earlier user messages a checkpoint may repeat for this window. */
  readonly userMessageTokens: number
}
