/** Remote face of the performance page. */

import type { Context } from '@deepseek-ai/cordis'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { PerfSnapshotRecorder } from '../recorder.ts'
import type {
  HotspotView, PerfFrame, ProcessView, RecordingStatus, SavedSnapshot, SaveRequest, SnapshotRow, TimelineView, TimeRange, WindowReport,
  WindowReportReply,
} from '../types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Remote that serves the live performance page. */
    perfSnapshot: PerfSnapshotController
  }
}

/** Serves one recorder to the Web page. */
export class PerfSnapshotController extends TypertRemoteService {
  /**
   * @param ctx - Plugin scope.
   * @param recorder - The running recorder.
   */
  constructor(ctx: Context, private readonly recorder: PerfSnapshotRecorder) {
    super(ctx, 'perfSnapshot')
  }

  /**
   * Follow the load live. Watching shortens the sampling interval.
   * @param signal - Ends the watch.
   * @returns The opening frame, then one frame per observation and per stall.
   */
  @Remote({ mode: 'stream' })
  watch(signal: AbortSignal): AsyncIterable<PerfFrame> {
    return this.recorder.watch(signal)
  }

  /**
   * Read the recording's state after loading earlier runs, so `since` covers them.
   * @returns The state.
   */
  @Remote
  async status(): Promise<RecordingStatus> {
    return stored(() => this.recorder.fullStatus())
  }

  /**
   * Read the recording of one period.
   * @param range - The period.
   * @returns Observations reduced to a drawable number, and the longest stalls.
   */
  @Remote
  async timeline(range: TimeRange): Promise<TimelineView> {
    return stored(() => this.recorder.timeline(range))
  }

  /**
   * Find what kept the Host and the windows busy during one period.
   * @param range - The period.
   * @param signal - Client cancellation.
   * @returns Functions and scripts, longest first.
   */
  @Remote
  async hotspots(range: TimeRange, signal: AbortSignal): Promise<HotspotView> {
    return stored(() => this.recorder.hotspots(range, signal))
  }

  /**
   * Read the busiest processes at one time.
   * @param at - Unix milliseconds.
   * @returns The processes, busiest first; empty when nothing was recorded near that time.
   */
  @Remote
  async processes(at: number): Promise<ProcessView[]> {
    return stored(() => this.recorder.processesAt(at))
  }

  /**
   * Turn the recording on or off until the plugin restarts.
   * @param enabled - Whether to record.
   * @returns The new state.
   */
  @Remote
  async setRecording(enabled: boolean): Promise<RecordingStatus> {
    return Promise.resolve(this.recorder.setRecording(enabled))
  }

  /**
   * Take in what one window measured.
   * @param report - Long frames and input delay since the window's previous report.
   * @returns When and what to report next.
   */
  @Remote
  async report(report: WindowReport): Promise<WindowReportReply> {
    return Promise.resolve(this.recorder.report(report))
  }

  /**
   * Write a snapshot of a past period, or of the present when the request names none.
   * @param request - The period.
   * @returns The snapshot directory and the parts that failed.
   */
  @Remote
  async save(request: SaveRequest): Promise<SavedSnapshot> {
    const { range } = request
    const result = await stored(() => range === undefined ? this.recorder.capture('manual', false) : this.recorder.captureRange(range))
    if (result === undefined) throw new RemoteError('perfSnapshot/busy', 'another snapshot is still being written', {})
    return { directory: result.directory, errors: [...result.errors] }
  }

  /**
   * List the saved snapshots.
   * @returns Every snapshot, newest first.
   */
  @Remote
  async snapshots(): Promise<SnapshotRow[]> {
    return stored(() => this.recorder.snapshots())
  }
}

/** Report a file-system failure as `perfSnapshot/storage`; other failures keep their own meaning. */
async function stored<T>(run: () => Promise<T>): Promise<T> {
  try { return await run() }
  catch (error) {
    if (!(error instanceof Error && 'code' in error && typeof error.code === 'string')) throw error
    throw new RemoteError('perfSnapshot/storage', error.message, { reason: error.message }, { cause: error })
  }
}
