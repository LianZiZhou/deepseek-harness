/**
 * Estimate of how one choice of the compaction settings plays out over a long task.
 *
 * It follows the shipped backend's rules on one typical run and is no measurement: `estimate.client.spec.ts` pins it to
 * simulations of the real backend with the same load.
 */

import { KEEP_SHARES, type CompactionBalance } from '@deepseek-ai/dsh-compaction/control'

/** Requests of the estimated task. */
export const ESTIMATED_STEPS = 240

/** The typical run, in tokens. Every step reads files and runs commands; every 25th begins with a message of the user. */
const LOAD = {
  /** System prompt and tool schemas, which no compaction removes. */
  fixed: 15_000,
  /** The first request and the replies before the first tool call. */
  opening: 4_000,
  /** What one step adds besides the part of its tool results that trimming removes. */
  step: 1_950,
  trimmable: 2_800,
  summary: 4_000,
  words: 300,
  stepsPerTurn: 25,
} as const

/** What the shipped backend repeats at most, and as a share of the window. */
const QUOTE_TOKENS = 32_768
const USER_WORD_TOKENS = 16_384
const REPEAT_WINDOW_SHARE = 0.16

/** Largest filled share of the history's room with which trimming alone is enough. */
const TRIM_USEFUL_SHARE = 0.75
/** Share that trimming whole results leaves in the end. */
const TRIM_LEFT_SHARE = 0.4

/** The quote repeats whole steps, so it uses its budget only in part. */
const QUOTE_USE = 0.68
const QUOTE_LOSS_TOKENS = 3_800

/** Price of an output token against an input token, about the same on the models offered. */
const OUTPUT_PRICE = 5

/** What a provider charges, against its plain input price. */
export interface InputPrices {
  /** Price of input read from the prompt cache. */
  readonly cached: number
  /** Request size above which every price of the request is multiplied. */
  readonly tier?: { readonly above: number; readonly factor: number } | undefined
}

/** One choice of the settings on one model. */
export interface RunPlan extends CompactionBalance {
  readonly contextWindow: number
  readonly thresholdTokens: number
  /** Threshold without a chosen size, which the budgets of repeated messages belong to. */
  readonly defaultThresholdTokens: number
  readonly prices: InputPrices
}

/** What the request holds right after a compaction, at most, in tokens. */
export interface KeptTokens {
  readonly fixed: number
  readonly summary: number
  readonly words: number
  readonly recent: number
}

/** How the estimated task goes. */
export interface RunEstimate {
  /** Size of every request. */
  readonly sizes: readonly number[]
  /** Requests, counted from 0, before which a summary was written. */
  readonly summaries: readonly number[]
  readonly largest: number
  /** Price of all input and of the summaries, in plain input tokens. */
  readonly cost: number
}

/** Scale a budget to a chosen size the way the backend does. */
function budget(tokens: number, share: number, plan: RunPlan): number {
  const whole = Math.min(tokens * share, plan.contextWindow * REPEAT_WINDOW_SHARE * share)
  return Math.min(whole * Math.min(1, plan.thresholdTokens / plan.defaultThresholdTokens), plan.thresholdTokens / 2)
}

/**
 * Size up what a compaction leaves.
 * @param plan - the settings and the model.
 * @returns the largest amounts; a short conversation has fewer messages to repeat.
 */
export function keptTokens(plan: RunPlan): KeptTokens {
  const words = budget(USER_WORD_TOKENS, KEEP_SHARES[plan.keepUserMessages], plan)
  const recent = budget(QUOTE_TOKENS, KEEP_SHARES[plan.keepRecent], plan)
  // Repeated messages share half of what the summary leaves free.
  const room = Math.max(0, (plan.thresholdTokens - LOAD.fixed - LOAD.summary) / 2)
  const scale = Math.min(1, room / Math.max(1, words + recent))
  return { fixed: LOAD.fixed, summary: LOAD.summary, words: Math.round(words * scale), recent: Math.round(recent * scale) }
}

/** One step of the history: what stays, and what trimming can still remove. */
interface HistoryStep {
  text: number
  trimmable: number
}

/** Cut results from the oldest step on; returns the size of the prompt in front of the first cut. */
function trim(steps: readonly HistoryStep[], start: number, tokens: number): number {
  let before = start
  let first: number | undefined
  let left = tokens
  for (const step of steps) {
    if (left <= 0) break
    if (step.trimmable > 0) {
      first ??= before
      left -= step.trimmable
      step.trimmable = 0
    }
    before += step.text
  }
  return first ?? before
}

/** Add up what a request without the fixed part holds. */
function historySize(steps: readonly HistoryStep[]): number {
  return steps.reduce((sum, step) => sum + step.text + step.trimmable, 0)
}

/**
 * Follow the typical task under one choice of the settings.
 * @param plan - the settings, the model, and its prices.
 * @returns the size of each request, the summaries, and the price.
 */
export function estimateRun(plan: RunPlan): RunEstimate {
  const { thresholdTokens, prices } = plan
  const quoteTokens = budget(QUOTE_TOKENS, KEEP_SHARES[plan.keepRecent], plan)
  const wordTokens = budget(USER_WORD_TOKENS, KEEP_SHARES[plan.keepUserMessages], plan)
  // The backend starts later where the fixed part would leave the history less than half of the size.
  const limit = LOAD.fixed + Math.max(thresholdTokens - LOAD.fixed, thresholdTokens / 2)
  const room = limit - LOAD.fixed
  const { tier } = prices
  const price = (tokens: number, size: number): number => tier !== undefined && size > tier.above ? tokens * tier.factor : tokens
  const sizes: number[] = []
  const summaries: number[] = []
  let kept: number = LOAD.opening
  let steps: HistoryStep[] = []
  let words = 0
  let cachedPrefix = 0
  let cost = 0
  for (let index = 0; index < ESTIMATED_STEPS; index += 1) {
    let size = LOAD.fixed + kept + historySize(steps)
    if (size >= limit) {
      const removable = steps.slice(0, -1).reduce((sum, step) => sum + step.trimmable, 0)
      if (plan.trimToolResults && removable >= size - LOAD.fixed - room * TRIM_USEFUL_SHARE) {
        cachedPrefix = trim(steps, LOAD.fixed + kept, size - LOAD.fixed - room * TRIM_LEFT_SHARE)
      } else {
        summaries.push(index)
        cost += price(size * prices.cached + LOAD.summary * OUTPUT_PRICE, size)
        const free = Math.max(0, (room - LOAD.summary) / 2)
        const repeated = Math.min(words, wordTokens, free)
        const quoted = Math.min(quoteTokens, Math.max(free / 2, free - repeated)) * QUOTE_USE - QUOTE_LOSS_TOKENS
        kept = LOAD.summary + repeated + Math.max(0, quoted)
        // The newest step has not been read yet, so it stays.
        steps = steps.slice(-1)
        cachedPrefix = LOAD.fixed
      }
      size = LOAD.fixed + kept + historySize(steps)
    }
    sizes.push(size)
    const cached = Math.min(cachedPrefix, size)
    cost += price(cached * prices.cached + size - cached, size)
    cachedPrefix = size
    const speaks = (index + 1) % LOAD.stepsPerTurn === 0
    if (speaks) words += LOAD.words
    steps.push({ text: LOAD.step + (speaks ? LOAD.words : 0), trimmable: LOAD.trimmable })
  }
  return { sizes, summaries, largest: Math.max(...sizes), cost }
}
