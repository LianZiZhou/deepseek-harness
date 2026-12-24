/**
 * The user-written context size at which automatic compaction starts, such as `272k` or `80%`.
 *
 * This module has no Cordis dependency, so settings pages can check and preview a value with the
 * same rules the Host applies.
 * @module @deepseek-ai/dsh-compaction/compact-at
 */

import { inputBudget } from './output-cap.ts'

/** Shipped fraction of the context window at which automatic compaction starts. */
export const DEFAULT_THRESHOLD_RATIO = 0.8

/**
 * Shipped size above which no model waits before it compacts. A larger request costs more at every step, loses
 * accuracy on most models with a long window, and passes the size from which several providers charge a higher price.
 */
export const DEFAULT_THRESHOLD_CAP_TOKENS = 256_000

/** Shipped output cap of a summary request. */
export const DEFAULT_MAX_SUMMARY_TOKENS = 65_536

/** Shipped smallest output cap of a summary request. */
export const DEFAULT_MIN_SUMMARY_TOKENS = 16_384

/** A parsed compact-at value: an absolute token count, or a percentage of the context window. */
export type CompactAt =
  | { readonly kind: 'tokens'; readonly tokens: number }
  | { readonly kind: 'percent'; readonly percent: number }

/** Smallest size that a choice can mean; a system prompt with its tool schemas alone can use this much. */
export const MIN_COMPACT_AT_TOKENS = 10_000

/**
 * Smallest size at which the shipped policy compacts. The system prompt with its tool schemas uses 9,000 to 16,000
 * tokens and a checkpoint some thousand more, so a smaller size would request a summary every few steps.
 */
export const MIN_DEFAULT_COMPACT_TOKENS = 40_000

/** Smallest accepted percentage of the context window. */
export const MIN_COMPACT_AT_PERCENT = 5

/**
 * Most room kept free for what a summary request carries besides the history below the threshold:
 * its directive, about 5,000 tokens with the longest custom prompt, and the growth of the step
 * that crossed the threshold.
 */
const SUMMARY_SLACK_TOKENS = 16_384

/** The slack is one part in this many of the context window, up to {@link SUMMARY_SLACK_TOKENS}. */
const SUMMARY_SLACK_WINDOW_SHARE = 8

/**
 * Largest share of the room beside the reply that a request fills when the shipped policy compacts it. The rest
 * takes the steps that follow while a background summary is written; without it that summary is discarded.
 */
const DEFAULT_ROOM_SHARE = 0.9

const TOKENS = /^(\d+(?:\.\d+)?)\s*([km])?$/i
const PERCENT = /^(\d+(?:\.\d+)?)\s*%$/

/** Read a unit; `k` and `m` are decimal, as providers state context windows. */
function unitTokens(unit: string | undefined): number {
  switch (unit?.toLowerCase()) {
    case 'k': return 1_000
    case 'm': return 1_000_000
    default: return 1
  }
}

/**
 * Parse one compact-at value.
 * @param value - `''` for no choice, a token count with an optional `k` or `m` suffix, or a percentage.
 * @returns the parsed value, `undefined` for `''`, or `null` when the text is not a compact-at value or is out of range.
 */
export function parseCompactAt(value: string): CompactAt | null | undefined {
  const text = value.trim()
  if (text.length === 0) return undefined
  const percent = PERCENT.exec(text)
  if (percent !== null) {
    const amount = Number(percent[1])
    return amount >= MIN_COMPACT_AT_PERCENT && amount <= 100 ? { kind: 'percent', percent: amount } : null
  }
  const size = TOKENS.exec(text)
  if (size === null) return null
  const tokens = Math.round(Number(size[1]) * unitTokens(size[2]))
  return Number.isSafeInteger(tokens) && tokens >= MIN_COMPACT_AT_TOKENS ? { kind: 'tokens', tokens } : null
}

/**
 * Request size at which the shipped policy starts compaction on one model.
 * @param contextWindow - the model's context window.
 * @param reservedOutputTokens - output tokens each request reserves inside that window.
 * @returns the size, or `undefined` when {@link defaultRoomTokens} finds no room, so the model never compacts under pressure.
 */
export function defaultCompactTokens(contextWindow: number, reservedOutputTokens: number): number | undefined {
  const roomTokens = defaultRoomTokens(contextWindow, reservedOutputTokens)
  return roomTokens === undefined
    ? undefined
    : Math.floor(Math.min(contextWindow * DEFAULT_THRESHOLD_RATIO, roomTokens, DEFAULT_THRESHOLD_CAP_TOKENS))
}

/**
 * Largest request size that leaves the shipped room for the reply, for a summary, and for the steps taken while a
 * background summary is written.
 * @param contextWindow - the model's context window.
 * @param reservedOutputTokens - output tokens each request reserves inside that window.
 * @param minSummaryTokens - smallest output cap of the summary request.
 * @returns the size in tokens, or `undefined` when it is below {@link MIN_DEFAULT_COMPACT_TOKENS}.
 */
export function defaultRoomTokens(
  contextWindow: number,
  reservedOutputTokens: number,
  minSummaryTokens: number = DEFAULT_MIN_SUMMARY_TOKENS,
): number | undefined {
  const roomTokens = Math.floor(Math.min(
    (contextWindow - reservedOutputTokens) * DEFAULT_ROOM_SHARE,
    maxCompactTokens(contextWindow, reservedOutputTokens, minSummaryTokens),
  ))
  return roomTokens < MIN_DEFAULT_COMPACT_TOKENS ? undefined : roomTokens
}

/**
 * Largest request size at which compaction can still start on one model: the next reply fits beside
 * it, and so does the first summary request, with room for its directive and for one more step.
 * @param contextWindow - the model's context window.
 * @param reservedOutputTokens - output tokens each request reserves inside that window.
 * @param minSummaryTokens - smallest output cap of the summary request, which carries the same history.
 * @returns the size in tokens; not positive when the window has no room for a reply and a summary.
 */
export function maxCompactTokens(
  contextWindow: number,
  reservedOutputTokens: number,
  minSummaryTokens: number = DEFAULT_MIN_SUMMARY_TOKENS,
): number {
  const slackTokens = Math.min(SUMMARY_SLACK_TOKENS, contextWindow / SUMMARY_SLACK_WINDOW_SHARE)
  return Math.floor(Math.min(contextWindow - reservedOutputTokens, inputBudget(minSummaryTokens, contextWindow) - slackTokens))
}

/**
 * Turn a parsed value into the request size that starts compaction on one model.
 * @param at - parsed compact-at value.
 * @param contextWindow - the model's context window.
 * @param maxThresholdTokens - limit from {@link maxCompactTokens}.
 * @returns the chosen size, at least {@link MIN_COMPACT_AT_TOKENS} and at most `maxThresholdTokens`; one token when that
 *   limit is not positive.
 */
export function compactAtTokens(at: CompactAt, contextWindow: number, maxThresholdTokens: number): number {
  const chosen = at.kind === 'tokens' ? at.tokens : Math.floor(contextWindow * at.percent / 100)
  return Math.max(1, Math.min(Math.max(chosen, MIN_COMPACT_AT_TOKENS), maxThresholdTokens))
}
