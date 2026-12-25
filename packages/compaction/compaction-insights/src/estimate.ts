/**
 * Estimate of how one choice of the compaction settings plays out over a long task: a typical one, or one recorded
 * from the user's own requests.
 *
 * It follows the shipped backend's rules and is no measurement: `estimate.spec.ts` pins the typical task to
 * simulations of the real backend with the same load.
 * @module @deepseek-ai/dsh-compaction-insights/estimate
 */

import { KEEP_SHARES, type CompactionBalance } from '@deepseek-ai/dsh-compaction/control'

/** Requests of the estimated task. */
export const ESTIMATED_STEPS = 240

/** 推荐大小时，同一条模拟历史内两次相邻摘要至少相隔的请求数。 */
export const REQUESTS_BETWEEN_COMPACTIONS = 20

/** What one request leaves behind it in the history, in tokens. */
export interface LoadStep {
  /** What stays until a summary replaces it. */
  readonly text: number
  /** The part of its tool results that trimming can remove. */
  readonly trimmable: number
  /** The part of `text` that the user wrote, which checkpoints repeat. */
  readonly words: number
}

/** The requests of one task. */
export interface RunLoad {
  /** System prompt, tool schemas, and whatever else no compaction removes. */
  readonly fixed: number
  /** History in front of the first request. */
  readonly opening: number
  readonly steps: readonly LoadStep[]
  /** What the model reads again after each summary. */
  readonly reread: number
}

/** Tokens that one step of the typical task adds besides {@link TYPICAL_TRIMMABLE}. */
const TYPICAL_TEXT = 1_950
const TYPICAL_TRIMMABLE = 2_800
/** Length of a message of the user, and the steps between two of them. */
const TYPICAL_WORDS = 300
const STEPS_PER_TURN = 25

/** Share of what a typical step adds that trimming can remove. */
export const TRIMMABLE_SHARE = TYPICAL_TRIMMABLE / (TYPICAL_TEXT + TYPICAL_TRIMMABLE)

/** The typical task: every step reads files and runs commands. */
export const TYPICAL_LOAD: RunLoad = {
  fixed: 15_000,
  opening: 4_000,
  steps: Array.from({ length: ESTIMATED_STEPS }, (_, index) => {
    const words = (index + 1) % STEPS_PER_TURN === 0 ? TYPICAL_WORDS : 0
    return { text: TYPICAL_TEXT + words, trimmable: TYPICAL_TRIMMABLE, words }
  }),
  reread: 0,
}

/** Length of a typical summary. */
const SUMMARY_TOKENS = 4_000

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

/** Price of an output token against an input token, about the same on the models listed in `model-advice.ts`. */
const OUTPUT_PRICE = 5

/** What a provider charges, against its plain input price. */
export interface InputPrices {
  /** Price of input read from the prompt cache. */
  readonly cached: number
  /** 请求超过 above 时所有费用乘以 factor。inclusive 为 true 时等于 above 也涨价，默认只在超过时涨价。 */
  readonly tier?: { readonly above: number; readonly factor: number; readonly inclusive?: boolean } | undefined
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

/** 与后端一致，降低阈值时按比例缩减近期对话，但原话预算至少保留新阈值本身允许的份额。 */
function repeatBudgets(plan: RunPlan): Pick<KeptTokens, 'words' | 'recent'> {
  const { contextWindow, thresholdTokens, defaultThresholdTokens } = plan
  const scale = Math.min(1, thresholdTokens / defaultThresholdTokens)
  const half = Math.floor(thresholdTokens / 2)
  const scaled = (tokens: number): number => Math.min(Math.floor(tokens * scale), half)
  const cap = (tokens: number, share: number, window: number): number =>
    Math.min(tokens * share, Math.floor(window * REPEAT_WINDOW_SHARE * share))
  const wordsAt = (window: number): number => cap(USER_WORD_TOKENS, KEEP_SHARES[plan.keepUserMessages], window)
  return {
    words: Math.max(scaled(wordsAt(contextWindow)), Math.min(wordsAt(thresholdTokens), half)),
    recent: scaled(cap(QUOTE_TOKENS, KEEP_SHARES[plan.keepRecent], contextWindow)),
  }
}

/**
 * Size up what a compaction leaves.
 * @param plan - the settings and the model.
 * @param fixed - what no compaction removes.
 * @returns the largest amounts; a short conversation has fewer messages to repeat.
 */
export function keptTokens(plan: RunPlan, fixed: number = TYPICAL_LOAD.fixed): KeptTokens {
  const { words, recent } = repeatBudgets(plan)
  // Repeated messages share half of what the summary leaves free.
  const room = Math.max(0, (plan.thresholdTokens - fixed - SUMMARY_TOKENS) / 2)
  const scale = Math.min(1, room / Math.max(1, words + recent))
  return { fixed, summary: SUMMARY_TOKENS, words: Math.round(words * scale), recent: Math.round(recent * scale) }
}

/** The messages behind the checkpoint, with running totals, so that a long task costs one pass. */
class History {
  private steps: { readonly text: number; trimmable: number }[] = []
  private text = 0
  private trimmable = 0

