/** Rolling usage history of one process tree and the sustained-threshold rule that requests automatic captures. */

import { monitorEventLoopDelay, performance, type EventLoopUtilization, type IntervalHistogram } from 'node:perf_hooks'
import { selectTree, type ProcessTableReader, type ProcessUsage } from './process-table.ts'

/** Host-process runtime counters taken with each sample. */
export interface HostRuntimeSample {
  readonly rssBytes: number
  readonly heapUsedBytes: number
  readonly heapTotalBytes: number
  readonly externalBytes: number
  readonly arrayBuffersBytes: number
  /** Fraction of wall time the Host event loop was busy since the previous sample, 0 to 1. */
  readonly eventLoopUtilization: number
  /** 99th percentile event-loop delay since the previous sample, in milliseconds. */
  readonly eventLoopDelayP99Ms: number
  /** Largest event-loop delay since the previous sample, in milliseconds. */
  readonly eventLoopDelayMaxMs: number
}

/** One observation of the whole tree. */
export interface UsageSample {
  /** ISO 8601 observation time. */
  readonly at: string
  /** Sum of `cpuPercent` over the tree; 100 means one core. */
  readonly treeCpuPercent: number
  /** Sum of resident memory over the tree. */
  readonly treeRssBytes: number
  readonly processCount: number
  readonly host: HostRuntimeSample
  /** The tree's busiest processes by CPU, at most {@link TOP_PROCESS_COUNT}. */
  readonly top: readonly ProcessUsage[]
}

/** Number of processes each sample keeps in `top`. */
export const TOP_PROCESS_COUNT = 5

/** Thresholds that turn sustained load into an automatic capture. */
export interface TriggerPolicy {
  /** Tree CPU, in percent of one core, at or above which a sample counts as high. */
  readonly cpuThresholdPercent: number
  /** Tree resident memory at or above which a sample counts as high. */
  readonly memoryThresholdBytes: number
  /** Consecutive high samples that request a capture. */
  readonly sustainedSamples: number
  /** Minimum time between automatic captures. */
  readonly cooldownMs: number
}

/** Why an automatic capture was requested. */
export type TriggerReason = 'cpu' | 'memory'

/** Counts consecutive high samples and enforces the cooldown between automatic captures. */
export class TriggerState {
  #cpuStreak = 0
  #memoryStreak = 0
  #lastCaptureMs: number | undefined

  /** @param policy - Thresholds, read on every observation so a replaced policy applies to the next sample. */
  constructor(private policy: TriggerPolicy) {}

  /**
   * Replace the thresholds; running streaks are kept.
   * @param policy - New thresholds.
   */
  update(policy: TriggerPolicy): void {
    this.policy = policy
  }

  /**
   * Count one sample.
   * @param sample - Tree totals.
   * @param nowMs - Monotonic or wall time in milliseconds, the same clock as {@link markCaptured}.
   * @returns The reason to capture now, CPU first when both qualify, or `undefined`.
   */
  observe(sample: Pick<UsageSample, 'treeCpuPercent' | 'treeRssBytes'>, nowMs: number): TriggerReason | undefined {
    this.#cpuStreak = sample.treeCpuPercent >= this.policy.cpuThresholdPercent ? this.#cpuStreak + 1 : 0
    this.#memoryStreak = sample.treeRssBytes >= this.policy.memoryThresholdBytes ? this.#memoryStreak + 1 : 0
    if (this.#lastCaptureMs !== undefined && nowMs - this.#lastCaptureMs < this.policy.cooldownMs) return undefined
    if (this.#cpuStreak >= this.policy.sustainedSamples) return 'cpu'
    if (this.#memoryStreak >= this.policy.sustainedSamples) return 'memory'
    return undefined
  }

  /**
   * Start the cooldown and reset both streaks.
   * @param nowMs - Capture time on the clock passed to {@link observe}.
   */
  markCaptured(nowMs: number): void {
    this.#lastCaptureMs = nowMs
    this.#cpuStreak = 0
    this.#memoryStreak = 0
  }
}

/** Samples the process tree and keeps the latest samples. */
export class UsageMonitor {
  readonly #history: UsageSample[] = []
  readonly #delay: IntervalHistogram
  #utilization: EventLoopUtilization
  #lastTree: ProcessUsage[] = []

  /**
   * @param reader - Platform process table.
   * @param rootPid - Root of the sampled tree.
   * @param historySamples - Number of samples kept.
   */
  constructor(
    private readonly reader: ProcessTableReader,
    readonly rootPid: number,
    private historySamples: number,
  ) {
    this.#delay = monitorEventLoopDelay({ resolution: 20 })
    this.#delay.enable()
    this.#utilization = performance.eventLoopUtilization()
  }

  /**
   * Read the kept samples.
   * @returns The kept samples, oldest first.
   */
  history(): readonly UsageSample[] {
    return this.#history
  }

  /**
   * Read the tree observed by the latest sample.
   * @returns Every tree member at the latest sample, busiest first.
   */
  lastTree(): readonly ProcessUsage[] {
    return this.#lastTree
  }

  /**
   * Change how many samples are kept; drops the oldest beyond the new count.
   * @param historySamples - New count.
   */
  resize(historySamples: number): void {
    this.historySamples = historySamples
    this.#trim()
  }

  /**
   * Read the process table once and append one sample.
   * @returns The new sample.
   * @throws when the platform process table cannot be read or does not contain the root process.
   */
  async sample(): Promise<UsageSample> {
    const selected = selectTree(await this.reader.read(), this.rootPid)
    if (selected.length === 0) throw new Error(`perf-snapshot: process ${String(this.rootPid)} is missing from the process table`)
    const tree = selected
      .map(row => ({ ...row, cpuPercent: round(row.cpuPercent) }))
      .sort((left, right) => right.cpuPercent - left.cpuPercent)
    this.#lastTree = tree
    const utilization = performance.eventLoopUtilization(this.#utilization)
    this.#utilization = performance.eventLoopUtilization()
    const memory = process.memoryUsage()
    const sample: UsageSample = {
      at: new Date().toISOString(),
      treeCpuPercent: round(tree.reduce((sum, row) => sum + row.cpuPercent, 0)),
      treeRssBytes: tree.reduce((sum, row) => sum + row.rssBytes, 0),
      processCount: tree.length,
      host: {
        rssBytes: memory.rss,
        heapUsedBytes: memory.heapUsed,
        heapTotalBytes: memory.heapTotal,
        externalBytes: memory.external,
        arrayBuffersBytes: memory.arrayBuffers,
        eventLoopUtilization: Math.round(utilization.utilization * 1_000) / 1_000,
        eventLoopDelayP99Ms: round(this.#delay.percentile(99) / 1e6),
        eventLoopDelayMaxMs: round(this.#delay.max / 1e6),
      },
      top: tree.slice(0, TOP_PROCESS_COUNT),
    }
    this.#delay.reset()
    this.#history.push(sample)
    this.#trim()
    return sample
  }

  /** Stop the event-loop delay histogram. */
  dispose(): void {
    this.#delay.disable()
  }

  #trim(): void {
    if (this.#history.length > this.historySamples) this.#history.splice(0, this.#history.length - this.historySamples)
  }
}

/**
 * Round to one decimal place for readable JSON.
 * @param value - Any finite number.
 * @returns The rounded value.
 */
function round(value: number): number {
  return Math.round(value * 10) / 10
}
