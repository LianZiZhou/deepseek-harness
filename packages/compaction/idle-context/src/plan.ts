/**
 * What happens to an idle Session, and when: cache refreshes, then compaction.
 *
 * This module has no Cordis dependency, so the settings page previews a rule with the calculation the Host applies.
 * @module @deepseek-ai/dsh-idle-context/plan
 */

import type { IdleRule, ResolvedIdleRule } from './types.ts'

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE

/** Milliseconds per unit letter of a duration. */
const UNITS: Readonly<Record<string, number>> = { s: SECOND, m: MINUTE, h: HOUR, d: 24 * HOUR }

const DURATION = /^(\d+(?:\.\d+)?)\s*([smhd])$/i

/** Value of `refreshFor` that sets no time limit. */
export const UNLIMITED = 'unlimited'

/** Most refresh requests a rule can allow between two answers. */
export const MAX_REFRESH_LIMIT = 1_000

/** Longest time after the last answer in which refreshes are sent when the rule does not set one. */
export const DEFAULT_REFRESH_WINDOW_MS = 4 * HOUR

/** Earliest automatic compaction, also when the cache expires sooner. */
export const EARLIEST_COMPACT_MS = 20 * MINUTE

/** Latest automatic compaction, also when the cache lasts longer. */
export const LATEST_COMPACT_MS = 6 * HOUR

/** Automatic compaction time while the cache lifetime is unknown. */
export const UNKNOWN_LIFETIME_COMPACT_MS = 55 * MINUTE

/** Share of the input price that a cached token costs; the usual figure of Claude and GPT models. */
export const CACHED_PRICE = 0.1

/** Cache lifetimes up to this one are refreshed one minute early instead of two. */
const SHORT_LIFETIME_MS = 10 * MINUTE

/** The rule that applies where neither the model, its provider, nor the global level sets a field. */
export const DEFAULT_IDLE_RULE: ResolvedIdleRule = Object.freeze({
  refresh: false,
  cacheLifetime: '',
  refreshLead: '',
  refreshFor: '',
  refreshLimit: 0,
  refreshMinContext: '20k',
  afterMiss: 'stop',
  compact: false,
  compactAfter: '',
  compactMinContext: '100k',
})

/**
 * Parse a duration such as `90s`, `5m`, `1.5h`, or `1d`.
 * @param value - the text as stored or typed.
 * @returns milliseconds, or `undefined` when the text is not a positive duration.
 */
export function parseDuration(value: string): number | undefined {
  const match = DURATION.exec(value.trim())
  if (match === null) return undefined
  const ms = Math.round(Number(match[1]) * (UNITS[(match[2] ?? '').toLowerCase()] ?? 0))
  return Number.isSafeInteger(ms) && ms > 0 ? ms : undefined
}

/**
 * Combine the levels of a rule field by field.
 * @param levels - rules from the most specific level to the least specific one.
 * @returns the first value each field has, else its shipped default.
 */
export function resolveIdleRule(...levels: readonly (IdleRule | undefined)[]): ResolvedIdleRule {
  const set = levels.toReversed().map(level => Object.fromEntries(
    Object.entries<unknown>({ ...level }).filter(([, value]) => value !== undefined),
  ))
  return Object.assign({ ...DEFAULT_IDLE_RULE }, ...set) as ResolvedIdleRule
}

/** What is known about the model and the last answered request. */
export interface IdleFacts {
  /** Lifetime the provider gives the cache; absent when it publishes none. */
  readonly lifetimeMs?: number
  /** Price of writing a cached token as a multiple of the input price. */
  readonly writeCost?: number
  /** Whether the route sends requests without a cache. */
  readonly cacheOff?: boolean
  /** Whether repeating the request leaves its cache entry intact. */
  readonly repeatable: boolean
  /** Prompt and reply tokens of the last answer; absent when the provider reported none. */
  readonly contextTokens?: number
  readonly contextWindow?: number
}