  /** Size of all messages. */
  get size(): number {
    return this.text + this.trimmable
  }

  /** What trimming can still remove; the newest step has not been read yet, so it stays whole. */
  get removable(): number {
    return this.trimmable - (this.steps.at(-1)?.trimmable ?? 0)
  }

  /** Append what one request left behind. */
  add(text: number, trimmable: number): void {
    this.steps.push({ text, trimmable })
    this.text += text
    this.trimmable += trimmable
  }

  /** Drop everything that a checkpoint replaces. */
  summarize(): void {
    const newest = this.steps.at(-1)
    this.steps = newest === undefined ? [] : [newest]
    this.text = newest?.text ?? 0
    this.trimmable = newest?.trimmable ?? 0
  }

  /** Cut results from the oldest step on; returns the size of the messages in front of the first cut. */
  trim(tokens: number): number {
    let before = 0
    let untouched = true
    let left = tokens
    for (const step of this.steps) {
      if (left <= 0) break
      if (step.trimmable > 0) {
        untouched = false
        left -= step.trimmable
        this.trimmable -= step.trimmable
        step.trimmable = 0
      }
      if (untouched) before += step.text
    }
    return before
  }
}

/**
 * Follow one task under one choice of the settings.
 * @param plan - the settings, the model, and its prices.
 * @param load - the requests of the task.
 * @returns the size of each request, the summaries, and the price.
 */
export function estimateRun(plan: RunPlan, load: RunLoad = TYPICAL_LOAD): RunEstimate {
  const { thresholdTokens, prices } = plan
  const { fixed } = load
  const { words: wordTokens, recent: quoteTokens } = repeatBudgets(plan)
  // The backend starts later where the fixed part would leave the history less than half of the size.
  const limit = fixed + Math.max(thresholdTokens - fixed, thresholdTokens / 2)
  const room = limit - fixed
  const { tier } = prices
  const price = (tokens: number, size: number): number => {
    if (tier === undefined || size < tier.above || (size === tier.above && !tier.inclusive)) return tokens
    return tokens * tier.factor
  }
  const sizes: number[] = []
  const summaries: number[] = []
  const history = new History()
  let kept = load.opening
  let words = 0
  let reread = 0
  let largest = 0
  let cachedPrefix = 0
  let cost = 0
  for (const [index, step] of load.steps.entries()) {
    let size = fixed + kept + history.size
    if (size >= limit) {
      if (plan.trimToolResults && history.removable >= size - fixed - room * TRIM_USEFUL_SHARE) {
        cachedPrefix = fixed + kept + history.trim(size - fixed - room * TRIM_LEFT_SHARE)
      } else {
        summaries.push(index)
        cost += price(size * prices.cached + SUMMARY_TOKENS * OUTPUT_PRICE, size)
        const free = Math.max(0, (room - SUMMARY_TOKENS) / 2)
        const repeated = Math.min(words, wordTokens, free)
        const quoted = Math.min(quoteTokens, Math.max(free / 2, free - repeated)) * QUOTE_USE - QUOTE_LOSS_TOKENS
        kept = SUMMARY_TOKENS + repeated + Math.max(0, quoted)
        history.summarize()
        cachedPrefix = fixed
        reread = load.reread
      }
      size = fixed + kept + history.size
    }
    sizes.push(size)
    largest = Math.max(largest, size)
    const cached = Math.min(cachedPrefix, size)
    cost += price(cached * prices.cached + size - cached, size)
    cachedPrefix = size
    words += step.words
    history.add(step.text, step.trimmable + reread)
    reread = 0
  }
  return { sizes, summaries, largest, cost }
}
