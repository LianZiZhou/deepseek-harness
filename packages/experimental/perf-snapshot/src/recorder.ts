/** Sampling loop, long recording, stall detection, automatic trigger, and capture serialization of one plugin instance. */

import { captureSnapshot, listSnapshots, type CaptureReason, type CaptureResult, type CaptureSpec, type RecordingExcerpt } from './capture.ts'
import { HostProfiler } from './host-profiler.ts'
import { HotspotAccumulator } from './hotspots.ts'
import { TriggerState, UsageMonitor, type LoadSample, type TriggerPolicy, type UsageSample } from './monitor.ts'
import type { ProcessTableReader, ProcessUsage } from './process-table.ts'
import { RecordingStore, type StoredProfile } from './recording.ts'
import { Timeline } from './timeline.ts'
import type {
  HotspotView, PerfFrame, RecordingStatus, SnapshotRow, Stall, TimelinePoint, TimelineView, TimeRange, WindowReport, WindowReportReply,
  WindowScript,
} from './types.ts'
import { join } from 'node:path'

/** Settings of the long recording. */
export interface RecordingSpec {
  /** Whether it is on when the recorder starts. */
  readonly enabled: boolean
  readonly retentionMs: number
  readonly maxBytes: number
  /** Length of each Host CPU profile; 0 records none. */
  readonly profileMs: number
  readonly profileIntervalUs: number
}

/** Resolved runtime settings. */
export interface PerfSnapshotSpec {
  readonly rootPid: number
  readonly root: string
  readonly sampleIntervalMs: number
  /** Time between samples while a page watches; at most `sampleIntervalMs`. */
  readonly liveIntervalMs: number
  readonly historySamples: number
  /** Automatic-capture thresholds, or `undefined` when `autoCapture` is off. */
  readonly trigger: TriggerPolicy | undefined
  readonly cpuProfileMs: number
  readonly autoHeapSnapshot: boolean
  readonly maxSnapshots: number
  readonly stallThresholdMs: number
  readonly recording: RecordingSpec
}

/** Observations an opening frame carries, which fills the page's live view. */
const OPENING_MS = 600_000
/** Observations a reply holds at most; more than the page has pixels to draw. */
const VIEW_POINTS = 600
/** Profiles one hot-function request reads, the busiest first; each blocks the Host for a few milliseconds while it is parsed. */
const HOTSPOT_PROFILES = 60
const HOT_FUNCTIONS = 60
/** Processes a live frame lists. */
const LIVE_PROCESSES = 40
/** Frames kept for a watcher that reads slowly; older ones are dropped, and the page fills the gap from the timeline. */
const WATCHER_BACKLOG = 120

interface Watcher {
  readonly frames: PerfFrame[]
  wake: () => void
}

interface WindowLoad {
  readonly receivedAt: number
  readonly spanMs: number
  readonly busyPercent: number
  readonly inputDelayMs: number
}

/** Averages the samples of one configured interval, so faster live sampling does not shorten the trigger's reaction time. */
class LoadAverage {
  #spanMs = 0
  #cpu = 0
  #busy = 0

