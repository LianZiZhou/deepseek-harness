/** State of the performance page: the live stream, the period on screen, the selection, and the details read for it. */
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ClientRemote } from '@deepseek-ai/dsh-api-remotes/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type {
  HotspotView, PerfFrame, ProcessView, RecordingStatus, SnapshotRow, Stall, TimelinePoint, TimeRange,
} from '../types.ts'

/** The period on screen: the live tail, the last hour, or everything recorded. */
export type Period = 'live' | 'hour' | 'all'
/** The list below the timeline. */
export type Detail = 'stalls' | 'functions' | 'processes' | 'snapshots'

/** Length of the live tail. */
export const LIVE_MS = 300_000
const HOUR_MS = 3_600_000
/** Live observations kept for a page that stays open. */
const KEPT_MS = 600_000
/** Time between refreshes of what the stream does not carry. */
const REFRESH_MS = 10_000
/** Time shown around a selected stall. */
const STALL_MARGIN_MS = 500

/** A value read for the page, kept while a newer one loads. */
export interface Loaded<T> {
  readonly value?: T | undefined
  readonly loading: boolean
  readonly failed: boolean
}

/** Outcome of the latest save. */
export type SaveState =
  | { readonly phase: 'idle' | 'saving' | 'busy' | 'failed' }
  | { readonly phase: 'saved'; readonly directory: string; readonly errors: number }

/** Everything the page renders. */
export interface PerfState {
  /** `connecting` until the first frame; `lost` when the stream ended for good. */
  readonly phase: 'connecting' | 'live' | 'lost'
  readonly status?: RecordingStatus | undefined
  readonly hostPid?: number | undefined
  readonly period: Period
  /** Time span the timeline draws. */
  readonly shown: TimeRange
  readonly points: readonly TimelinePoint[]
  readonly stalls: readonly Stall[]
  readonly timelineFailed: boolean
  /** Dragged period; it limits every list below the timeline. */
  readonly selection?: TimeRange | undefined
  readonly detail: Detail
  readonly processes: Loaded<readonly ProcessView[]>
  readonly hotspots: Loaded<HotspotView>
  readonly snapshots: Loaded<readonly SnapshotRow[]>
  readonly save: SaveState
}

/** Operations of the page. */
export interface PerfActions {
  /** Keep the live stream open; it closes with the last holder. */
  readonly hold: () => () => void
  readonly reconnect: () => void
  readonly showPeriod: (period: Period) => void
  readonly select: (range: TimeRange | undefined) => void
  /** Select one stall and list what ran during it. */
  readonly openStall: (stall: Stall) => void
  readonly showDetail: (detail: Detail) => void
  readonly refreshDetail: () => void
  readonly setRecording: (enabled: boolean) => void
  /** Save the selection, or a snapshot of the present without one. */
  readonly save: () => void
}

type PerfRemote = ClientRemote['perfSnapshot']
/** The parts of a reconnecting Remote stream used here. */
interface PerfStream extends AsyncIterable<{ readonly value: PerfFrame; accept(): void }> {
  dispose(): Promise<void>
}
type OpenStream = (open: (signal: AbortSignal) => AsyncIterable<PerfFrame>) => PerfStream

/** One page model per window; tabs of several Sessions share it. */
export class PerfModel {
  /** Observable page state. */
  readonly state: SnapshotStore<PerfState>
  /** Bound operations. */
  readonly actions: PerfActions
  readonly #lifetime = new AbortController()
  #holders = 0
  #stream: PerfStream | undefined
  #refresh: number | undefined
  /** Live observations, which survive a visit to another period. */
  #live: { points: readonly TimelinePoint[]; stalls: readonly Stall[] } = { points: [], stalls: [] }
  #liveProcesses: readonly ProcessView[] = []
  readonly #turns: Record<'timeline' | Detail, number> = { timeline: 0, stalls: 0, functions: 0, processes: 0, snapshots: 0 }

