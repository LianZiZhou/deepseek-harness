/**
 * Messages between the Host process that keeps running work after an update and the Host that took over its place. The
 * two run different releases, so every value is validated and {@link KEPT_WORK_VERSION} names the message set.
 */

import type { WebTerminalId, WebTerminalInfo } from '@deepseek-ai/dsh-api-terminal-controller/types'
import type { TerminalTransferRecord } from '@deepseek-ai/dsh-api-terminal-controller'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { JobId, JobOutcome, JobToolCall, JobTransferRecord } from '@deepseek-ai/dsh-jobs'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SubprocessTerminalActivity, SubprocessTerminalForeground } from '@deepseek-ai/dsh-subprocess'
import { z } from 'zod'
import { HANDOFF_FORMATS } from '../formats.ts'

/** Raised when a message changes incompatibly; a Host that finds another version ends the kept work. */
export const KEPT_WORK_VERSION = HANDOFF_FORMATS.keptWork

const jobId = z.string().transform(brandString<JobId>)
const sessionId = z.string().transform(brandString<SessionId>)
const terminalId = z.string().transform(brandString<WebTerminalId>)
const callId = z.string().transform(brandString<JobToolCall['callId']>)
const offset = z.int().nonnegative()

const chunk = z.strictObject({
  at: offset,
  text: z.string(),
  channel: z.enum(['stdout', 'stderr', 'log']).exactOptional(),
  gapBefore: z.literal(true).exactOptional(),
})

const stopping = z.strictObject({ reason: z.string().exactOptional() })

const jobRecord: z.ZodType<JobTransferRecord> = z.strictObject({
  id: jobId,
  kind: z.string(),
  label: z.string(),
  description: z.string().exactOptional(),
  owner: sessionId.exactOptional(),
  toolCall: z.strictObject({ callId, rootCallId: callId }).exactOptional(),
  outputLimitBytes: z.int().positive().exactOptional(),
  startedAt: z.number(),
  stopping: stopping.exactOptional(),
  progress: z.string().exactOptional(),
  output: z.strictObject({ chunks: z.array(chunk), total: offset, cursor: offset, spillPaths: z.array(z.string()) }),
})

const jobOutcome: z.ZodType<JobOutcome> = z.strictObject({
  status: z.enum(['completed', 'killed', 'failed']),
  detail: z.string().exactOptional(),
  exitCode: z.int().exactOptional(),
  result: z.string().exactOptional(),
})

const party = z.enum(['user', 'agent'])
const terminalInfo: z.ZodType<WebTerminalInfo> = z.strictObject({
  id: terminalId,
  title: z.string(),
  shell: z.strictObject({ path: z.string(), name: z.string(), args: z.array(z.string()) }),
  cwd: z.string(),
  cols: z.int().positive(),
  rows: z.int().positive(),
  state: z.enum(['running', 'exited', 'failed']),
  exitCode: z.int().nullable(),
  error: z.string().exactOptional(),
  origin: party,
  control: party,
  agentReleased: z.boolean().exactOptional(),
  sandboxMode: z.enum(['read-only', 'workspace-write', 'danger-full-access']).exactOptional(),
})
const terminalRecord: z.ZodType<TerminalTransferRecord> = z.strictObject({ info: terminalInfo, screen: z.string() })
const terminalKey = z.strictObject({ sessionId, id: terminalId })

/** Names one terminal; ids are unique only within their Session. */
export type TerminalKey = z.infer<typeof terminalKey>

/** Work one process keeps. Electron Main stores it unread, so a lost keeper's jobs can still be reported. */
export const keptUnitsSchema = z.strictObject({
  version: z.literal(KEPT_WORK_VERSION),
  jobs: z.array(z.strictObject({
    /** The job without its retained output. */
    record: jobRecord,
    /** Whether a subagent owns the job; that Session continues only with its parent. */
    child: z.boolean(),
  })),
  terminals: z.array(terminalKey),
})

/** Validated {@link keptUnitsSchema}. */
export type KeptUnits = z.infer<typeof keptUnitsSchema>

const nothing = z.null()
const foreground: z.ZodType<SubprocessTerminalForeground | null> = z.strictObject({
  processGroupId: z.int(), inputWaiting: z.boolean(),
}).nullable()
const activity: z.ZodType<SubprocessTerminalActivity> = z.strictObject({
  state: z.enum(['idle', 'busy', 'unknown']), revision: z.int(),
})

/** Requests of the current Host to the keeping process. */
export const keeperRequests = {
  /** Take the place of an earlier Host: whatever it followed stops, and the answer lists all kept work. */
  list: { params: z.strictObject({}), result: keptUnitsSchema },
  /** End all kept work; the only request that every version of the message set must accept. */
  abandon: { params: z.unknown(), result: nothing },
  /** Capture a job and start its `job.changed` and `job.done` requests. */
  'job.follow': { params: z.strictObject({ id: jobId }), result: jobRecord },
  'job.cancel': { params: z.strictObject({ id: jobId, reason: z.string().exactOptional() }), result: nothing },
  /** Stop a job no Host can continue, and forget it. */
  'job.drop': { params: z.strictObject({ id: jobId }), result: nothing },
  /** Return a followed job, with what the model has read, so the next Host continues it. */
  'job.release': { params: z.strictObject({ id: jobId, cursor: offset, stopping: stopping.exactOptional() }), result: nothing },
  /** Capture a terminal and start its `terminal.output` and `terminal.ended` requests. */
  'terminal.follow': { params: terminalKey, result: z.strictObject({ pid: z.int(), record: terminalRecord }) },
  'terminal.write': { params: terminalKey.extend({ data: z.string() }), result: nothing },
  'terminal.resize': { params: terminalKey.extend({ cols: z.int().positive(), rows: z.int().positive() }), result: nothing },
  'terminal.foreground': { params: terminalKey, result: foreground },
  'terminal.activity': { params: terminalKey, result: activity },
  'terminal.signal': {
    params: terminalKey.extend({ signal: z.enum(['SIGINT', 'SIGTERM', 'SIGKILL', 'SIGTSTP', 'SIGHUP']) }), result: z.int(),
  },
  'terminal.terminate': { params: terminalKey, result: nothing },
  /** Return a followed terminal with its current title and input control. */
  'terminal.release': { params: terminalKey.extend({ info: terminalInfo }), result: nothing },
} as const

/** Requests of the keeping process to the Host that follows a unit; each answer means the value was applied. */
export const followerRequests = {
  /** Output after the previous report, and the current progress line and spill files. */
  'job.changed': { params: z.strictObject({
    id: jobId, chunks: z.array(chunk), progress: z.string().exactOptional(), spillPaths: z.array(z.string()),
  }), result: nothing },
  /** The job ended and all its output was reported; the keeping process then forgets it. */
  'job.done': { params: z.strictObject({ id: jobId, outcome: jobOutcome }), result: nothing },
  'terminal.output': { params: terminalKey.extend({ data: z.string() }), result: nothing },
  'terminal.ended': { params: terminalKey.extend({ info: terminalInfo }), result: nothing },
} as const