/** What has happened since the last answer. Every time is in milliseconds on one clock. */
export interface IdleProgress {
  /** Start of the last answered request of the conversation. */
  readonly answeredAt: number
  /** Start of the last request that read or wrote the cache. */
  readonly touchedAt: number
  /** Refreshes sent since the answer. */
  readonly refreshes: number
}

/** Why a feature that is turned on does nothing for this Session. */
export type IdleSkip =
  /** The route turns the prompt cache off. */
  | 'cache-off'
  /** Neither the provider nor the rule states a cache lifetime. */
  | 'unknown-lifetime'
  /** The model reasons with a token budget, which a repeated request would change together with the cache key. */
  | 'not-repeatable'
  /** The conversation is smaller than the rule asks for, or its size is unknown. */
  | 'small-context'

/** The refreshes that are still planned. */
export interface RefreshPlan {
  /** Time between two refreshes. */
  readonly intervalMs: number
  /** Start of the next one; absent when none is left. */
  readonly nextAt?: number
  /** Number of refreshes left. */
  readonly left: number
  readonly skip?: IdleSkip
}

/** What will happen to an idle Session. */
export interface IdlePlan {
  /** Cache lifetime in use; absent when unknown. */
  readonly lifetimeMs?: number
  /** End of the cache entry when no further request is sent. */
  readonly expiresAt?: number
  /** Present while the rule turns refreshes on. */
  readonly refresh?: RefreshPlan
  /** Present while the rule turns idle compaction on. */
  readonly compact?: { readonly at?: number; readonly skip?: IdleSkip }
}

/** Tokens that a minimum such as `100k` or `40%` stands for; a percentage needs the context window. */
function minimumTokens(value: string, contextWindow: number | undefined): number {
  const match = /^(\d+(?:\.\d+)?)\s*([km%])?$/i.exec(value.trim())
  const amount = Number(match?.[1] ?? 0)
  switch (match?.[2]?.toLowerCase()) {
    case '%': return contextWindow === undefined ? Number.POSITIVE_INFINITY : contextWindow * amount / 100
    case 'k': return amount * 1_000
    case 'm': return amount * 1_000_000
    default: return amount
  }
}

/** Whether a conversation reaches the size from which a feature applies. */
function reaches(minimum: string, { contextTokens, contextWindow }: IdleFacts): boolean {
  const tokens = minimumTokens(minimum, contextWindow)
  return tokens === 0 || (contextTokens !== undefined && contextTokens >= tokens)
}

/** Time before the end of the cache at which it is refreshed. */
function leadOf(rule: ResolvedIdleRule, lifetimeMs: number): number {
  const shipped = lifetimeMs <= SHORT_LIFETIME_MS ? MINUTE : 2 * MINUTE
  return Math.min(parseDuration(rule.refreshLead) ?? shipped, lifetimeMs / 2)
}

/** Number of cached reads that cost as much as writing the cache again. */
function breakEven(writeCost: number): number {
  // The tolerance keeps a quotient such as 19 from turning into 18 through binary fractions.
  return Math.max(1, Math.floor((writeCost - CACHED_PRICE) / CACHED_PRICE + 1e-9))
}

/** Refreshes a rule allows after one answer, whatever has been sent already. */
function refreshAllowance(rule: ResolvedIdleRule, facts: IdleFacts, intervalMs: number): number {
  const automatic = rule.refreshFor === ''
  const windowMs = rule.refreshFor === UNLIMITED
    ? Number.POSITIVE_INFINITY
    : parseDuration(rule.refreshFor) ?? DEFAULT_REFRESH_WINDOW_MS
  const counts = [
    Math.floor(windowMs / intervalMs),
    ...rule.refreshLimit > 0 ? [rule.refreshLimit] : [],
    ...automatic && rule.refreshLimit === 0 ? [breakEven(facts.writeCost ?? 1)] : [],
  ]
  return Math.min(...counts)
}

/** Why no refresh can keep this cache, when there is a reason. */
function refreshSkip(rule: ResolvedIdleRule, facts: IdleFacts, lifetimeMs: number | undefined): IdleSkip | undefined {
  if (facts.cacheOff === true) return 'cache-off'
  if (!facts.repeatable) return 'not-repeatable'
  if (lifetimeMs === undefined) return 'unknown-lifetime'
  return reaches(rule.refreshMinContext, facts) ? undefined : 'small-context'
}

