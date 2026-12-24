/**
 * Records the CPU and memory use of the process tree that runs dsh, keeps a long recording on disk for the live
 * performance page, and writes diagnostic snapshots, automatically under sustained load and on request.
 * @module @deepseek-ai/dsh-perf-snapshot
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { CommandDefinitionId, type CommandInvocation, type CommandResult } from '@deepseek-ai/dsh-commands'
import type { CaptureResult } from './capture.ts'
import { PerfSnapshotController } from './host/controller.ts'
import type { UsageSample } from './monitor.ts'
import { createProcessTableReader } from './process-table.ts'
import { formatMiB, PerfSnapshotRecorder } from './recorder.ts'
import { resolve } from './resolve.ts'

export type { PerfSnapshotController } from './host/controller.ts'
export type * from './types.ts'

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
  /**
   * Share of time, 0 to 100, that the Host event loop or a window's main thread is busy, at or above which a sample
   * counts as high. One blocked window uses about one core and stays below `cpuThresholdPercent`.
   */
  readonly busyThresholdPercent: number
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
  /** Whether the long recording is on when the plugin starts. */
  readonly recording: boolean
  /** Age in hours beyond which recorded data is deleted. */
  readonly recordingHours: number
  /** Disk space in MiB beyond which the oldest recorded data is deleted. */
  readonly recordingMaxMiB: number
  /** Length of each Host CPU profile in the recording; 0 records none. */
  readonly recordingProfileMs: number
  /** V8 sampling interval of those profiles, in microseconds. */
  readonly recordingProfileIntervalUs: number
  /** Time between samples while a performance page is open. */
  readonly liveIntervalMs: number
  /** Shortest unresponsive period, in milliseconds, recorded as a stall. */
  readonly stallThresholdMs: number
}

/** Runtime validation for {@link Config}. */
export const Config: z<Partial<Config>, Config> = z.object({
  processTree: z.union(['parent', 'host'] as const).default('parent'),
  sampleIntervalMs: z.natural().min(500).default(5_000),
  historySamples: z.natural().min(1).default(120),
  autoCapture: z.boolean().default(true),
  cpuThresholdPercent: z.natural().min(1).default(200),
  memoryThresholdMiB: z.natural().min(1).default(4_096),
  busyThresholdPercent: z.natural().min(1).max(100).default(70),
  sustainedSamples: z.natural().min(1).default(3),
  cooldownMs: z.natural().default(600_000),
  cpuProfileMs: z.natural().max(60_000).default(5_000),
  autoHeapSnapshot: z.boolean().default(false),
  maxSnapshots: z.natural().min(1).default(20),
  directory: z.string().default(''),
  recording: z.boolean().default(true),
  recordingHours: z.natural().min(1).default(24),
  recordingMaxMiB: z.natural().min(1).default(256),
  recordingProfileMs: z.natural().default(60_000),
  recordingProfileIntervalUs: z.natural().min(100).default(10_000),
  liveIntervalMs: z.natural().min(500).default(1_000),
  stallThresholdMs: z.natural().min(50).default(200),
})

const USAGE = 'Usage: /perf-snapshot [heap]'

/**
 * Render a command result for one capture.
 * @param result - Written snapshot.
 * @param latest - Sample taken at capture time.
 * @returns Human-readable lines.
 */
function describeCapture(result: CaptureResult, latest: UsageSample | undefined): string {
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
 * Start sampling, serve the performance page, and register `/perf-snapshot` when a command registry is mounted.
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
    return () => recorder.stop()
  }, 'perf-snapshot sampler')
  new PerfSnapshotController(ctx, recorder)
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