  /**
   * Add one observation.
   * @returns The average once the observations cover `intervalMs`, which also starts the next average.
   */
  add(point: TimelinePoint, intervalMs: number): LoadSample | undefined {
    this.#spanMs += point.spanMs
    this.#cpu += point.cpuPercent * point.spanMs
    this.#busy += Math.max(point.hostBusyPercent, point.windowBusyPercent ?? 0) * point.spanMs
    // A timer can fire slightly early, which must not push the average to the next observation.
    if (this.#spanMs < intervalMs * 0.95) return undefined
    const load = { treeCpuPercent: this.#cpu / this.#spanMs, treeRssBytes: point.rssBytes, busyPercent: this.#busy / this.#spanMs }
    this.#spanMs = this.#cpu = this.#busy = 0
    return load
  }
}

/** Runs from {@link start} until {@link stop}. */
export class PerfSnapshotRecorder {
  readonly #monitor: UsageMonitor
  readonly #trigger: TriggerState | undefined
  readonly #average = new LoadAverage()
  readonly #startedAt = Date.now()
  readonly #timeline: Timeline
  readonly #store: RecordingStore
  readonly #watchers = new Set<Watcher>()
  #windows: WindowLoad[] = []
  #profiler: HostProfiler | undefined
  #profileStartedAt = 0
  #recording = false
  #earlier: Promise<void> | undefined
  #observing: Promise<UsageSample> | undefined
  #observedAt = performance.now()
  #pendingReason: Exclude<CaptureReason, 'range' | 'manual'> | undefined
  #loggedError: string | undefined
  #stalls = 0
  #capturing: Promise<CaptureResult> | undefined
  #timer: NodeJS.Timeout | undefined
  #stopped = false

  /**
   * @param spec - Resolved settings.
   * @param reader - Platform process table.
   * @param log - Receives automatic-capture results, sampling failures, and recording failures.
   * @param rendererProfiler - Looks up the Desktop renderer profiler at capture time; `undefined` outside Desktop.
   */
  constructor(
    readonly spec: PerfSnapshotSpec,
    reader: ProcessTableReader,
    private readonly log: { info(message: string): void; warn(message: string, error?: unknown): void },
    private readonly rendererProfiler: () => CaptureSpec['profileRenderer'] = () => undefined,
  ) {
    const { sampleIntervalMs, liveIntervalMs, historySamples, recording } = spec
    this.#monitor = new UsageMonitor(reader, spec.rootPid, Math.ceil(historySamples * sampleIntervalMs / liveIntervalMs))
    this.#trigger = spec.trigger === undefined ? undefined : new TriggerState(spec.trigger)
    this.#timeline = new Timeline(recording.retentionMs)
    this.#store = new RecordingStore({
      root: join(spec.root, 'recording'), retentionMs: recording.retentionMs, maxBytes: recording.maxBytes,
    }, this.#startedAt, process.pid)
  }

  /** Start sampling; the first sample runs immediately so CPU deltas are ready one interval later. */
  start(): void {
    this.setRecording(this.spec.recording.enabled)
    void this.#tick()
  }

  /**
   * Stop sampling and end every watch; a capture in progress still finishes and writes its files.
   * @returns when the recording is on disk.
   */
  async stop(): Promise<void> {
    this.#stopped = true
    if (this.#timer !== undefined) clearTimeout(this.#timer)
    this.setRecording(false)
    this.#monitor.dispose()
    for (const watcher of this.#watchers) watcher.wake()
    await this.#store.flush()
  }

  /**
   * Read the samples of the last `historySamples` intervals.
   * @returns The kept samples, oldest first.
   */
  history(): readonly UsageSample[] {
    const oldest = Date.now() - this.spec.historySamples * this.spec.sampleIntervalMs
    const samples = this.#monitor.history()
    const recent = samples.filter(sample => Date.parse(sample.at) >= oldest)
    return recent.length > 0 ? recent : samples.slice(-1)
  }

  /**
   * Describe the long recording.
   * @returns The current state.
   */
  status(): RecordingStatus {
    return {
      recording: this.#recording,
      since: this.#timeline.since() ?? this.#startedAt,
      bytes: this.#store.bytes(),
      retentionHours: this.spec.recording.retentionMs / 3_600_000,
      error: this.#store.error(),
    }
  }

  /**
   * Turn writing to disk and Host CPU profiling on or off until the plugin restarts. Sampling continues either way.
   * @param enabled - Whether to record.
   * @returns The new state.
   */
  setRecording(enabled: boolean): RecordingStatus {
    if (enabled === this.#recording) return this.status()
    this.#recording = enabled
    if (enabled) this.#startProfiler()
    else this.#stopProfiler()
    return this.status()
  }

  /**
   * Follow the recorder live; watching shortens the sampling interval to `liveIntervalMs`.
   * @param signal - Ends the watch.
   * @returns The opening frame, then one frame per observation and per stall.
   */
  async *watch(signal: AbortSignal): AsyncGenerator<PerfFrame> {
    const watcher: Watcher = { frames: [], wake: () => {} }
    const wake = (): void => { watcher.wake() }
    this.#watchers.add(watcher)
    signal.addEventListener('abort', wake)
    // The pending timer still has the longer interval.
    if (this.#watchers.size === 1 && this.#timer !== undefined) this.#schedule()
    try {
      await this.#loadEarlier()
      // The opening frame holds everything observed so far.
      watcher.frames.length = 0
      const now = Date.now()
      const { points, stalls } = this.#timeline.view({ from: now - OPENING_MS, to: now }, VIEW_POINTS)
      yield { type: 'opening', status: this.status(), points, stalls, processes: this.#processes(), hostPid: process.pid }
      while (!signal.aborted && !this.#stopped) {
        const frame = watcher.frames.shift()
        if (frame !== undefined) { yield frame; continue }
        await new Promise<void>((resolve) => { watcher.wake = resolve })
      }
    }
    finally {
      signal.removeEventListener('abort', wake)
      this.#watchers.delete(watcher)
    }
  }

  /**
   * Read the recording of one period, including earlier runs.
   * @param range - The period.
   * @returns Observations reduced to a drawable number, and the longest stalls.
   */
  async timeline(range: TimeRange): Promise<TimelineView> {
    await this.#loadEarlier()
    return this.#timeline.view(range, VIEW_POINTS)
  }

  /**
   * Read when the recording begins, including earlier runs.
   * @returns The recording's state once earlier runs are loaded.
   */
  async fullStatus(): Promise<RecordingStatus> {
    await this.#loadEarlier()
    return this.status()
  }

  /**
   * Find what kept the Host and the windows busy during one period.
   * @param range - The period.
   * @param signal - Stops reading further profiles.
   * @returns Host functions from the recorded CPU profiles, and scripts of the windows' long frames.
   */
  async hotspots(range: TimeRange, signal: AbortSignal): Promise<HotspotView> {
    await this.#loadEarlier()
    const profiles = await this.#profiles(range)
    const read = [...profiles].sort((left, right) => right.busyMs - left.busyMs).slice(0, HOTSPOT_PROFILES)
    const merged = new HotspotAccumulator(range.from, range.to)
    for (const stored of read) {
      signal.throwIfAborted()
      const profile = await this.#store.readProfile(stored)
      if (profile !== undefined) merged.add({ from: stored.from, profile })
    }
    const { functions, busyMs, coveredMs } = merged.result(HOT_FUNCTIONS)
    return {
      host: functions, hostBusyMs: busyMs, profiledMs: coveredMs, partial: read.length < profiles.length,
      window: mergeScripts(this.#timeline.stalls(range)),
    }
  }

  /**
   * Read the busiest processes at one time.
   * @param at - Unix milliseconds.
   * @returns The processes of the nearest recorded observation, busiest first; empty when none is near.
   */
  processesAt(at: number): Promise<ProcessUsage[]> {
    return this.#store.processesAt(at)
  }

  /**
   * List the snapshot directories.
   * @returns Every snapshot, newest first.
   */
  snapshots(): Promise<SnapshotRow[]> {
    return listSnapshots(this.spec.root)
  }

  /**
   * Take in what one window measured.
   * @param report - Times relative to the moment of sending, so the window's clock does not matter.
   * @returns When and what to report next.
   */
  report(report: WindowReport): WindowReportReply {
    const now = Date.now()
    if (report.spanMs > 0) {
      this.#windows.push({
        receivedAt: now, spanMs: report.spanMs, inputDelayMs: report.inputDelayMs,
        busyPercent: tenth(Math.min(1, report.blockedMs / report.spanMs) * 100),
      })
    }
    for (const stall of report.stalls) {
      if (stall.durationMs < this.spec.stallThresholdMs) continue
      this.#addStall({ source: 'window', at: Math.round(now - stall.agoMs), durationMs: Math.round(stall.durationMs), scripts: stall.scripts }, now)
    }
    return { intervalMs: this.#intervalMs(), stallThresholdMs: this.spec.stallThresholdMs }
  }

  /**
   * Take a fresh sample and write one snapshot with the recording of the last `historySamples` intervals.
   * @param reason - What requested it.
   * @param heapSnapshot - Whether to include a Host heap snapshot.
   * @returns The written snapshot, or `undefined` when another capture is still running. A process table that cannot
   * be read is listed in the snapshot's errors, and the other files are still written.
   */
  async capture(reason: Exclude<CaptureReason, 'range'>, heapSnapshot: boolean): Promise<CaptureResult | undefined> {
    return this.#captureOnce(async () => {
      const errors: string[] = []
      try { await this.#observe() }
      catch (error) { errors.push(`process table: ${messageOf(error)}`) }
      const to = Date.now()
      return {
        reason, heapSnapshot, errors, cpuProfileMs: this.spec.cpuProfileMs, profileRenderer: this.rendererProfiler(),
        recording: await this.#excerpt({ from: to - this.spec.historySamples * this.spec.sampleIntervalMs, to }),
      }
    })
  }

  /**
   * Write one snapshot of a past period.
   * @param range - The period.
   * @returns The written snapshot, or `undefined` when another capture is still running.
   */
  async captureRange(range: TimeRange): Promise<CaptureResult | undefined> {
    return this.#captureOnce(async () => {
      await this.#loadEarlier()
      return { reason: 'range', heapSnapshot: false, errors: [], cpuProfileMs: 0, recording: await this.#excerpt(range) }
    })
  }

  async #captureOnce(
    prepare: () => Promise<Pick<CaptureSpec, 'reason' | 'heapSnapshot' | 'errors' | 'cpuProfileMs' | 'profileRenderer' | 'recording'>>,
  ): Promise<CaptureResult | undefined> {
    if (this.#capturing !== undefined) return undefined
    const running = (async () => {
      const part = await prepare()
      return captureSnapshot({
        ...part,
        root: this.spec.root,
        maxSnapshots: this.spec.maxSnapshots,
        rootPid: this.spec.rootPid,
        history: [...this.history()],
        processes: this.#monitor.lastTree(),
      })
    })()
    this.#capturing = running
    try { return await running }
    finally { this.#capturing = undefined }
  }

  async #excerpt(range: TimeRange): Promise<RecordingExcerpt> {
    const profiles = await this.#profiles(range)
    return { range, ...this.#timeline.view(range, Number.POSITIVE_INFINITY), profiles: profiles.map(stored => stored.path) }
  }

  /** List the stored profiles of a period, first ending the running one when the period reaches into it. */
  async #profiles(range: TimeRange): Promise<StoredProfile[]> {
    if (range.to > this.#profileStartedAt) this.#rotateProfile()
    return this.#store.profiles(range)
  }

  #intervalMs(): number {
    return this.#watchers.size > 0 ? this.spec.liveIntervalMs : this.spec.sampleIntervalMs
  }

  async #tick(): Promise<void> {
    if (this.#stopped) return
    this.#timer = undefined
    try {
      const sample = await this.#observe()
      if (Date.now() - this.#profileStartedAt >= this.spec.recording.profileMs) this.#rotateProfile()
      this.#reportStoreError()
      const reason = this.#pendingReason
      this.#pendingReason = undefined
      if (reason !== undefined && this.#capturing === undefined) {
        this.#trigger?.markCaptured(performance.now())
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
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => { void this.#tick() }, this.#intervalMs())
  }

  /** Take one sample and add it to the timeline; callers that overlap share it. */
  #observe(): Promise<UsageSample> {
    this.#observing ??= (async () => {
      try {
        const sample = await this.#monitor.sample()
        // Disposal can finish while the process table is being read.
        if (!this.#stopped) this.#record(sample)
        return sample
      }
      finally { this.#observing = undefined }
    })()
    return this.#observing
  }

  #record(sample: UsageSample): void {
    const now = Date.now()
    const elapsed = performance.now()
    const spanMs = Math.max(1, Math.round(elapsed - this.#observedAt))
    this.#observedAt = elapsed
    const { host } = sample
    const windowLoad = this.#takeWindowLoad(now)
    const point: TimelinePoint = {
      at: now, spanMs, cpuPercent: sample.treeCpuPercent, rssBytes: sample.treeRssBytes, heapBytes: host.heapUsedBytes,
      hostBusyPercent: tenth(host.eventLoopUtilization * 100), hostDelayMs: Math.round(host.eventLoopDelayMaxMs), ...windowLoad,
    }
    this.#timeline.add(point)
    if (this.#recording) this.#store.appendSample(point, sample.top)
    this.#publish({ type: 'sample', status: this.status(), point, processes: this.#processes() })
    for (const delay of this.#monitor.delays()) {
      if (delay.durationMs >= this.spec.stallThresholdMs) this.#addStall({ source: 'host', ...delay, scripts: [] }, now)
    }
    const load = this.#average.add(point, this.spec.sampleIntervalMs)
    if (load !== undefined) this.#pendingReason = this.#trigger?.observe(load, elapsed) ?? this.#pendingReason
  }

  /** Combine the reports since the previous sample, taking the busiest window. */
  #takeWindowLoad(now: number): Pick<TimelinePoint, 'windowBusyPercent' | 'inputDelayMs'> {
    // Reports and samples run on separate timers, so a sample may fall between two reports; the last one still applies.
    const recent = this.#windows.filter(load => now - load.receivedAt <= load.spanMs * 2)
    if (recent.length === 0) { this.#windows = []; return {} }
    const load = {
      windowBusyPercent: Math.max(...recent.map(entry => entry.busyPercent)),
      inputDelayMs: Math.round(Math.max(...recent.map(entry => entry.inputDelayMs))),
    }
    this.#windows = recent.slice(-1)
    return load
  }

  #addStall(stall: Omit<Stall, 'id'>, now: number): void {
    this.#stalls += 1
    const added: Stall = { id: `${String(this.#startedAt)}-${String(this.#stalls)}`, ...stall }
    this.#timeline.addStall(added)
    if (this.#recording) this.#store.appendStall(added, now)
    this.#publish({ type: 'stall', stall: added })
  }

  #publish(frame: PerfFrame): void {
    for (const watcher of this.#watchers) {
      watcher.frames.push(frame)
      if (watcher.frames.length > WATCHER_BACKLOG) watcher.frames.shift()
      watcher.wake()
    }
  }

  #processes(): ProcessUsage[] {
    return this.#monitor.lastTree().slice(0, LIVE_PROCESSES).map(({ command, ...row }) => ({ ...row, command: command.slice(0, 200) }))
  }

  /** Load earlier runs once, on the first request that can show them, so starting the Host does not read the disk. */
  #loadEarlier(): Promise<void> {
    this.#earlier ??= (async () => {
      const { points, stalls } = await this.#store.earlier()
      this.#timeline.prepend(points, stalls)
    })()
    return this.#earlier
  }

  #startProfiler(): void {
    const { profileMs, profileIntervalUs } = this.spec.recording
    if (profileMs === 0) return
    try {
      this.#profiler = new HostProfiler(profileIntervalUs)
      this.#profileStartedAt = Date.now()
    }
    catch (error) {
      this.log.warn('perf-snapshot: recording Host CPU profiles failed; the timeline continues without them', error)
    }
  }

  #stopProfiler(): void {
    const profiler = this.#profiler
    this.#profiler = undefined
    this.#endSegment(() => profiler?.stop())
  }

  #rotateProfile(): void {
    const profiler = this.#profiler
    if (profiler === undefined) return
    this.#endSegment(() => profiler.rotate())
    this.#profileStartedAt = Date.now()
  }

  #endSegment(end: () => ReturnType<HostProfiler['rotate']>): void {
    try {
      const segment = end()
      if (segment !== undefined) this.#store.writeProfile(segment)
    }
    catch (error) {
      this.log.warn('perf-snapshot: a Host CPU profile of the recording was lost', error)
    }
  }

