/** Requests the Host sends to the context-mode Worker, validated where the Worker receives them. */
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import type { WorkspaceTotals } from './types.ts'
import type { UpstreamToolSchema } from './upstream.ts'

/**
 * 每个工作目录使用自己的上游数据根目录，同一 Git 库下的子目录和工作树也不共用索引。
 * @param storageDir - 插件存储目录。
 * @param directory - 会话的绝对工作目录。
 * @returns 不含用户路径片段的分区路径。
 */
export function projectRoot(storageDir: string, directory: string): string {
  return join(storageDir, 'workspaces', createHash('sha256').update(directory).digest('hex'))
}

/** Fixed facts the Worker starts with. */
export const workerBootSchema = z.object({
  /** Absolute directory holding context-mode's stores and this package's own index of short CJK terms. */
  storageDir: z.string().min(1),
  /** 工具结果开始替换的 UTF-8 字节数。 */
  replaceTriggerBytes: z.number().int().positive(),
  /** 共享统计库遇到其他 Worker 写入时的最长等待毫秒数。 */
  timeoutMs: z.number().int().positive(),
}).strict()

/** Fixed facts the Worker starts with. */
export type WorkerBoot = z.infer<typeof workerBootSchema>

const target = { directory: z.string().min(1), session: z.string().min(1) }

/** Each Worker method with its argument schema. */
export const workerMethods = {
  /** List the upstream tools the model may call. */
  schemas: z.undefined(),
  /** 在读取路径或执行代码前验证工作目录与持久化索引的绑定，不写入。 */
  verify: z.object(target).strict(),
  /** 一次对外分析可包含索引和检索两步，统计只计一次。 */
  analyze: z.object({
    ...target, callId: z.string(), text: z.string(), label: z.string(), queries: z.array(z.string()).min(1),
  }).strict(),
  /** Run one upstream `ctx_*` tool for a Session in a working directory. */
  tool: z.object({
    ...target, name: z.string().min(1), args: z.record(z.string(), z.unknown()), callId: z.string(),
    /** 这次索引的是单个文件；重新索引会取代旧内容，同步时也按文件处理。 */
    document: z.boolean().optional(),
  }).strict(),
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
    workspaceId: z.string().optional(),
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
  /** 只清理可确认归属的独立索引和对应的新统计，保留旧版记录。 */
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
  verify: undefined
  analyze: { readonly text: string }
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
