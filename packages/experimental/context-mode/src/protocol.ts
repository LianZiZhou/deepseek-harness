/** Requests the Host sends to the context-mode Worker, validated where the Worker receives them. */
import { z } from 'zod'
import type { WorkspaceTotals } from './types.ts'
import type { UpstreamToolSchema } from './upstream.ts'

/** Fixed facts the Worker starts with. */
export const workerBootSchema = z.object({
  /** Absolute directory holding context-mode's stores and this package's own index of short CJK terms. */
  storageDir: z.string().min(1),
}).strict()

/** Fixed facts the Worker starts with. */
export type WorkerBoot = z.infer<typeof workerBootSchema>

const target = { directory: z.string().min(1), session: z.string().min(1) }

/** Each Worker method with its argument schema. */
export const workerMethods = {
  /** List the upstream tools the model may call. */
  schemas: z.undefined(),
  /** Run one upstream `ctx_*` tool for a Session in a working directory. */
  tool: z.object({ ...target, name: z.string().min(1), args: z.record(z.string(), z.unknown()), callId: z.string() }).strict(),
  /** Ask upstream whether a host tool call should run. */
  before: z.object({ ...target, tool: z.string().min(1), input: z.record(z.string(), z.unknown()), callId: z.string() }).strict(),
  /** Hand upstream one finished host tool result, which it may store and replace with a pointer. */
  after: z.object({
    ...target,
    tool: z.string().min(1),
    input: z.record(z.string(), z.unknown()),
    callId: z.string(),
    text: z.string(),
    isError: z.boolean(),
    label: z.string(),
  }).strict(),
  /** Journal one user prompt. */
  prompt: z.object({ ...target, text: z.string() }).strict(),
  /** Read upstream's system instructions for a Session. */
  system: z.object(target).strict(),
  /** Tell upstream a Session's compaction is starting. */
  compaction: z.object(target).strict(),
  /** Close every upstream instance a Session opened; the next request opens a fresh one. */
  release: z.object({ session: z.string().min(1) }).strict(),
  /** Report the engine version and the per-directory totals. */
  status: z.undefined(),
  /** Produce an upstream report for one working directory. */
  report: z.object({ directory: z.string().min(1), kind: z.enum(['stats', 'doctor']) }).strict(),
  /** Delete everything stored for one working directory. */
  purge: z.object({ directory: z.string().min(1) }).strict(),
  /** Close every instance and database before the Worker is terminated. */
  close: z.undefined(),
} as const

/** A Worker method name. */
export type WorkerMethod = keyof typeof workerMethods

/** Arguments of one Worker method. */
export type WorkerArgs<M extends WorkerMethod> = z.infer<(typeof workerMethods)[M]>

/** Result of each Worker method. */
export interface WorkerResults {
  schemas: { readonly tools: readonly UpstreamToolSchema[] }
  tool: { readonly text: string }
  before: { readonly deny?: string }
  after: { readonly replacement?: string }
  prompt: undefined
  system: { readonly texts: readonly string[] }
  compaction: undefined
  release: undefined
  status: { readonly version: string; readonly workspaces: readonly WorkspaceTotals[] }
  report: { readonly text: string }
  purge: { readonly text: string }
  close: undefined
}
