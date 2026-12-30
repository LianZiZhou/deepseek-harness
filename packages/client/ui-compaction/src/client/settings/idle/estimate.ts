/** What an absence does to the cache and to the bill, for the preview. */

import { CACHED_PRICE, idleTimeline, parseDuration, type IdleFacts, type IdleStep } from '@deepseek-ai/dsh-idle-context/plan'
import type { ResolvedIdleRule } from '@deepseek-ai/dsh-idle-context/types'

const HOUR = 3_600_000

/** Tokens of a conversation after its history became a summary: system prompt, tools, and the summary. */
export const COMPACTED_TOKENS = 18_000

/** Tokens of a typical summary. */
const SUMMARY_TOKENS = 3_000

/** Output price as a multiple of the input price; the usual figure of the large models. */
const OUTPUT_PRICE = 5

/** One stretch of the timeline, in milliseconds after the last answer. */
export interface Stretch {
  readonly fromMs: number
  readonly toMs: number
}

/** The whole absence that the timeline draws. */
export interface AwayPlan {
  readonly steps: readonly IdleStep[]
  readonly lifetimeMs: number | undefined
  /** Stretches in which the provider has the conversation cached. */
  readonly cached: readonly Stretch[]
  /** Idle time at which the conversation is compacted. */
  readonly compactMs: number | undefined
  /** Length of the timeline. */
  readonly spanMs: number
}

/** Longest and shortest timeline. */
const SHORTEST_MS = 2 * HOUR
const LONGEST_MS = 12 * HOUR

/** Round a length up to a whole number of quarter, half, or full hours. */
function roundSpan(ms: number): number {
  const step = ms <= 4 * HOUR ? HOUR / 2 : HOUR
  return Math.min(LONGEST_MS, Math.max(SHORTEST_MS, Math.ceil(ms / step) * step))
}

/**
 * Lay out what happens while the user is away.
 * @param rule - the rule to show.
 * @param facts - the model and the conversation.
 * @returns the steps, the stretches with a cache, and a length that shows how it ends.
 */
export function planAway(rule: ResolvedIdleRule, facts: IdleFacts): AwayPlan {
  const steps = idleTimeline(rule, facts, LONGEST_MS)
  const lifetimeMs = facts.cacheOff === true ? undefined : parseDuration(rule.cacheLifetime) ?? facts.lifetimeMs
  const compactMs = steps.find(({ kind }) => kind === 'compact')?.atMs
  const cached: Stretch[] = []
  if (lifetimeMs !== undefined) {
    for (const fromMs of [0, ...steps.flatMap(({ kind, atMs }) => kind === 'refresh' ? [atMs] : [])]) {
      const toMs = Math.min(fromMs + lifetimeMs, compactMs ?? Number.POSITIVE_INFINITY)
      const last = cached.at(-1)
      if (last !== undefined && fromMs <= last.toMs) cached[cached.length - 1] = { fromMs: last.fromMs, toMs }
      else cached.push({ fromMs, toMs })
    }
  }
  const end = Math.max(cached.at(-1)?.toMs ?? 0, compactMs ?? 0)
  return { steps, lifetimeMs, cached, compactMs, spanMs: roundSpan(end * 1.15) }
}

/** What the user finds after an absence. Costs count uncached input tokens. */
export interface Return {
  readonly refreshes: number
  readonly compacted: boolean
  /** Whether the provider still has the conversation cached. */
  readonly cached: boolean
  /** When the cache ends, while it is there. */
  readonly expiresInMs: number | undefined
  /** Cost of the refreshes, the compaction, and the next message. */
  readonly cost: number
  /** Cost of the next message with both features off. */
  readonly costOff: number
}

/**
 * Price an absence.
 * @param plan - the timeline.
 * @param facts - the model and the conversation.
 * @param awayMs - how long the user was away.
 * @returns the state at the return, and what it cost beside doing nothing.
 */
export function priceReturn(plan: AwayPlan, facts: IdleFacts, awayMs: number): Return {
  const { steps, lifetimeMs, cached, compactMs } = plan
  const size = facts.contextTokens ?? 0
  const write = facts.writeCost ?? 1
  const refreshes = steps.filter(({ kind, atMs }) => kind === 'refresh' && atMs <= awayMs).length
  const compacted = compactMs !== undefined && compactMs <= awayMs
  const stretch = cached.find(({ fromMs, toMs }) => fromMs <= awayMs && awayMs < toMs)
  // The cache ends with the last refresh that was sent by now, not with one that is still planned.
  const touchedMs = steps.findLast(({ kind, atMs }) => kind === 'refresh' && atMs <= awayMs)?.atMs ?? 0
  const cachedNow = stretch !== undefined && !compacted
  // Without a known lifetime the preview counts on no cache.
  const cachedOff = lifetimeMs !== undefined && awayMs < lifetimeMs
  const cachedAtCompaction = lifetimeMs !== undefined && compactMs !== undefined
    && compactMs <= (cached.at(-1)?.toMs ?? 0)
  const next = cachedNow ? size * CACHED_PRICE : size * write
  const summary = size * (cachedAtCompaction ? CACHED_PRICE : 1) + SUMMARY_TOKENS * OUTPUT_PRICE + COMPACTED_TOKENS * write
  return {
    refreshes, compacted, cached: cachedNow,
    expiresInMs: cachedNow && lifetimeMs !== undefined ? touchedMs + lifetimeMs - awayMs : undefined,
    cost: refreshes * size * CACHED_PRICE + (compacted ? summary : next),
    costOff: size * (cachedOff ? CACHED_PRICE : write),
  }
}
