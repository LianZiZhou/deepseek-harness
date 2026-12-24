/**
 * Records the CPU and memory use of the process tree that runs dsh and writes diagnostic snapshots, automatically under
 * sustained load and on the `/perf-snapshot` command.
 * @module @deepseek-ai/dsh-perf-snapshot
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { CommandDefinitionId, type CommandInvocation, type CommandResult } from '@deepseek-ai/dsh-commands'
import { dshPath } from '@deepseek-ai/dsh-home-paths'
import { captureSnapshot, type CaptureReason, type CaptureResult, type CaptureSpec } from './capture.ts'
import { TriggerState, UsageMonitor, type TriggerPolicy, type UsageSample } from './monitor.ts'
import { createProcessTableReader, type ProcessTableReader } from './process-table.ts'

export { captureSnapshot, type CaptureReason, type CaptureResult, type CaptureSpec } from './capture.ts'
export { TriggerState, UsageMonitor, TOP_PROCESS_COUNT, type HostRuntimeSample, type TriggerPolicy, type TriggerReason, type UsageSample } from './monitor.ts'
export {
  createProcessTableReader,
  LinuxProcessTableReader,
  parseLinuxProcStat,
  parsePsOutput,
  PsProcessTableReader,
  selectTree,
  type LinuxProcStat,
  type LinuxUnits,
  type ProcessRow,
  type ProcessTableReader,
  type ProcessUsage,
} from './process-table.ts'
export {
  loadWindowsProcessApi,
  WindowsProcessTableReader,
  type WindowsProcessApi,
  type WindowsProcessEntry,
  type WindowsProcessUsage,
} from './windows-process-table.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /**
     * Records a CPU profile of the Desktop main window's renderer for the given number of milliseconds and resolves to
     * a V8 `Profiler.Profile`. Only the Desktop Host provides it, and it repeats this declaration because it may not
     * depend on an experimental package.
     */
    desktopRendererProfiler: (durationMs: number) => Promise<unknown>
  }
}

export const name = 'perf-snapshot'

/** Which process tree the samples cover. */
export type ProcessTreeRoot = 'parent' | 'host'

/** Plugin configuration. */
export interface Config {
  /**
   * `parent` samples the Host's parent and all its descendants, which on Desktop is the whole application;
   * `host` samples the Host and its descendants.
   */
  readonly processTree: ProcessTreeRoot
  /** 两次进程树采样之间的间隔，单位为毫秒。 */
  readonly sampleIntervalMs: number
  /** Samples kept and written to `history.json`. */
  readonly historySamples: number
  /** Whether sustained load writes a snapshot without a command. */
  readonly autoCapture: boolean
  /** Tree CPU in percent of one core at or above which a sample counts as high. */
  readonly cpuThresholdPercent: number
  /** Tree resident memory in MiB at or above which a sample counts as high. */
  readonly memoryThresholdMiB: number
  /** Consecutive high samples that write an automatic snapshot. */
  readonly sustainedSamples: number
  /** Minimum time between automatic snapshots. */
  readonly cooldownMs: number
  /** Length of the Host and Desktop renderer CPU profiles in each snapshot; 0 records none. */
  readonly cpuProfileMs: number
  /** Whether automatic snapshots include a Host heap snapshot. */
  readonly autoHeapSnapshot: boolean
  /** Snapshot directories kept; older ones are deleted. */
  readonly maxSnapshots: number
  /** Snapshot root; empty uses `state/perf-snapshot` under the Harness home. */
  readonly directory: string
}

/** Runtime validation for {@link Config}. */
export const Config: z<Partial<Config>, Config> = z.object({
  processTree: z.union(['parent', 'host'] as const).default('parent'),
  sampleIntervalMs: z.natural().min(500).default(5_000),
  historySamples: z.natural().min(1).default(120),
  autoCapture: z.boolean().default(true),
  cpuThresholdPercent: z.natural().min(1).default(200),
  memoryThresholdMiB: z.natural().min(1).default(4_096),
  sustainedSamples: z.natural().min(1).default(3),
  cooldownMs: z.natural().default(600_000),
  cpuProfileMs: z.natural().max(60_000).default(5_000),
  autoHeapSnapshot: z.boolean().default(false),
  maxSnapshots: z.natural().min(1).default(20),
  directory: z.string().default(''),
})

/** Resolved runtime settings. */
export interface PerfSnapshotSpec {
  readonly rootPid: number
  readonly root: string
  readonly sampleIntervalMs: number
  readonly historySamples: number
  /** Automatic-capture thresholds, or `undefined` when `autoCapture` is off. */
  readonly trigger: TriggerPolicy | undefined
  readonly cpuProfileMs: number
  readonly autoHeapSnapshot: boolean
  readonly maxSnapshots: number
}

