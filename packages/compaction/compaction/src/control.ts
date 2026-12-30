/**
 * User preferences that a compaction backend reads (`ctx.compactionControl`).
 *
 * The service is optional: a backend reads it with `ctx.get('compactionControl')` each time it
 * plans a compaction, so an edit applies to the next one, and without the service the backend's own
 * configuration decides.
 * @module @deepseek-ai/dsh-compaction/control
 */

import type { CompactAt } from './compact-at.ts'

/** Model that writes summaries in place of the conversation's own model. */
export interface CompactionSummaryRoute {
  readonly provider: string
  readonly model: string
  /** Reasoning effort sent with the request; absent uses the adapter's default. */
  readonly reasoningEffort?: string
}

/** How the user wants summaries written. */
export interface CompactionSummaryPreference {
  /** Absent when the conversation's own model writes the summary. */
  readonly route?: CompactionSummaryRoute
  /** Whether a failed request on `route` is repeated on the conversation's own model. */
  readonly fallback: boolean
  /** Replaces the shipped guidance of the summarization directive; absent keeps it. */
  readonly guidance?: string
}

/** How much a checkpoint repeats word for word, as a share of what the backend is configured to repeat. */
export const KEEP_SHARES = { none: 0, less: 0.25, standard: 1, more: 2 } as const

/** One of the {@link KEEP_SHARES}. */
export type CompactionKeepAmount = keyof typeof KEEP_SHARES

/** How the user balances what a compaction keeps against its cost and its waiting time. */
export interface CompactionBalance {
  /** The newest messages and tool calls that a checkpoint repeats after the summary. */
  readonly keepRecent: Exclude<CompactionKeepAmount, 'more'>
  /** The user's earlier words that a checkpoint repeats. */
  readonly keepUserMessages: Exclude<CompactionKeepAmount, 'none'>
  /** `false` never requests a summary before compaction starts; `true` leaves the choice to the backend's configuration. */
  readonly background: boolean
  /** `false` summarizes at once instead of first shortening old tool results where that frees enough room. */
  readonly trimToolResults: boolean
}

/** Preferences a compaction backend applies to the compactions it runs. */
export interface CompactionControl {
  /**
   * Read the current summary preference.
   * @returns the summary model, fallback choice, and guidance.
   */
  summary(): CompactionSummaryPreference
  /**
   * Read the context size at which one model compacts automatically.
   * @param target - exact provider and model of the conversation.
   * @returns the most specific choice among the model, its provider, and the global default; `undefined` when the user made none.
   */
  compactAt(target: { readonly provider: string; readonly model: string }): CompactAt | undefined
  /**
   * Read what the user gives up for what.
   * @returns the amounts kept word for word and the two choices of how a compaction runs.
   */
  balance(): CompactionBalance
}
