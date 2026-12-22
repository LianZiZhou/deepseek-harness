/**
 * Hour and day buckets of call counts: the keys they are stored under and the series a management view draws.
 * @module @deepseek-ai/dsh-capability-library/src/usage
 */

import type { StoredUsageDay } from './spec.ts'
import type { CapabilityKind, CapabilityUsage } from './types.ts'

/** Milliseconds of one hour. */
export const HOUR_MS = 3_600_000
/** Milliseconds of one day. */
export const DAY_MS = 86_400_000
/** Hours one listing reports, the current one included. */
export const USAGE_HOURS = 24

/**
 * The UTC calendar day of an instant.
 * @param instant - Unix milliseconds.
 * @returns `YYYY-MM-DD`.
 */
export function dayKey(instant: number): string {
  return new Date(instant).toISOString().slice(0, 10)
}

/**
 * The UTC hour of an instant.
 * @param instant - Unix milliseconds.
 * @returns `YYYY-MM-DDTHH`.
 */
export function hourKey(instant: number): string {
  return new Date(instant).toISOString().slice(0, 13)
}

/**
 * Read hour and day buckets into one series per item.
 * @param now - the instant whose hour and day are the last buckets.
 * @param days - day buckets to report, today included.
 * @param hourly - stored hours by {@link hourKey}.
 * @param daily - stored days by {@link dayKey}.
 * @returns items with at least one call in either series.
 */
export function usageSeries(
  now: number, days: number, hourly: ReadonlyMap<string, StoredUsageDay>, daily: ReadonlyMap<string, StoredUsageDay>,
): CapabilityUsage[] {
  const items = new Map<string, { kind: CapabilityKind; name: string; hours: number[]; days: number[]; lastUsedAt: number }>()
  const read = (stored: ReadonlyMap<string, StoredUsageDay>, series: 'hours' | 'days', size: number, step: number, key: (instant: number) => string): void => {
    for (let at = 0; at < size; at++) {
      const instant = now - (size - 1 - at) * step
      const bucket = key(instant)
      const record = stored.get(bucket)
      if (record === undefined) continue
      const start = Date.parse(series === 'hours' ? `${bucket}:00:00Z` : bucket)
      for (const kind of ['skill', 'mcp'] as const) {
        for (const [name, calls] of Object.entries(record[kind === 'skill' ? 'skills' : 'mcp'])) {
          if (calls === 0) continue
          const id = `${kind}:${name}`
          const item = items.get(id) ?? { kind, name, hours: zeros(USAGE_HOURS), days: zeros(days), lastUsedAt: 0 }
          items.set(id, item)
          item[series][at] = calls
          item.lastUsedAt = Math.max(item.lastUsedAt, start)
        }
      }
    }
  }
  read(daily, 'days', days, DAY_MS, dayKey)
  read(hourly, 'hours', USAGE_HOURS, HOUR_MS, hourKey)
  return [...items.values()]
}

function zeros(size: number): number[] {
  return Array.from({ length: size }, () => 0)
}
