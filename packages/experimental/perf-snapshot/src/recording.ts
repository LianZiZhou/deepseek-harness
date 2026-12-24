/** Disk store of the long recording: observations, stalls, and compressed Host CPU profiles, bounded by age and size. */

import { appendFile, mkdir, readdir, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { gunzip, gzip } from 'node:zlib'
import { z } from 'zod'
import { busyMs, type CpuProfile } from './hotspots.ts'
import type { ProfileSegment } from './host-profiler.ts'
import type { ProcessUsage } from './process-table.ts'
import type { Stall, TimelinePoint, TimeRange } from './types.ts'

const gzipAsync = promisify(gzip)
const gunzipAsync = promisify(gunzip)

/** Observations per file; one file is the smallest unit that retention deletes. */
const SAMPLES_FILE_MS = 3_600_000
/** Characters of a command line kept per process; Chromium command lines run to several kilobytes. */
const COMMAND_LENGTH = 200
const RUN = /^run-(\d+)-\d+$/u
const SAMPLES = /^samples-(\d+)\.jsonl$/u
const PROFILE = /^host-(\d+)-(\d+)-(\d+)\.cpuprofile\.gz$/u

const count = z.number()
const pointSchema = z.object({
  at: count, spanMs: count, cpuPercent: count, rssBytes: count, heapBytes: count, hostBusyPercent: count, hostDelayMs: count,
  windowBusyPercent: count.optional(), inputDelayMs: count.optional(),
})
const processSchema = z.object({ pid: count, ppid: count, cpuPercent: count, rssBytes: count, command: z.string() })
const stallSchema = z.object({
  id: z.string(), source: z.enum(['host', 'window']), at: count, durationMs: count,
  scripts: z.array(z.object({ invoker: z.string(), url: z.string(), functionName: z.string(), durationMs: count })),
})
const lineSchema = z.union([
  z.object({ point: pointSchema, processes: z.array(processSchema) }),
  z.object({ stall: stallSchema }),
])
const profileSchema = z.object({
  nodes: z.array(z.object({
    id: count,
    callFrame: z.object({ functionName: z.string(), url: z.string(), lineNumber: count }),
    children: z.array(count).optional(),
  })),
  startTime: count, endTime: count, samples: z.array(count).optional(), timeDeltas: z.array(count).optional(),
})

type RecordingLine = z.infer<typeof lineSchema>

/** One Host CPU profile on disk. */
export interface StoredProfile {
  readonly path: string
  readonly from: number
  readonly to: number
  /** Time the main thread was not idle. */
  readonly busyMs: number
}

/** Where the recording is kept and how much of it. */
export interface RecordingLimits {
  /** Directory holding one subdirectory per Host run. */
  readonly root: string
  readonly retentionMs: number
  readonly maxBytes: number
}

interface StoredFile { readonly path: string; readonly from: number; readonly to: number; readonly bytes: number }

/**
 * Appends to this run's directory and reads every run. Several Hosts can record under the same root: each writes only
 * its own directory, and retention counts them together.
 */
export class RecordingStore {
  readonly #directory: string
  #writes: Promise<void> = Promise.resolve()
  #bytes = 0
  #samplesFrom = Number.NEGATIVE_INFINITY
  #error: string | undefined

  /**
   * @param limits - Location and size.
   * @param startedAt - Start of this run in Unix milliseconds.
   * @param pid - This process.
   */
  constructor(private readonly limits: RecordingLimits, private readonly startedAt: number, pid: number) {
    this.#directory = join(limits.root, `run-${String(startedAt)}-${String(pid)}`)
  }

  /**
   * Bytes used by every run at the latest count, plus what this run wrote since.
   * @returns The size in bytes.
   */
  bytes(): number { return this.#bytes }

  /**
   * Why the latest write failed.
   * @returns The message, or `undefined` once a write succeeds.
   */
  error(): string | undefined { return this.#error }

  /**
   * Queue one observation.
   * @param point - Timeline values.
   * @param processes - The busiest processes.
   */
  appendSample(point: TimelinePoint, processes: readonly ProcessUsage[]): void {
    this.#append(point.at, {
      point, processes: processes.map(row => ({ ...row, command: row.command.slice(0, COMMAND_LENGTH) })),
    })
  }

  /**
   * Queue one stall.
   * @param stall - The stall.
   * @param now - Time of the observation that reported it, which selects the file.
   */
  appendStall(stall: Stall, now: number): void {
    this.#append(now, { stall: { ...stall, scripts: [...stall.scripts] } })
  }

  /**
   * Queue one CPU profile.
   * @param segment - The profile and its period.
   */
  writeProfile(segment: ProfileSegment): void {
    const { from, to, profile } = segment
    const name = `host-${String(from)}-${String(to)}-${String(Math.round(busyMs(profile)))}.cpuprofile.gz`
    this.#enqueue(async () => {
      const content = await gzipAsync(JSON.stringify(profile))
      await writeFile(join(this.#directory, name), content)
      this.#bytes += content.length
      if (this.#bytes > this.limits.maxBytes) await this.#prune(to)
    })
  }

  /**
   * Wait for the queued writes.
   * @returns when everything queued before the call is written or has failed.
   */
  flush(): Promise<void> { return this.#writes }

  /**
   * List the CPU profiles that overlap a period.
   * @param range - The period.
   * @returns Profiles of every run, oldest first.
   */
  async profiles(range: TimeRange): Promise<StoredProfile[]> {
    await this.flush()
    const found: StoredProfile[] = []
    for (const run of await this.#runs()) {
      for (const name of await namesIn(run.path)) {
        const match = PROFILE.exec(name)
        if (match === null) continue
        const [from, to, busy] = [Number(match[1]), Number(match[2]), Number(match[3])]
        if (from <= range.to && to >= range.from) found.push({ path: join(run.path, name), from, to, busyMs: busy })
      }
    }
    return found.sort((left, right) => left.from - right.from)
  }

  /**
   * Read one stored profile.
   * @param stored - An entry of {@link profiles}.
   * @returns The profile, or `undefined` when retention deleted it meanwhile or its content is damaged.
   */
  async readProfile(stored: StoredProfile): Promise<CpuProfile | undefined> {
    try {
      return profileSchema.parse(JSON.parse((await gunzipAsync(await readFile(stored.path))).toString('utf8')))
    }
    catch (_unreadable) {
      // One missing or truncated profile leaves the others of the period usable.
      return undefined
    }
  }

  /**
   * Read what earlier runs recorded. Runs that were still writing after this one started belong to another live Host
   * and are left out; of earlier runs that overlap each other, the later one wins.
   * @returns Observations and stalls, oldest first.
   */
  async earlier(): Promise<{ points: TimelinePoint[]; stalls: Stall[] }> {
    const oldest = Date.now() - this.limits.retentionMs
    let before = this.startedAt
    const points: TimelinePoint[][] = []
    const stalls: Stall[][] = []
    for (const run of (await this.#runs()).filter(entry => entry.path !== this.#directory).reverse()) {
      const files = (await namesIn(run.path)).filter(name => SAMPLES.test(name)).sort()
      const lines: RecordingLine[] = []
      for (const name of files) lines.push(...parseLines(await readText(join(run.path, name))))
      const own = lines.flatMap(line => 'point' in line ? [line.point] : [])
      const last = own.at(-1)
      if (last === undefined || last.at > this.startedAt) continue
      const kept = own.filter(point => point.at >= oldest && point.at < before)
      points.unshift(kept)
      const until = before
      stalls.unshift(lines.flatMap(line => 'stall' in line && line.stall.at >= oldest && line.stall.at < until ? [line.stall] : []))
      before = Math.min(before, own[0]?.at ?? before)
    }
    return { points: points.flat(), stalls: stalls.flat() }
  }

  /**
   * Read the busiest processes of the observation nearest to a time.
   * @param at - Unix milliseconds.
   * @returns The processes, or an empty list when nothing was recorded near that time.
   */
  async processesAt(at: number): Promise<ProcessUsage[]> {
    await this.flush()
    let best: { distance: number; processes: ProcessUsage[] } | undefined
    for (const run of await this.#runs()) {
      const files = (await namesIn(run.path)).flatMap((name) => {
        const match = SAMPLES.exec(name)
        return match === null ? [] : [{ name, from: Number(match[1]) }]
      })
      for (const file of files) {
        if (at < file.from || at > file.from + SAMPLES_FILE_MS) continue
        for (const line of parseLines(await readText(join(run.path, file.name)))) {
          if (!('point' in line)) continue
          const distance = Math.abs(line.point.at - at)
          if (best === undefined || distance < best.distance) best = { distance, processes: line.processes }
        }
      }
    }
    return best?.processes ?? []
  }

  #append(at: number, line: RecordingLine): void {
    const text = `${JSON.stringify(line)}\n`
    const rotated = at - this.#samplesFrom >= SAMPLES_FILE_MS
    if (rotated) this.#samplesFrom = at
    const path = join(this.#directory, `samples-${String(this.#samplesFrom)}.jsonl`)
    this.#enqueue(async () => {
      await appendFile(path, text)
      this.#bytes += Buffer.byteLength(text)
      if (rotated) await this.#prune(at)
    })
  }

  #enqueue(write: () => Promise<void>): void {
    this.#writes = this.#writes.then(async () => {
      try {
        // Retention of another Host can remove this directory while it is empty.
        await mkdir(this.#directory, { recursive: true })
        await write()
        this.#error = undefined
      }
      catch (error) {
        this.#error = error instanceof Error ? error.message : String(error)
      }
    })
  }

  async #runs(): Promise<{ path: string; startedAt: number }[]> {
    return (await namesIn(this.limits.root))
      .flatMap((name) => {
        const match = RUN.exec(name)
        return match === null ? [] : [{ path: join(this.limits.root, name), startedAt: Number(match[1]) }]
      })
      .sort((left, right) => left.startedAt - right.startedAt)
  }

  /** Recount every run, then delete the oldest files beyond the age and size limits. */
  async #prune(now: number): Promise<void> {
    const files: StoredFile[] = []
    const runs = await this.#runs()
    for (const run of runs) {
      for (const name of await namesIn(run.path)) {
        const profile = PROFILE.exec(name)
        const samples = SAMPLES.exec(name)
        const from = Number(profile?.[1] ?? samples?.[1])
        if (Number.isNaN(from)) continue
        const path = join(run.path, name)
        files.push({ path, from, to: profile === null ? from + SAMPLES_FILE_MS : Number(profile[2]), bytes: await sizeOf(path) })
      }
    }
    files.sort((left, right) => left.from - right.from)
    let bytes = files.reduce((sum, file) => sum + file.bytes, 0)
    const current = join(this.#directory, `samples-${String(this.#samplesFrom)}.jsonl`)
    for (const file of files) {
      if (file.to >= now - this.limits.retentionMs && bytes <= this.limits.maxBytes) continue
      if (file.path === current) continue
      await rm(file.path, { force: true })
      bytes -= file.bytes
    }
    this.#bytes = bytes
    for (const run of runs) {
      if (run.path === this.#directory) continue
      try { await rmdir(run.path) }
      catch (_occupied) { /* The run still holds files, or another Host removed it first. */ }
    }
  }
}

/** A missing directory reads as empty: nothing was recorded, or retention removed it. */
async function namesIn(path: string): Promise<string[]> {
  try { return await readdir(path) }
  catch (error) {
    if (isMissing(error)) return []
    throw error
  }
}

async function readText(path: string): Promise<string> {
  try { return await readFile(path, 'utf8') }
  catch (error) {
    if (isMissing(error)) return ''
    throw error
  }
}

async function sizeOf(path: string): Promise<number> {
  try { return (await stat(path)).size }
  catch (error) {
    if (isMissing(error)) return 0
    throw error
  }
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

/** Parse the complete, valid lines; a crash can leave the last one cut off. */
function parseLines(text: string): RecordingLine[] {
  return text.split('\n').flatMap((line) => {
    if (line === '') return []
    try { return [lineSchema.parse(JSON.parse(line))] }
    catch (_damaged) { return [] }
  })
}
