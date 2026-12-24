/**
 * Wire types of the generated `job` Remote namespace: the per-session roster
 * stream, the stream of every Session's running jobs, the per-job observation
 * stream, and the human kill. Client-safe: no
 * Host imports.
 * @module @deepseek-ai/dsh-api-job-controller/types
 */

import type { JobId } from '@deepseek-ai/dsh-jobs/types'
import type { JobChunk, JobView } from '@deepseek-ai/dsh-jobs/view'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

export type { JobChunk, JobView } from '@deepseek-ai/dsh-jobs/view'

/** Target of one `job.list` stream: the session whose visible jobs the stream mirrors. */
export interface JobListRequest {
  readonly sessionId: SessionId
}

/**
 * One `job.list` frame: the complete set the session can see — its own jobs
 * plus every unowned job — after a lifecycle change. Whole-set replacement,
 * so a reconnect's first frame is already the truth.
 */
export interface JobListFrame {
  readonly type: 'rows'
  readonly jobs: readonly JobView[]
}

/** Fields of one unsettled job that a list across Sessions shows. */
export interface RunningJobView {
  readonly id: JobId
  /** Producer kind as an open string, as in {@link JobView.kind}. */
  readonly kind: string
  /** Producer-supplied one-line label, such as the command. */
  readonly label: string
  /** Producer-supplied readable description. */
  readonly description?: string
  /** Owning Session; absent for a job no Session owns. */
  readonly owner?: SessionId
  /** `stopping` after a kill request, until the job settles. */
  readonly status: 'running' | 'stopping'
  /** Whether a tool call still awaits the job. */
  readonly foreground: boolean
  /** The producer's live progress line. */
  readonly progress?: string
  /** Epoch ms when the job was registered. */
  readonly startedAt: number
}

/** One `job.watchRunning` frame: every listed job, so a reconnect's first frame is complete. */
export interface RunningJobsFrame {
  readonly type: 'running'
  /** Unsettled jobs in start order. */
  readonly jobs: readonly RunningJobView[]
}

/** Human-initiated cancellation of one background job visible to a session. */
export interface JobKillRequest {
  /** Session whose job list carries the job; the fenced lookup reads as it. */
  readonly sessionId: SessionId
  readonly jobId: JobId
}

/** Receipt after the registry accepted the human kill request. */
export interface JobKillValue {
  readonly outcome: 'requested' | 'already-finished'
}

/** Request to move a Session's foreground commands to the background. */
export interface JobBackgroundRequest {
  /** Session whose job list carries the jobs. */
  readonly sessionId: SessionId
  /** One job to detach; omitted detaches every job a tool call of the Session is waiting on. */
  readonly jobId?: JobId
}

/** Result of a background request. */
export interface JobBackgroundValue {
  /** Ids of the jobs whose waiting tool call was asked to return while the job keeps running. */
  readonly detached: readonly JobId[]
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The session's job list no longer carries a killable row under that id. */
    'job/not-found': { readonly sessionId: SessionId; readonly jobId: JobId }
  }
}

/** Target of one `job.follow` stream: the job, its owning session, and an optional resume offset. */
export interface JobFollowRequest {
  /**
   * Owning session for the fenced read. Omitted for an unowned job, which any
   * caller may observe.
   */
  readonly sessionId?: SessionId
  readonly jobId: JobId
  /**
   * Absolute byte offset to resume from (a prior frame's `next`). Omitted, the
   * stream starts at the oldest retained byte.
   */
  readonly from?: number
}

/**
 * Job observation stream frames: one `opened` anchor carrying the job's
 * projection (its `output.earliest` and `output.total` at open time) and the
 * offset the first `output` frame continues from, then coalesced `output`
 * batches, then — once the job has settled and its ring is drained — one
 * terminal `status` carrying the settled projection, after which the stream
 * closes normally. Status rides the same stream as output so settlement can
 * never race a still-open output channel.
 */
export type JobFollowFrame =
  | {
    readonly type: 'opened'
    readonly job: JobView
    /** Offset the first `output` frame continues from. */
    readonly from: number
  }
  | {
    readonly type: 'output'
    readonly chunks: readonly JobChunk[]
    /** Offset to resume from after this frame. */
    readonly next: number
    /** Bytes between the requested offset and `chunks` were already evicted. */
    readonly lossy?: true
  }
  | {
    readonly type: 'status'
    readonly job: JobView
  }
