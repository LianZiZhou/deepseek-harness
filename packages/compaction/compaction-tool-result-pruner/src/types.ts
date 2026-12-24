import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { SpillLocator } from '@deepseek-ai/dsh-spill'

/** Character-budget policy for deterministic tool-result pruning. */
export interface ToolResultPruneConfig {
  /** Prune when total text exceeds this many Unicode code points. Defaults to `8192`. */
  thresholdChars?: number
  /** Maximum leading Unicode code points retained. Defaults to `4096`. */
  headChars?: number
  /** Maximum trailing Unicode code points retained. Defaults to `1024`. */
  tailChars?: number
  /**
   * Newest tool results a pass leaves whole while the older ones free enough, besides those no assistant
   * message has followed yet. Non-negative integer; defaults to `12`.
   */
  keepRecentResults?: number
  /**
   * Former switch for omitting old tool results from requests after an idle period; accepted without effect.
   * @deprecated Delete it from the configuration.
   */
  wireCut?: boolean
}

/** Choices of one pruning pass. */
export interface PruneOptions {
  /** `true` also prunes the newest and unread results. Defaults to `false`. */
  readonly includeRecent?: boolean
  /**
   * Estimated tokens the pass has to free. When the older results free less, the newest results that an
   * assistant message has followed are pruned too, oldest first, until they do. Defaults to `0`.
   */
  readonly freeTokens?: number
}

/** Validated, detached, deeply immutable pruning configuration. */
export interface ResolvedConfig {
  readonly thresholdChars: number
  readonly headChars: number
  readonly tailChars: number
  readonly keepRecentResults: number
}

/** Character budgets of one result, without the choice of results. */
export type PruneLimits = Pick<ResolvedConfig, 'thresholdChars' | 'headChars' | 'tailChars'>

/** Cited source event and size accounting for one landed surface replacement. */
export interface PrunedEntry {
  /** Full-fidelity tool-result event shadowed by the replacement. */
  readonly originalSeq: SessionSeq
  /** Newly appended pruned tool-result event. */
  readonly replacementSeq: SessionSeq
  /** Tool call shared by the original and replacement. */
  readonly callId: ToolCallId
  /** Original text size in Unicode code points. */
  readonly charsBefore: number
  /** Replacement text size in Unicode code points. */
  readonly charsAfter: number
  /** Where the text before this replacement is saved; absent without a spill store or after a failed write. */
  readonly saved?: SpillLocator
}

/** Aggregate outcome of one stable-surface pruning pass. */
export interface PruneResult {
  /** Replacements in the snapshotted surface order. */
  readonly pruned: readonly PrunedEntry[]
  /** Total Unicode code points removed across replacements. */
  readonly charsRemoved: number
}
