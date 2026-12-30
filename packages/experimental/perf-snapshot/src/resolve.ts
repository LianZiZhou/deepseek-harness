/** Turns the validated configuration into the runtime settings of this process. */

import { dshPath } from '@deepseek-ai/dsh-home-paths'
import type { Config } from './index.ts'
import type { TriggerPolicy } from './monitor.ts'
import type { PerfSnapshotSpec } from './recorder.ts'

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
    liveIntervalMs: Math.min(config.liveIntervalMs, config.sampleIntervalMs),
    stallThresholdMs: config.stallThresholdMs,
    recording: {
      enabled: config.recording,
      retentionMs: config.recordingHours * 3_600_000,
      maxBytes: config.recordingMaxMiB * 1024 * 1024,
      profileMs: config.recordingProfileMs,
      profileIntervalUs: config.recordingProfileIntervalUs,
    },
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
    busyThresholdPercent: config.busyThresholdPercent,
    cooldownMs: config.cooldownMs,
  }
}