/**
 * Resolve the configuration against this process.
 * @param config - Validated configuration.
 * @param host - The Host's own and parent PIDs.
 * @returns The runtime settings.
 */
export function resolve(config: Config, host: { pid: number; ppid: number } = process): PerfSnapshotSpec {
  // A parent of PID 0 or 1 is the system itself (the Host was orphaned or started by init), so the tree stops at the Host.
  const rootPid = config.processTree === 'parent' && host.ppid > 1 ? host.ppid : host.pid
  return {
    rootPid,
    root: config.directory === '' ? dshPath('state', 'perf-snapshot') : config.directory,
    sampleIntervalMs: config.sampleIntervalMs,
    historySamples: config.historySamples,
    trigger: config.autoCapture ? triggerPolicy(config) : undefined,
    cpuProfileMs: config.cpuProfileMs,
    autoHeapSnapshot: config.autoHeapSnapshot,
    maxSnapshots: config.maxSnapshots,
  }
}

/**
 * Convert the threshold fields to a trigger policy.
 * @param config - Validated configuration.
 * @returns The automatic-capture thresholds.
 */
function triggerPolicy(config: Config): TriggerPolicy {
  return {
    cpuThresholdPercent: config.cpuThresholdPercent,
    memoryThresholdBytes: config.memoryThresholdMiB * 1024 * 1024,
    sustainedSamples: config.sustainedSamples,
    cooldownMs: config.cooldownMs,
  }
}

const USAGE = 'Usage: /perf-snapshot [heap]'

/** Sampling loop, automatic trigger, and capture serialization for one plugin instance. */
export class PerfSnapshotRecorder {
  readonly #monitor: UsageMonitor
  readonly #trigger: TriggerState | undefined
  #capturing: Promise<CaptureResult> | undefined
  #timer: NodeJS.Timeout | undefined
  #stopped = false

  /**
   * @param spec - Resolved settings.
   * @param reader - Platform process table.
   * @param log - Receives automatic-capture results and sampling failures.
   * @param rendererProfiler - Looks up the Desktop renderer profiler at capture time; `undefined` outside Desktop.
   */
  constructor(
    readonly spec: PerfSnapshotSpec,
    reader: ProcessTableReader,
    private readonly log: { info(message: string): void; warn(message: string, error?: unknown): void },
    private readonly rendererProfiler: () => CaptureSpec['profileRenderer'] = () => undefined,
  ) {
    this.#monitor = new UsageMonitor(reader, spec.rootPid, spec.historySamples)
    this.#trigger = spec.trigger === undefined ? undefined : new TriggerState(spec.trigger)
  }

  /** Start sampling; the first sample runs immediately so CPU deltas are ready one interval later. */
  start(): void {
    void this.#tick()
  }

