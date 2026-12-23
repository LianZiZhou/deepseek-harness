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
}
