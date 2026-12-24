/**
 * Client-safe results computed from the user's own requests.
 * @module @deepseek-ai/dsh-compaction-insights/types
 */

/** What one part of the score looks at. */
export type InsightScoreKind = 'cache' | 'start' | 'pace' | 'size'

/** One part of the score. */
export interface InsightScorePart {
  readonly kind: InsightScoreKind
  /** Whole points reached. */
  readonly points: number
  /** Points this part can give. */
  readonly max: number
}

/** The user's own requests repeated in a calculation with one compact-at size. */
export interface InsightSize {
  readonly tokens: number
  /** Price of all input and summaries, against the size in use. */
  readonly cost: number
  /** Summaries that the requests would have needed. */
  readonly summaries: number
}

/** What the sizes of one model would have cost. */
export interface InsightSizes {
  /** Compared sizes, smallest first. */
  readonly compared: readonly InsightSize[]
  /** Size in use now, one of `compared`. */
  readonly currentTokens: number
  /**
   * Smallest size that leaves room for 20 requests between two compactions; the shipped size where even that has less.
   * A smaller size is never the better one, even when it costs less.
   */
  readonly roomyTokens: number
  /** Size worth changing to, one of `compared`; absent when the size in use costs about as little. */
  readonly betterTokens?: number
}

/** Compactions of one model; an average is absent when no compaction recorded it. */
export interface InsightCompactions {
  readonly count: number
  readonly beforeTokens?: number
  readonly afterTokens?: number
  readonly waitMs?: number
}

/** The user's requests to one model. */
export interface ModelInsight {
  readonly provider: string
  readonly model: string
  readonly sessions: number
  readonly requests: number
  /** Share of the input read from the prompt cache; absent when the provider never reported it. */
  readonly cachedShare?: number
  /** Middle value of the first request's size; absent when every Session continues an earlier one. */
  readonly startTokens?: number
  /** Tokens by which one request makes the context grow, on average. */
  readonly growthTokens: number
  readonly compactions: InsightCompactions
  /** Absent when the adapter does not know the model or its window. */
  readonly contextWindow?: number
  /** Absent with fewer requests than `minRequests` or without a known window. */
  readonly score?: { readonly total: number; readonly parts: readonly InsightScorePart[] }
  /** Absent with fewer requests than `minRequests`, or when the window leaves no choice of size. */
  readonly sizes?: InsightSizes
}

/** Everything computed from the Sessions of one period. */
export interface CompactionInsights {
  /** Unix epoch milliseconds. */
  readonly computedAt: number
  /** Days the period covers. */
  readonly historyDays: number
  /** Requests to one model from which its score is given. */
  readonly minRequests: number
  /** Sessions counted. */
  readonly sessions: number
  /** Older Sessions of the period that are not counted yet. */
  readonly unreadSessions: number
  /** Models by number of requests, most first. */
  readonly models: readonly ModelInsight[]
}
