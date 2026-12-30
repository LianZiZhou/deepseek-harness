/** Rolling usage history of one process tree and the sustained-threshold rule that requests automatic captures. */

import { monitorEventLoopDelay, performance, type IntervalHistogram } from 'node:perf_hooks'
import { selectTree, type ProcessTableReader, type ProcessUsage } from './process-table.ts'

/** Host-process runtime counters taken with each sample. */
export interface HostRuntimeSample {
  readonly rssBytes: number
  readonly heapUsedBytes: number
  readonly heapTotalBytes: number
  readonly externalBytes: number
  readonly arrayBuffersBytes: number
  /**
   * Fraction of wall time the Host main thread was busy since the previous sample, 0 to 1: its CPU time, or the longest
   * delay when a synchronous call waited longer than that. `performance.eventLoopUtilization()` is not used, because a
   * running CPU profile interrupts the idle wait on Linux and makes it report about half of the idle time as busy.
   */
  readonly eventLoopUtilization: number
  /** 99th percentile event-loop delay since the previous sample, in milliseconds. */
  readonly eventLoopDelayP99Ms: number
  /** Longest time the event loop was blocked since the previous sample, in milliseconds, without system sleep. */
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

/** One period in which the Host event loop could not run anything else. */
export interface LoopDelay {
  /** Start in Unix milliseconds. */
  readonly at: number
  readonly durationMs: number
}

/** Time between event-loop checks. */
const CHECK_INTERVAL_MS = 20
/** Shorter delays are not listed one by one. */
const LISTED_DELAY_MS = 50
/** A longer delay without CPU time is the system sleeping; a shorter one is a synchronous call that waited. */
const LONGEST_WAIT_MS = 30_000

/**
 * Finds the periods in which the event loop was blocked. `monitorEventLoopDelay()` misses a period that begins right
 * after its histogram was reset, and it does not tell when a delay happened.
 */
class DelayWatch {
  readonly #timer: NodeJS.Timeout
  #checkedAt = performance.now()
  #cpu = process.threadCpuUsage()
  #longestMs = 0
  #delays: LoopDelay[] = []

  constructor() {
    this.#timer = setInterval(() => { this.#check() }, CHECK_INTERVAL_MS)
    this.#timer.unref()
  }

