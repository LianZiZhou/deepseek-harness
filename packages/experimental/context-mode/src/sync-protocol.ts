/** Host 与同步 Worker 之间的请求参数和结果。 */
import { z } from 'zod'
import type { SyncState } from './sync-engine.ts'
import type { SharedDatabase, SyncConflict } from './types.ts'

/** 同步 Worker 启动时的固定参数。 */
export const syncBootSchema = z.object({
  storageDir: z.string().min(1),
  sharedDir: z.string().min(1),
  timeoutMs: z.number().int().positive(),
}).strict()

/** 同步 Worker 启动时的固定参数。 */
export type SyncBoot = z.infer<typeof syncBootSchema>

const target = { directory: z.string().min(1) }

/** 每个方法的参数校验。 */
export const syncMethods = {
  /** 账本中同步过或尝试过的目录。 */
  directories: z.undefined(),
  /** 按给定顺序读取已保存的状态。 */
  states: z.object({ directories: z.array(z.string().min(1)) }).strict(),
  /** 合并一个目录；失败写入状态，不作为请求错误返回。 */
  sync: z.object({ ...target, force: z.boolean() }).strict(),
  conflicts: z.object(target).strict(),
  resolve: z.object({ ...target, resolutions: z.array(z.object({ id: z.string().min(1), keep: z.enum(['dsh', 'shared']) }).strict()) }).strict(),
  databases: z.undefined(),
  remove: z.object({ key: z.string() }).strict(),
  offer: z.object(target).strict(),
  answerOffer: z.object(target).strict(),
  /** 终止 Worker 前关闭账本。 */
  close: z.undefined(),
} as const

/** 同步 Worker 的方法名。 */
export type SyncMethod = keyof typeof syncMethods

/** 一个方法的参数。 */
export type SyncArgs<M extends SyncMethod> = z.infer<(typeof syncMethods)[M]>

/** 每个方法的结果。 */
export interface SyncResults {
  directories: readonly string[]
  states: readonly SyncState[]
  sync: SyncState
  conflicts: readonly SyncConflict[]
  resolve: SyncState
  databases: { readonly detected: boolean; readonly databases: readonly SharedDatabase[] }
  remove: void
  offer: { readonly detected: boolean; readonly hasRecords: boolean; readonly answered: boolean }
  answerOffer: void
  close: void
}