  /** Stop sampling; a capture in progress still finishes and writes its files. */
  stop(): void {
    this.#stopped = true
    if (this.#timer !== undefined) clearTimeout(this.#timer)
    this.#monitor.dispose()
  }

  /**
   * Read the kept samples.
   * @returns The kept samples, oldest first.
   */
  history(): readonly UsageSample[] {
    return this.#monitor.history()
  }

  /**
   * Take a fresh sample and write one snapshot.
   * @param reason - What requested it.
   * @param heapSnapshot - Whether to include a Host heap snapshot.
   * @returns The written snapshot, or `undefined` when another capture is still running. A process table that cannot
   * be read is listed in the snapshot's errors, and the other files are still written.
   */
  async capture(reason: CaptureReason, heapSnapshot: boolean): Promise<CaptureResult | undefined> {
    if (this.#capturing !== undefined) return undefined
    const running = (async () => {
      const errors: string[] = []
      try { await this.#monitor.sample() }
      catch (error) { errors.push(`process table: ${error instanceof Error ? error.message : String(error)}`) }
      return captureSnapshot({
        reason,
        root: this.spec.root,
        cpuProfileMs: this.spec.cpuProfileMs,
        heapSnapshot,
        maxSnapshots: this.spec.maxSnapshots,
        rootPid: this.spec.rootPid,
        history: [...this.#monitor.history()],
        processes: this.#monitor.lastTree(),
        profileRenderer: this.rendererProfiler(),
        errors,
      })
    })()
    this.#capturing = running
    try { return await running }
    finally { this.#capturing = undefined }
  }

  async #tick(): Promise<void> {
    if (this.#stopped) return
    try {
      const sample = await this.#monitor.sample()
      const trigger = this.#trigger
      const reason = trigger?.observe(sample, performance.now())
      if (trigger !== undefined && reason !== undefined && this.#capturing === undefined) {
        trigger.markCaptured(performance.now())
        void this.#autoCapture(reason, sample)
      }
    }
    catch (error) {
      this.log.warn('perf-snapshot: sampling the process table failed', error)
    }
    this.#schedule()
  }

  /** Schedule the next sample unless {@link stop} ran while the previous one was in progress. */
  #schedule(): void {
    if (this.#stopped) return
    this.#timer = setTimeout(() => { void this.#tick() }, this.spec.sampleIntervalMs)
  }

  async #autoCapture(reason: CaptureReason, sample: UsageSample): Promise<void> {
    try {
      const result = await this.capture(reason, this.spec.autoHeapSnapshot)
      if (result === undefined) return
      this.log.info(`perf-snapshot: ${reason} stayed high (tree CPU ${String(sample.treeCpuPercent)}%, RSS ${formatMiB(sample.treeRssBytes)}); wrote ${result.directory}`)
      for (const failure of result.errors) this.log.warn(`perf-snapshot: ${failure}`)
    }
    catch (error) {
      this.log.warn('perf-snapshot: automatic snapshot failed', error)
    }
  }
}

/**
 * Format bytes as MiB.
 * @param bytes - Byte count.
 * @returns For example `1536 MiB`.
 */
function formatMiB(bytes: number): string {
  return `${String(Math.round(bytes / 1024 / 1024))} MiB`
}

/**
 * Render a command result for one capture.
 * @param result - Written snapshot.
 * @param latest - Sample taken at capture time.
 * @returns Human-readable lines.
 */
export function describeCapture(result: CaptureResult, latest: UsageSample | undefined): string {
  const lines = [`Wrote ${result.directory}`, `Files: ${result.files.join(', ')}`]
  if (latest !== undefined) {
    lines.push(`Tree: ${String(latest.processCount)} processes, CPU ${String(latest.treeCpuPercent)}%, RSS ${formatMiB(latest.treeRssBytes)}`)
    lines.push(`Host: heap ${formatMiB(latest.host.heapUsedBytes)} / ${formatMiB(latest.host.heapTotalBytes)}, event loop busy ${String(Math.round(latest.host.eventLoopUtilization * 100))}%, delay p99 ${String(latest.host.eventLoopDelayP99Ms)} ms`)
    for (const row of latest.top) lines.push(`  ${String(row.pid)}  ${String(row.cpuPercent)}%  ${formatMiB(row.rssBytes)}  ${row.command.slice(0, 120)}`)
  }
  for (const failure of result.errors) lines.push(`Failed: ${failure}`)
  return lines.join('\n')
}

/**
 * Start sampling and register `/perf-snapshot` when a command registry is mounted.
 * @param ctx - Host plugin context.
 * @param config - Validated configuration.
 */
export function apply(ctx: Context, config: Config): void {
  const recorder = new PerfSnapshotRecorder(resolve(config), createProcessTableReader(process.platform), {
    info: (message) => { ctx.logger.info(message) },
    warn: (message, error) => { ctx.logger.warn(message, error) },
  }, () => ctx.get('desktopRendererProfiler'))
  ctx.effect(() => {
    recorder.start()
    return () => { recorder.stop() }
  }, 'perf-snapshot sampler')
  ctx.inject(['commands'], (child) => {
    child.effect(() => child.commands.register({
      definitionId: CommandDefinitionId('@deepseek-ai/dsh-perf-snapshot'),
      name: 'perf-snapshot',
      description: 'Write a CPU and memory snapshot of the running app for later diagnosis',
      handler: invocation => runCommand(recorder, invocation),
    }), 'perf-snapshot command')
  })
}

/**
 * Handle `/perf-snapshot [heap]`.
 * @param recorder - The running recorder.
 * @param invocation - Dispatched command line.
 * @returns The snapshot location and a usage summary, or the reason none was written.
 */
async function runCommand(recorder: PerfSnapshotRecorder, invocation: CommandInvocation): Promise<CommandResult> {
  const argument = invocation.rawInput.trim()
  if (argument !== '' && argument !== 'heap') return { kind: 'error', text: USAGE }
  const result = await recorder.capture('manual', argument === 'heap')
  if (result === undefined) return { kind: 'error', text: 'Another snapshot is still being written; try again in a few seconds.' }
  return { kind: 'success', text: describeCapture(result, recorder.history().at(-1)) }
}