  /**
   * @param remote - the Host's page Remote.
   * @param openStream - creates a reconnecting stream from an opener.
   */
  constructor(private readonly remote: PerfRemote, private readonly openStream: OpenStream) {
    const now = Date.now()
    this.state = createSnapshotStore<PerfState>({
      phase: 'connecting', period: 'live', shown: { from: now - LIVE_MS, to: now }, points: [], stalls: [], timelineFailed: false,
      detail: 'stalls', processes: { loading: true, failed: false }, hotspots: { loading: true, failed: false },
      snapshots: { loading: true, failed: false }, save: { phase: 'idle' },
    })
    this.actions = {
      hold: () => this.#hold(),
      reconnect: () => { this.#close(); if (this.#holders > 0) this.#open() },
      showPeriod: (period) => { this.#showPeriod(period) },
      select: (selection) => { this.#select(selection) },
      openStall: (stall) => {
        this.#patch({ detail: 'functions' })
        this.#select({ from: stall.at - STALL_MARGIN_MS, to: stall.at + stall.durationMs + STALL_MARGIN_MS })
      },
      showDetail: (detail) => { this.#patch({ detail }); void this.#loadDetail() },
      refreshDetail: () => { void this.#loadDetail() },
      setRecording: (enabled) => { void this.#setRecording(enabled) },
      save: () => { void this.#save() },
    }
  }

  /** Close the stream and ignore answers still under way. */
  dispose(): void {
    this.#lifetime.abort()
    this.#close()
  }

  #patch(change: Partial<PerfState>): void {
    if (!this.#lifetime.signal.aborted) this.state.set({ ...this.state.getSnapshot(), ...change })
  }

  #hold(): () => void {
    this.#holders += 1
    if (this.#holders === 1) this.#open()
    let held = true
    return () => {
      if (!held) return
      held = false
      this.#holders -= 1
      if (this.#holders === 0) this.#close()
    }
  }

  #open(): void {
    if (this.#lifetime.signal.aborted || this.#stream !== undefined) return
    const stream = this.openStream(signal => this.remote.watch(signal))
    this.#stream = stream
    this.#patch({ phase: 'connecting' })
    void this.#consume(stream)
    this.#refresh = window.setInterval(() => { this.#refreshPeriodically() }, REFRESH_MS)
    void this.#loadTimeline()
    void this.#loadDetail()
  }

  #close(): void {
    const stream = this.#stream
    this.#stream = undefined
    window.clearInterval(this.#refresh)
    void stream?.dispose()
  }

  async #consume(stream: PerfStream): Promise<void> {
    try {
      for await (const item of stream) {
        if (this.#stream !== stream) return
        item.accept()
        this.#receive(item.value)
      }
    } catch (_ended) {
      // The stream reconnects by itself; an error here is final and shows as a notice with a retry.
      if (this.#stream === stream) { this.#close(); this.#patch({ phase: 'lost' }) }
    }
  }

  #receive(frame: PerfFrame): void {
    switch (frame.type) {
      case 'opening':
        this.#live = { points: frame.points, stalls: frame.stalls }
        this.#liveProcesses = frame.processes
        this.#patch({ phase: 'live', status: this.#merged(frame.status), hostPid: frame.hostPid })
        break
      case 'sample': {
        const oldest = frame.point.at - KEPT_MS
        this.#live = {
          points: [...this.#live.points.filter(point => point.at >= oldest), frame.point],
          stalls: this.#live.stalls.filter(stall => stall.at >= oldest),
        }
        this.#liveProcesses = frame.processes
        this.#patch({ status: this.#merged(frame.status) })
        break
      }
      case 'stall':
        this.#live = { ...this.#live, stalls: [...this.#live.stalls, frame.stall] }
        break
    }
    this.#showLive()
  }

  /** A frame's `since` covers this Host run only; the earliest known start stays. */
  #merged(status: RecordingStatus): RecordingStatus {
    const known = this.state.getSnapshot().status?.since ?? status.since
    return { ...status, since: Math.max(Math.min(known, status.since), Date.now() - status.retentionHours * HOUR_MS) }
  }

  #showLive(): void {
    const { period, selection, detail } = this.state.getSnapshot()
    if (period === 'live') {
      const to = this.#live.points.at(-1)?.at ?? Date.now()
      this.#patch({ ...this.#live, shown: { from: to - LIVE_MS, to } })
    }
    if (detail === 'processes' && selection === undefined) this.#patch({ processes: { value: this.#liveProcesses, loading: false, failed: false } })
  }

  #refreshPeriodically(): void {
    const { period, selection, detail } = this.state.getSnapshot()
    if (period !== 'live') void this.#loadTimeline()
    // What happened in a selected period no longer changes.
    if (detail === 'functions' && selection === undefined) void this.#loadDetail()
  }

  #showPeriod(period: Period): void {
    this.#patch({ period, selection: undefined })
    if (period === 'live') this.#showLive()
    else void this.#loadTimeline()
    void this.#loadDetail()
  }

  #select(selection: TimeRange | undefined): void {
    this.#patch({ selection, save: { phase: 'idle' } })
    void this.#loadDetail()
  }

  async #loadTimeline(): Promise<void> {
    const { period } = this.state.getSnapshot()
    const turn = ++this.#turns.timeline
    const status = await this.remote.status()
    if (turn !== this.#turns.timeline) return
    if (status.ok) this.#patch({ status: status.value })
    if (period === 'live') return
    const to = Date.now()
    const since = status.ok ? status.value.since : to - HOUR_MS
    const shown = { from: period === 'hour' ? to - HOUR_MS : Math.min(since, to - LIVE_MS), to }
    const result = await this.remote.timeline(shown)
    if (turn !== this.#turns.timeline) return
    this.#patch(result.ok ? { ...result.value, shown, timelineFailed: false } : { timelineFailed: true })
  }

  async #loadDetail(): Promise<void> {
    const { detail, selection, shown, processes, hotspots, snapshots } = this.state.getSnapshot()
    switch (detail) {
      case 'stalls': return
      case 'functions':
        return this.#read(detail, hotspots,
          () => this.remote.hotspots(selection ?? shown, this.#lifetime.signal), hotspots => ({ hotspots }))
      case 'processes':
        if (selection === undefined) { this.#showLive(); return }
        return this.#read(detail, processes, () => this.remote.processes(selection.to), processes => ({ processes }))
      case 'snapshots':
        return this.#read(detail, snapshots, () => this.remote.snapshots(), snapshots => ({ snapshots }))
    }
  }

  async #read<T>(
    detail: Detail, before: Loaded<T>, request: () => Promise<RemoteResult<T>>, show: (loaded: Loaded<T>) => Partial<PerfState>,
  ): Promise<void> {
    const turn = ++this.#turns[detail]
    this.#patch(show({ ...before, loading: true }))
    const result = await request()
    if (turn !== this.#turns[detail]) return
    this.#patch(show({ value: result.ok ? result.value : before.value, loading: false, failed: !result.ok }))
  }

  async #setRecording(enabled: boolean): Promise<void> {
    const result = await this.remote.setRecording(enabled)
    if (result.ok) this.#patch({ status: this.#merged(result.value) })
  }

  async #save(): Promise<void> {
    const { selection } = this.state.getSnapshot()
    this.#patch({ save: { phase: 'saving' } })
    const result = await this.remote.save(selection === undefined ? {} : { range: selection })
    if (result.ok) this.#patch({ save: { phase: 'saved', directory: result.value.directory, errors: result.value.errors.length } })
    else this.#patch({ save: { phase: result.error.code === 'perfSnapshot/busy' ? 'busy' : 'failed' } })
    if (this.state.getSnapshot().detail === 'snapshots') void this.#loadDetail()
  }
}