  /**
   * End the current observation period and start the next one.
   * @returns The CPU time of the thread, the longest delay, and the delays worth listing.
   */
  take(): { readonly cpuMs: number; readonly longestMs: number; readonly delays: readonly LoopDelay[] } {
    // A delay that just ended may still wait for its timer.
    this.#check()
    const taken = { cpuMs: this.#cpuMs(), longestMs: this.#longestMs, delays: this.#delays }
    this.#cpu = process.threadCpuUsage()
    this.#longestMs = 0
    this.#delays = []
    return taken
  }

  dispose(): void {
    clearInterval(this.#timer)
  }

  #check(): void {
    const now = performance.now()
    const durationMs = now - this.#checkedAt - CHECK_INTERVAL_MS
    this.#checkedAt = now
    if (durationMs <= this.#longestMs && durationMs < LISTED_DELAY_MS) return
    if (durationMs > LONGEST_WAIT_MS && this.#cpuMs() < durationMs / 2) return
    this.#longestMs = Math.max(this.#longestMs, durationMs)
    if (durationMs >= LISTED_DELAY_MS) this.#delays.push({ at: Math.round(Date.now() - durationMs), durationMs: Math.round(durationMs) })
  }

  #cpuMs(): number {
    const { user, system } = process.threadCpuUsage(this.#cpu)
    return (user + system) / 1_000
  }
}

/** Thresholds that turn sustained load into an automatic capture. */
export interface TriggerPolicy {
  /** Tree CPU, in percent of one core, at or above which a sample counts as high. */
  readonly cpuThresholdPercent: number
  /** Tree resident memory at or above which a sample counts as high. */
  readonly memoryThresholdBytes: number
  /** Consecutive high samples that request a capture. */
  readonly sustainedSamples: number
  /** Share of time the Host event loop or a window's main thread was busy, 0 to 100, at or above which a sample counts as high. */
  readonly busyThresholdPercent: number
  /** Minimum time between automatic captures. */
  readonly cooldownMs: number
}

/** Why an automatic capture was requested. */
export type TriggerReason = 'cpu' | 'memory' | 'busy'

/** The load of one sampling interval that the thresholds judge. */
export interface LoadSample {
  readonly treeCpuPercent: number
  readonly treeRssBytes: number
  /** The busier of the Host event loop and the window main threads, 0 to 100. */
  readonly busyPercent: number
}

/** Counts consecutive high samples and enforces the cooldown between automatic captures. */
export class TriggerState {
  #cpuStreak = 0
  #memoryStreak = 0
  #busyStreak = 0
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
   * @param sample - Load of one sampling interval.
   * @param nowMs - Monotonic or wall time in milliseconds, the same clock as {@link markCaptured}.
   * @returns The reason to capture now, CPU first and memory last when several qualify, or `undefined`.
   */
  observe(sample: LoadSample, nowMs: number): TriggerReason | undefined {
    this.#cpuStreak = sample.treeCpuPercent >= this.policy.cpuThresholdPercent ? this.#cpuStreak + 1 : 0
    this.#memoryStreak = sample.treeRssBytes >= this.policy.memoryThresholdBytes ? this.#memoryStreak + 1 : 0
    this.#busyStreak = sample.busyPercent >= this.policy.busyThresholdPercent ? this.#busyStreak + 1 : 0
    if (this.#lastCaptureMs !== undefined && nowMs - this.#lastCaptureMs < this.policy.cooldownMs) return undefined
    if (this.#cpuStreak >= this.policy.sustainedSamples) return 'cpu'
    if (this.#busyStreak >= this.policy.sustainedSamples) return 'busy'
    if (this.#memoryStreak >= this.policy.sustainedSamples) return 'memory'
    return undefined
  }

  /**
   * Start the cooldown and reset every streak.
   * @param nowMs - Capture time on the clock passed to {@link observe}.
   */
  markCaptured(nowMs: number): void {
    this.#lastCaptureMs = nowMs
    this.#cpuStreak = 0
    this.#memoryStreak = 0
    this.#busyStreak = 0
  }
}

/** Samples the process tree and keeps the latest samples. */
export class UsageMonitor {
  readonly #history: UsageSample[] = []
  readonly #delay: IntervalHistogram
  readonly #watch = new DelayWatch()
  #delays: readonly LoopDelay[] = []
  #sampledAt = performance.now()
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
    this.#delay = monitorEventLoopDelay({ resolution: CHECK_INTERVAL_MS })
    this.#delay.enable()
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
    const known = new Map(this.#lastTree.map(({ command }) => [command, command]))
    const tree = selected
      .map(row => ({ ...row, cpuPercent: round(row.cpuPercent), command: known.get(row.command) ?? detached(row.command) }))
      .sort((left, right) => right.cpuPercent - left.cpuPercent)
    this.#lastTree = tree
    const now = performance.now()
    const { cpuMs, longestMs, delays } = this.#watch.take()
    this.#delays = delays
    const busyMs = Math.max(cpuMs, longestMs)
    const eventLoopUtilization = Math.round(Math.min(1, busyMs / Math.max(1, now - this.#sampledAt)) * 1_000) / 1_000
    this.#sampledAt = now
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
        eventLoopUtilization,
        eventLoopDelayP99Ms: round(this.#delay.percentile(99) / 1e6),
        eventLoopDelayMaxMs: round(longestMs),
      },
      top: tree.slice(0, TOP_PROCESS_COUNT),
    }
    this.#delay.reset()
    this.#history.push(sample)
    this.#trim()
    return sample
  }

  /**
   * Read the periods in which the event loop was blocked before the latest sample.
   * @returns Delays of at least 50 ms since the sample before it, oldest first.
   */
  delays(): readonly LoopDelay[] {
    return this.#delays
  }

  /** Stop measuring the event loop. */
  dispose(): void {
    this.#watch.dispose()
    this.#delay.disable()
  }

  #trim(): void {
    if (this.#history.length > this.historySamples) this.#history.splice(0, this.#history.length - this.historySamples)
  }
}

/**
 * Copy a string out of the text it was cut from. V8 represents a substring as a reference to the whole text, so a kept
 * command line would keep the complete process table of its sample in memory.
 * @param text - A string of well-formed Unicode.
 * @returns An equal string with its own characters.
 */
function detached(text: string): string {
  return Buffer.from(text).toString()
}

/**
 * Round to one decimal place for readable JSON.
 * @param value - Any finite number.
 * @returns The rounded value.
 */
function round(value: number): number {
  return Math.round(value * 10) / 10
}
