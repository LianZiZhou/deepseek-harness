/** Values exchanged between the performance-snapshot Host plugin and its Web page. */

import type {} from '@deepseek-ai/dsh-typert-protocol'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** Another snapshot is still being written. */
    'perfSnapshot/busy': Record<never, never>
    /** Reading or writing the recording failed. */
    'perfSnapshot/storage': { readonly reason: string }
  }
}

/** One observation as the timeline draws it. Every share is a percentage of the time since the previous observation. */
export interface TimelinePoint {
  /** Observation time in Unix milliseconds. */
  readonly at: number
  /** Time the observation covers, in milliseconds, ending at `at`. */
  readonly spanMs: number
  /** Sum of the tree's CPU; 100 means one core. */
  readonly cpuPercent: number
  /** Resident memory of the whole tree. */
  readonly rssBytes: number
  /** Used V8 heap of the Host. */
  readonly heapBytes: number
  /** Share of time the Host event loop was busy, 0 to 100. */
  readonly hostBusyPercent: number
  /** Largest Host event-loop delay. */
  readonly hostDelayMs: number
  /** Share of time a window's main thread spent in long frames, 0 to 100; absent when no window reported. */
  readonly windowBusyPercent?: number | undefined
  /** Longest wait between a user input and the next frame in any window; absent when no window reported. */
  readonly inputDelayMs?: number | undefined
}

/** One script that ran inside a long frame. */
export interface WindowScript {
  /** What started the script, such as `BUTTON.onclick` or `TimerHandler:setTimeout`. */
  readonly invoker: string
  /** Script URL; empty when the browser withholds it. */
  readonly url: string
  /** Name of the entry function; empty for an anonymous one. */
  readonly functionName: string
  readonly durationMs: number
}

/** One period in which the Host or a window did not respond. */
export interface Stall {
  /** Unique within one Host run. */
  readonly id: string
  readonly source: 'host' | 'window'
  /** Start time in Unix milliseconds; a Host stall is only known to end inside its observation. */
  readonly at: number
  readonly durationMs: number
  /** Scripts of a window stall, longest first; empty for a Host stall. */
  readonly scripts: readonly WindowScript[]
}

/** One process at one observation. */
export interface ProcessView {
  readonly pid: number
  readonly ppid: number
  readonly cpuPercent: number
  readonly rssBytes: number
  readonly command: string
}

/** What the recorder is doing. */
export interface RecordingStatus {
  /** Whether observations and Host CPU profiles are written to disk. */
  readonly recording: boolean
  /** Oldest time the timeline can show, in Unix milliseconds. */
  readonly since: number
  /** Bytes the recording uses on disk. */
  readonly bytes: number
  /** Duration limit of the recording in hours. */
  readonly retentionHours: number
  /** Why the latest write failed; absent while writes succeed. */
  readonly error?: string | undefined
}

/** One item of the live stream; the first item of a stream is always `opening`. */
export type PerfFrame =
  | {
    readonly type: 'opening'
    readonly status: RecordingStatus
    /** Observations of the last minutes, oldest first. */
    readonly points: readonly TimelinePoint[]
    readonly stalls: readonly Stall[]
    readonly processes: readonly ProcessView[]
    /** PID of the Host inside `processes`. */
    readonly hostPid: number
  }
  | {
    readonly type: 'sample'
    readonly status: RecordingStatus
    readonly point: TimelinePoint
    readonly processes: readonly ProcessView[]
  }
  | { readonly type: 'stall'; readonly stall: Stall }

/** A period in Unix milliseconds. */
export interface TimeRange {
  readonly from: number
  readonly to: number
}

/** Timeline of one period. */
export interface TimelineView {
  /** Observations, oldest first, merged so that peaks survive when the period holds more than the page can draw. */
  readonly points: readonly TimelinePoint[]
  /** The longest stalls of the period, oldest first. */
  readonly stalls: readonly Stall[]
}

/** One function in the merged CPU profile. */
export interface HotFunction {
  /** V8 function name; empty for an anonymous function. */
  readonly name: string
  /** Script URL or path; empty for native code and the garbage collector. */
  readonly url: string
  /** 1-based source line, 0 when unknown. */
  readonly line: number
  /** Time spent in the function itself. */
  readonly selfMs: number
  /** Time spent in the function and everything it called. */
  readonly totalMs: number
}

/** What kept the Host and the windows busy during one period. */
export interface HotspotView {
  /** Host functions by self time, longest first. */
  readonly host: readonly HotFunction[]
  /** Time the Host main thread was not idle in the profiles read. */
  readonly hostBusyMs: number
  /** Time covered by the profiles read. */
  readonly profiledMs: number
  /** Whether further profiles of the period were left out, least busy first. */
  readonly partial: boolean
  /** Window scripts that ran in long frames, longest first. */
  readonly window: readonly WindowScript[]
}

/** One long frame measured by a window. */
export interface WindowStallReport {
  /** Time from the start of the frame to the moment of sending, in milliseconds. */
  readonly agoMs: number
  readonly durationMs: number
  readonly scripts: readonly WindowScript[]
}

/** What one window measured since its previous report. */
export interface WindowReport {
  /** Time covered by the report, in milliseconds. */
  readonly spanMs: number
  /** Time spent in frames longer than 50 ms. */
  readonly blockedMs: number
  readonly inputDelayMs: number
  readonly stalls: readonly WindowStallReport[]
}

/** How a window should continue reporting. */
export interface WindowReportReply {
  /** Time until the next report. */
  readonly intervalMs: number
  /** Shortest frame to report as a stall. */
  readonly stallThresholdMs: number
}

/** A period to save, or the default look-back when `range` is absent. */
export interface SaveRequest {
  readonly range?: TimeRange | undefined
}

/** A saved snapshot. */
export interface SavedSnapshot {
  /** Absolute directory on the Host. */
  readonly directory: string
  /** Parts that failed; the other files are still written. */
  readonly errors: readonly string[]
}

/** One snapshot directory. */
export interface SnapshotRow {
  readonly directory: string
  /** Time the snapshot was taken, in Unix milliseconds. */
  readonly at: number
  readonly reason: string
}