/**
 * Plan what happens to a Session that stays idle.
 * @param rule - the rule of the Session's model.
 * @param facts - the model and the last answered request.
 * @param progress - what has happened since that answer.
 * @returns the next refresh and the time of the compaction, each only while its feature is on.
 */
export function planIdle(rule: ResolvedIdleRule, facts: IdleFacts, progress: IdleProgress): IdlePlan {
  const { answeredAt, touchedAt, refreshes } = progress
  const lifetimeMs = facts.cacheOff === true ? undefined : parseDuration(rule.cacheLifetime) ?? facts.lifetimeMs
  const leadMs = lifetimeMs === undefined ? 0 : leadOf(rule, lifetimeMs)
  const intervalMs = (lifetimeMs ?? 0) - leadMs

  let refresh: RefreshPlan | undefined
  if (rule.refresh) {
    const skip = refreshSkip(rule, facts, lifetimeMs)
    const left = skip === undefined ? Math.max(0, refreshAllowance(rule, facts, intervalMs) - refreshes) : 0
    refresh = { intervalMs, left, ...left > 0 ? { nextAt: touchedAt + intervalMs } : {}, ...skip === undefined ? {} : { skip } }
  }

  let compact: IdlePlan['compact']
  if (rule.compact) {
    const chosenMs = parseDuration(rule.compactAfter)
    const cacheEnd = lifetimeMs === undefined
      ? answeredAt + UNKNOWN_LIFETIME_COMPACT_MS
      : touchedAt + (refresh?.left ?? 0) * intervalMs + lifetimeMs - leadMs
    const automatic = Math.max(
      answeredAt + EARLIEST_COMPACT_MS,
      // Refreshes that the user allows for longer than this still run first.
      (refresh?.left ?? 0) > 0 ? cacheEnd : Math.min(cacheEnd, answeredAt + LATEST_COMPACT_MS),
    )
    const at = chosenMs === undefined ? automatic : answeredAt + chosenMs
    if (!reaches(rule.compactMinContext, facts)) compact = { skip: 'small-context' }
    // An unlimited refresh leaves no automatic time.
    else compact = Number.isFinite(at) ? { at } : {}
  }

  return {
    ...lifetimeMs === undefined ? {} : { lifetimeMs, expiresAt: touchedAt + lifetimeMs },
    ...refresh === undefined ? {} : { refresh },
    ...compact === undefined ? {} : { compact },
  }
}

/** One planned step of an idle Session. */
export interface IdleStep {
  readonly kind: 'refresh' | 'compact'
  /** Milliseconds after the last answer. */
  readonly atMs: number
}

/** Most steps {@link idleTimeline} returns. */
const TIMELINE_LIMIT = 2_000

/**
 * List every step until the Session has been idle for a given time, as if each succeeds.
 * @param rule - the rule of the Session's model.
 * @param facts - the model and the last answered request.
 * @param untilMs - idle time to cover, in milliseconds.
 * @returns the steps in order; nothing follows a compaction.
 */
export function idleTimeline(rule: ResolvedIdleRule, facts: IdleFacts, untilMs: number): IdleStep[] {
  const steps: IdleStep[] = []
  let progress: IdleProgress = { answeredAt: 0, touchedAt: 0, refreshes: 0 }
  while (steps.length < TIMELINE_LIMIT) {
    const plan = planIdle(rule, facts, progress)
    const refreshAt = plan.refresh?.nextAt ?? Number.POSITIVE_INFINITY
    const compactAt = plan.compact?.at ?? Number.POSITIVE_INFINITY
    if (Math.min(refreshAt, compactAt) > untilMs) break
    if (compactAt <= refreshAt) {
      steps.push({ kind: 'compact', atMs: compactAt })
      break
    }
    steps.push({ kind: 'refresh', atMs: refreshAt })
    progress = { answeredAt: 0, touchedAt: refreshAt, refreshes: progress.refreshes + 1 }
  }
  return steps
}
