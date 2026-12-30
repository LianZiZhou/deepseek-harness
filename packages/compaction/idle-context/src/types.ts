/**
 * Client-safe vocabulary of idle Sessions: the settings and the status stream.
 * @module @deepseek-ai/dsh-idle-context/types
 */

import type { IdleSkip } from './plan.ts'

/** What to do after a refresh finds that the provider dropped the cache early. */
export type IdleAfterMiss = 'stop' | 'continue'

/** Every field of a rule with a value. Durations are written as `90s`, `5m`, `1.5h`, or `1d`. */
export interface ResolvedIdleRule {
  /** Repeat the last request shortly before its prompt cache expires. */
  readonly refresh: boolean
  /** Lifetime of the prompt cache; `''` uses the one the provider's settings request. */
  readonly cacheLifetime: string
  /** Time before the end of the cache at which the refresh is sent; `''` is one or two minutes. */
  readonly refreshLead: string
  /**
   * Time after the last answer in which refreshes are sent, or `unlimited`; `''` stops where the refreshes would cost
   * as much as writing the cache again, after four hours at the latest.
   */
  readonly refreshFor: string
  /** Most refreshes after one answer; 0 sets no number. */
  readonly refreshLimit: number
  /** Smallest conversation to refresh: tokens such as `20k`, a percentage of the context window, or `0`. */
  readonly refreshMinContext: string
  /** What follows a refresh that found no cache. */
  readonly afterMiss: IdleAfterMiss
  /** Compact the conversation after it has been idle for some time. */
  readonly compact: boolean
  /** Idle time before the compaction; `''` waits until shortly before the cache expires, 20 minutes at least. */
  readonly compactAfter: string
  /** Smallest conversation to compact, written as in `refreshMinContext`. */
  readonly compactMinContext: string
}

/** The fields one level sets; an absent field is taken from the next, less specific level. */
export type IdleRule = Partial<ResolvedIdleRule>

/** Rules of one provider. */
export interface ProviderIdleRules {
  /** Applies to every model of the provider. */
  rule?: IdleRule
  /** Rules by exact model id. */
  models?: Record<string, IdleRule>
}

/** The accepted `idle-context` settings section. */
export interface IdleContextSettings {
  /** Applies to every model. */
  rule: IdleRule
  /** Rules by provider id. */
  providers: Record<string, ProviderIdleRules>
  /** Refresh only this many of the most recently used Sessions; 0 sets no limit. */
  maxRefreshedSessions: number
  /** Show what is planned for the open Session below the message box. */
  showStatus: boolean
}

/** Why a feature stopped until the next answer. */
export type IdleStop =
  | IdleSkip
  /** A refresh found that the provider no longer had the cache. */
  | 'cache-lost'
  /** The cache expired before a refresh could be sent, for example while the computer slept. */
  | 'expired'
  /** The request or the compaction failed; the next answer starts over. */
  | 'failed'
  /** Every allowed refresh was sent. */
  | 'finished'
  /** Other Sessions were used more recently. */
  | 'other-sessions'
  /** The conversation no longer starts with the cached messages. */
  | 'rewritten'
  /** There was nothing to compact, or the Session has no compaction backend. */
  | 'nothing-to-compact'

/** What happens to one idle Session. Times are Host wall-clock milliseconds since the epoch. */
export interface IdleStatus {
  readonly provider: string
  readonly model: string
  /** Start of the last answered request. */
  readonly answeredAt: number
  /** Prompt and reply tokens of the last answer, when the provider reported them. */
  readonly contextTokens?: number
  /** Present while the cache lifetime is known. */
  readonly cache?: { readonly lifetimeMs: number; readonly expiresAt: number }
  /** Present while refreshes are turned on for the model. */
  readonly refresh?: {
    readonly running: boolean
    /** Refreshes sent since the last answer. */
    readonly sent: number
    /** Tokens those refreshes read from the cache. */
    readonly cachedTokens: number
    /** Refreshes still allowed; absent when the rule sets no end. */
    readonly left?: number
    readonly nextAt?: number
    readonly stop?: IdleStop
  }
  /** Present while idle compaction is turned on for the model. */
  readonly compact?: {
    readonly running: boolean
    readonly at?: number
    /** Whether the conversation was compacted since the last answer. */
    readonly done: boolean
    readonly stop?: IdleStop
  }
}

/** One frame of a Session's idle status stream. */
export type IdleStatusFrame =
  /** The Session is working, was not used since the Host started, has neither feature turned on, or the user hides the status. */
  | { readonly kind: 'none' }
  /** The complete status; `now` is the Host clock when the frame was made. */
  | { readonly kind: 'status'; readonly now: number; readonly status: IdleStatus }

/** Result of a refresh the user asked for. */
export type IdleRefreshOutcome =
  /** The cache was read, so its lifetime starts over. */
  | 'refreshed'
  /** The provider had dropped the cache; the request wrote it again. */
  | 'cache-lost'
  /** The request failed. */
  | 'failed'
  /** The Session is working or has no request that can be repeated. */
  | 'unavailable'
