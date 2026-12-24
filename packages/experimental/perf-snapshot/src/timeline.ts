/** Observations and stalls of the recording kept in memory, and their reduction to what a page can draw. */

import type { Stall, TimelinePoint, TimelineView, TimeRange } from './types.ts'

/**
 * Merge neighbouring observations so that at most `limit` remain. A merged observation keeps the largest value of
 * every field, so a peak stays visible at any zoom, and covers the time of all its parts.
 * @param points - Observations, oldest first.
 * @param limit - Largest number returned.
 * @returns The observations themselves when they fit.
 */
export function reduce(points: readonly TimelinePoint[], limit: number): readonly TimelinePoint[] {
  if (points.length <= limit) return points
  const size = Math.ceil(points.length / limit)
  const reduced: TimelinePoint[] = []
  for (let start = 0; start < points.length; start += size) {
    const group = points.slice(start, start + size)
    reduced.push(group.reduce((left, right) => ({
      at: right.at,
      spanMs: left.spanMs + right.spanMs,
      cpuPercent: Math.max(left.cpuPercent, right.cpuPercent),
      rssBytes: Math.max(left.rssBytes, right.rssBytes),
      heapBytes: Math.max(left.heapBytes, right.heapBytes),
      hostBusyPercent: Math.max(left.hostBusyPercent, right.hostBusyPercent),
      hostDelayMs: Math.max(left.hostDelayMs, right.hostDelayMs),
      windowBusyPercent: larger(left.windowBusyPercent, right.windowBusyPercent),
      inputDelayMs: larger(left.inputDelayMs, right.inputDelayMs),
    })))
  }
  return reduced
}

function larger(left: number | undefined, right: number | undefined): number | undefined {
  if (left === undefined) return right
  return right === undefined ? left : Math.max(left, right)
}

/** Time-ordered observations and stalls no older than the retention time. */
export class Timeline {
  #points: TimelinePoint[] = []
  #stalls: Stall[] = []

  /** @param retentionMs - Age beyond which entries are dropped. */
  constructor(private readonly retentionMs: number) {}

  /**
   * Oldest observation still held.
   * @returns Unix milliseconds of its start, or `undefined` while empty.
   */
  since(): number | undefined {
    const first = this.#points[0]
    return first === undefined ? undefined : first.at - first.spanMs
  }

  /**
   * Append one observation and drop entries older than the retention time.
   * @param point - The newest observation.
   */
  add(point: TimelinePoint): void {
    this.#points.push(point)
    const oldest = point.at - this.retentionMs
    // Dropping in batches keeps the append constant-time on average.
    if ((this.#points[0]?.at ?? oldest) < oldest - this.retentionMs / 20) {
      this.#points = this.#points.filter(entry => entry.at >= oldest)
      this.#stalls = this.#stalls.filter(entry => entry.at >= oldest)
    }
  }

  /**
   * Append one stall.
   * @param stall - A stall of the newest observations.
   */
  addStall(stall: Stall): void {
    this.#stalls.push(stall)
  }

  /**
   * Put entries of earlier runs before the held ones.
   * @param points - Observations older than every held one, oldest first.
   * @param stalls - Stalls of the same period.
   */
  prepend(points: readonly TimelinePoint[], stalls: readonly Stall[]): void {
    this.#points = [...points, ...this.#points]
    this.#stalls = [...stalls, ...this.#stalls]
  }

  /**
   * Read one period.
   * @param range - The period.
   * @param limit - Largest number of observations, and of stalls, returned.
   * @returns Reduced observations and the longest stalls, both oldest first.
   */
  view(range: TimeRange, limit: number): TimelineView {
    return {
      points: reduce(this.#points.filter(point => point.at >= range.from && point.at - point.spanMs <= range.to), limit),
      stalls: this.stalls(range).sort((left, right) => right.durationMs - left.durationMs).slice(0, limit)
        .sort((left, right) => left.at - right.at),
    }
  }

  /**
   * Read every stall that overlaps a period.
   * @param range - The period.
   * @returns A new array, in recording order.
   */
  stalls(range: TimeRange): Stall[] {
    return this.#stalls.filter(stall => stall.at <= range.to && stall.at + stall.durationMs >= range.from)
  }
}
