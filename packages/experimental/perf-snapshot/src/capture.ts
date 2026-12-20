/** Writes one snapshot directory: usage history, process tree, Host runtime state, a CPU profile, and an optional heap snapshot. */

import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { Session } from 'node:inspector/promises'
import { arch, cpus, freemem, loadavg, platform, release, totalmem } from 'node:os'
import { join } from 'node:path'
import { getHeapSpaceStatistics, getHeapStatistics, writeHeapSnapshot } from 'node:v8'
import type { ProcessUsage } from './process-table.ts'
import type { UsageSample } from './monitor.ts'

/** What started a capture. */
export type CaptureReason = 'manual' | 'cpu' | 'memory'

/** Inputs of one capture. */
export interface CaptureSpec {
  readonly reason: CaptureReason
  /** Directory that holds every snapshot directory. */
  readonly root: string
  /** Host CPU profile length; 0 skips the profile. */
  readonly cpuProfileMs: number
  /** Whether to write a V8 heap snapshot; this blocks the Host for seconds and needs memory comparable to the heap. */
  readonly heapSnapshot: boolean
  /** Snapshot directories kept after this one is written, oldest removed first. */
  readonly maxSnapshots: number
  readonly rootPid: number
  readonly history: readonly UsageSample[]
  /** Whole tree at the latest sample. */
  readonly processes: readonly ProcessUsage[]
}

/** Outcome of one capture. */
export interface CaptureResult {
  /** Absolute snapshot directory. */
  readonly directory: string
  /** File names written into `directory`. */
  readonly files: readonly string[]
  /** Parts that failed, each `<file>: <message>`; the other files are still written. */
  readonly errors: readonly string[]
}

/** Name prefix shared by every snapshot directory, so retention never touches other entries. */
const DIRECTORY_PREFIX = 'snapshot-'

/**
 * Write one snapshot directory under `spec.root`, then remove the oldest snapshot directories beyond `spec.maxSnapshots`.
 * @param spec - What to capture and where.
 * @param now - Capture time.
 * @returns The written directory, its files, and per-part failures.
 * @throws when the snapshot directory cannot be created.
 */
export async function captureSnapshot(spec: CaptureSpec, now = new Date()): Promise<CaptureResult> {
  const name = `${DIRECTORY_PREFIX}${now.toISOString().replace(/[:.]/gu, '-')}-${spec.reason}`
  const directory = join(spec.root, name)
  await mkdir(directory, { recursive: true })
  const files: string[] = []
  const errors: string[] = []
  const write = async (file: string, produce: () => string | undefined | Promise<string | undefined>): Promise<void> => {
    try {
      const content = await produce()
      if (content !== undefined) await writeFile(join(directory, file), content)
      files.push(file)
    }
    catch (error) {
      errors.push(`${file}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  if (spec.cpuProfileMs > 0) await write('host.cpuprofile', async () => JSON.stringify(await profileHost(spec.cpuProfileMs)))
  await write('history.json', () => `${JSON.stringify(spec.history, null, 2)}\n`)
  await write('processes.json', () => `${JSON.stringify(spec.processes, null, 2)}\n`)
  await write('host.json', () => `${JSON.stringify(describeHost(spec.rootPid), null, 2)}\n`)
  if (spec.heapSnapshot) {
    await write('host.heapsnapshot', () => {
      writeHeapSnapshot(join(directory, 'host.heapsnapshot'))
      return undefined
    })
  }
  await write('summary.json', () => `${JSON.stringify({
    reason: spec.reason,
    capturedAt: now.toISOString(),
    latest: spec.history.at(-1),
    files: [...files, 'summary.json'],
    errors,
  }, null, 2)}\n`)
  await prune(spec.root, spec.maxSnapshots)
  return { directory, files, errors }
}

/**
 * Record a CPU profile of the Host main thread.
 * @param durationMs - Recording length.
 * @returns The V8 `Profiler.Profile` object, loadable by Chrome DevTools' Performance panel.
 */
async function profileHost(durationMs: number): Promise<unknown> {
  const session = new Session()
  session.connect()
  try {
    await session.post('Profiler.enable')
    await session.post('Profiler.start')
    await new Promise(resolve => setTimeout(resolve, durationMs))
    const { profile } = await session.post('Profiler.stop')
    return profile
  }
  finally {
    session.disconnect()
  }
}

/**
 * Collect Host runtime state that the periodic samples omit.
 * @param rootPid - Root of the sampled tree.
 * @returns A JSON-serializable record.
 */
function describeHost(rootPid: number): Record<string, unknown> {
  const resources: Record<string, number> = {}
  for (const kind of process.getActiveResourcesInfo()) resources[kind] = (resources[kind] ?? 0) + 1
  return {
    pid: process.pid,
    ppid: process.ppid,
    treeRootPid: rootPid,
    argv: process.argv,
    execArgv: process.execArgv,
    versions: process.versions,
    uptimeSeconds: process.uptime(),
    memoryUsage: process.memoryUsage(),
    resourceUsage: process.resourceUsage(),
    activeResources: resources,
    heapStatistics: getHeapStatistics(),
    heapSpaces: getHeapSpaceStatistics(),
    system: {
      platform: platform(),
      release: release(),
      arch: arch(),
      cpuCount: cpus().length,
      loadAverage: loadavg(),
      totalMemoryBytes: totalmem(),
      freeMemoryBytes: freemem(),
    },
  }
}

/**
 * Remove the oldest snapshot directories beyond `keep`.
 * @param root - Snapshot root.
 * @param keep - Directories to keep.
 */
async function prune(root: string, keep: number): Promise<void> {
  const names = (await readdir(root, { withFileTypes: true }))
    .filter(entry => entry.isDirectory() && entry.name.startsWith(DIRECTORY_PREFIX))
    .map(entry => entry.name)
    .sort()
  for (const name of names.slice(0, Math.max(0, names.length - keep))) {
    await rm(join(root, name), { recursive: true, force: true })
  }
}
