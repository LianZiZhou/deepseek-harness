/** Range totals, daily buckets, and display text of recorded usage; the page and its rows share these figures. */
import type { WorkspaceTotals } from '@deepseek-ai/dsh-context-mode/types'

/** Period the page's figures cover. */
export type UsageRange = 'week' | 'month' | 'quarter' | 'all'

const DAY_MS = 86_400_000
const RANGE_DAYS = { week: 7, month: 30, quarter: 90 } as const

/** Totals of one period. */
export interface UsageTotals {
  /** Bytes the model did not receive: the stored results minus the pointers sent instead. */
  readonly kept: number
  readonly original: number
  readonly replaced: number
  /** Absent when any contributing record has no call count. */
  readonly calls: number | undefined
}

/** One bar: a UTC day, or several consecutive days when the period is longer than the bar limit. */
export interface UsageBucket {
  /** First day, `YYYY-MM-DD`. */
  readonly from: string
  /** Last day, `YYYY-MM-DD`; equal to `from` for a single day. */
  readonly to: string
  /** Bytes kept out, or undefined when nothing was recorded on these days. */
  readonly kept: number | undefined
}

function dayOf(time: number): string {
  return new Date(time).toISOString().slice(0, 10)
}

function windowStart(today: string, range: Exclude<UsageRange, 'all'>): string {
  return dayOf(Date.parse(today) - (RANGE_DAYS[range] - 1) * DAY_MS)
}

function daysIn(rows: readonly WorkspaceTotals[], today: string, range: UsageRange) {
  const start = range === 'all' ? '' : windowStart(today, range)
  return rows.flatMap(row => row.days ?? []).filter(day => day.date >= start && day.date <= today)
}

/**
 * Add up a period. All time uses the cumulative totals, which include older records without a date.
 * @param rows - the projects in scope.
 * @param today - the UTC day of the reading, `YYYY-MM-DD`.
 * @param range - the period.
 * @returns the period's totals.
 */
export function usageTotals(rows: readonly WorkspaceTotals[], today: string, range: UsageRange): UsageTotals {
  const parts = range === 'all' ? rows.filter(row => row.updatedAt > 0) : daysIn(rows, today, range)
  let original = 0
  let pointers = 0
  let replaced = 0
  let calls: number | undefined = 0
  for (const part of parts) {
    original += part.originalBytes
    pointers += part.pointerBytes
    replaced += part.replaced
    calls = calls === undefined || part.calls === undefined ? undefined : calls + part.calls
  }
  return { kept: Math.max(0, original - pointers), original, replaced, calls }
}

/**
 * Lay a period out as equal steps ending today.
 * @param rows - the projects in scope.
 * @param today - the UTC day of the reading, `YYYY-MM-DD`.
 * @param range - the period; all time starts at the first recorded day.
 * @param limit - most bars to return; a longer period puts several days in one bar.
 * @returns the bars in date order, or none when all time has no dated record.
 */
export function usageBuckets(rows: readonly WorkspaceTotals[], today: string, range: UsageRange, limit: number): UsageBucket[] {
  const days = daysIn(rows, today, range)
  const start = range === 'all' ? days.reduce((first, day) => day.date < first ? day.date : first, today) : windowStart(today, range)
  if (range === 'all' && days.length === 0) return []
  const end = Date.parse(today)
  const span = Math.round((end - Date.parse(start)) / DAY_MS) + 1
  const size = Math.ceil(span / limit)
  const count = Math.ceil(span / size)
  const kept = new Map<number, number>()
  for (const day of days) {
    const index = count - 1 - Math.floor((end - Date.parse(day.date)) / DAY_MS / size)
    kept.set(index, (kept.get(index) ?? 0) + day.originalBytes - day.pointerBytes)
  }
  return Array.from({ length: count }, (_, index) => {
    const last = end - (count - 1 - index) * size * DAY_MS
    const first = Math.max(Date.parse(start), last - (size - 1) * DAY_MS)
    const value = kept.get(index)
    return { from: dayOf(first), to: dayOf(last), kept: value === undefined ? undefined : Math.max(0, value) }
  })
}

/**
 * Share of the original output the model did not receive.
 * @param totals - the period's totals.
 * @returns percentage with at most one decimal, or undefined when nothing was stored.
 */
export function keptShare(totals: UsageTotals): string | undefined {
  return totals.original === 0 ? undefined : `${Math.round(1000 * totals.kept / totals.original) / 10}%`
}

/**
 * Localized date text for one bar.
 * @param bucket - the bar.
 * @param locale - BCP 47 tag from the dictionary.
 * @returns one day, or the first and last day of a longer bar.
 */
export function bucketLabel(bucket: Pick<UsageBucket, 'from' | 'to'>, locale: string): string {
  const format = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' })
  return bucket.from === bucket.to
    ? format.format(Date.parse(bucket.from))
    : format.formatRange(Date.parse(bucket.from), Date.parse(bucket.to))
}