  /** Log a recording failure once until its message changes; the page shows it as well. */
  #reportStoreError(): void {
    const error = this.#store.error()
    if (error !== undefined && error !== this.#loggedError) this.log.warn(`perf-snapshot: writing the recording failed: ${error}`)
    this.#loggedError = error
  }

  async #autoCapture(reason: Exclude<CaptureReason, 'range'>, sample: UsageSample): Promise<void> {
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

/** Add up the scripts of all window stalls by invoker, script, and function. */
function mergeScripts(stalls: readonly Stall[]): WindowScript[] {
  const merged = new Map<string, WindowScript>()
  for (const script of stalls.flatMap(stall => stall.scripts)) {
    const key = `${script.invoker}\0${script.url}\0${script.functionName}`
    merged.set(key, { ...script, durationMs: script.durationMs + (merged.get(key)?.durationMs ?? 0) })
  }
  return [...merged.values()].sort((left, right) => right.durationMs - left.durationMs).slice(0, HOT_FUNCTIONS)
}

/**
 * Format bytes as MiB.
 * @param bytes - Byte count.
 * @returns For example `1536 MiB`.
 */
export function formatMiB(bytes: number): string {
  return `${String(Math.round(bytes / 1024 / 1024))} MiB`
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function tenth(value: number): number {
  return Math.round(value * 10) / 10
}
