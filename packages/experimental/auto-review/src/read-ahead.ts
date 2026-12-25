/**
 * Speculative read-ahead cache for auto-review (#3).
 *
 * When an exclusive tool call begins executing, `tools/prefetch` announces
 * queued follow-up calls in the same batch. This cache pre-runs read-only risk
 * classification for up to {@link MAX_PREFETCH_CALLS} upcoming calls and only
 * serves a cached result when TTL, session compaction generation, parsed
 * arguments, rewrite status, and sibling error count all still match.
 * @module @deepseek-ai/dsh-auto-review/read-ahead
 */

import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { deepEqualJson, snapshotJsonValue } from '@deepseek-ai/dsh-util-values'

/** Maximum number of queued follow-up calls speculatively classified at once. */
export const MAX_PREFETCH_CALLS = 3

/** Maximum age (ms) for a speculative read-ahead decision before it is discarded. */
export const PREFETCH_TTL_MS = 5_000

/** Stored outcome of one speculative read-ahead classification. */
export interface ReadAheadResult<TDecision, TSchema> {
  readonly decision: TDecision
  readonly pendingKey: string
  readonly pendingSchema: TSchema
}

interface ReadAheadEntry<TDecision, TSchema> {
  readonly callId: ToolCallId
  readonly name: string
  readonly expectedArgs: unknown
  readonly createdAt: number
  readonly replaceGeneration: number
  readonly erroredSiblingCount: number
  readonly controller: AbortController
  readonly promise: Promise<{ ok: true; value: ReadAheadResult<TDecision, TSchema> } | { ok: false; error: unknown }>
}

/** Per-session bounded speculative classifier cache with strict invalidation. */
export class ReviewReadAheadCache<TDecision, TSchema> {
  private readonly bySession = new WeakMap<Session, Map<ToolCallId, ReadAheadEntry<TDecision, TSchema>>>()
  private readonly activeControllers = new Set<AbortController>()

  constructor(private readonly now: () => number = () => Date.now()) {}

  /**
   * 读取会话缓存中的条目数，包括尚未取用的已完成分类。
   * @param session - 要查询的会话。
   * @returns 当前条目数，无缓存时为零。
   */
  sizeOf(session: Session): number {
    return this.bySession.get(session)?.size ?? 0
  }

  /**
   * 为待执行的调用提前分类。已取消、缓存已满、调用重复或参数无法无损表示为 JSON 时跳过。
   * @param session - 持有预审缓存的会话。
   * @param call - 待分类调用及同批次中已出错的调用数。
   * @param parentSignal - 所属批次的取消信号。
   * @param lifecycleSignal - 预审服务的停用信号。
   * @param run - 使用合并后的取消信号执行分类。
   * @returns 是否启动分类并缓存其Promise。
   */
  schedule(
    session: Session,
    call: {
      readonly callId: ToolCallId
      readonly name: string
      readonly arguments: unknown
      readonly erroredSiblingCount: number
    },
    parentSignal: AbortSignal,
    lifecycleSignal: AbortSignal,
    run: (signal: AbortSignal) => Promise<ReadAheadResult<TDecision, TSchema>>,
  ): boolean {
    if (parentSignal.aborted || lifecycleSignal.aborted) return false
    let bucket = this.bySession.get(session)
    if (bucket === undefined) {
      bucket = new Map()
      this.bySession.set(session, bucket)
    }
    if (bucket.has(call.callId) || bucket.size >= MAX_PREFETCH_CALLS) return false
    const expectedArgs = snapshotJsonValue(call.arguments)
    if (expectedArgs === undefined) return false

    const controller = new AbortController()
    this.activeControllers.add(controller)
    const signal = AbortSignal.any([parentSignal, lifecycleSignal, controller.signal])
    const promise = run(signal).then(
      value => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    ).finally(() => {
      this.activeControllers.delete(controller)
    })

    bucket.set(call.callId, {
      callId: call.callId,
      name: call.name,
      expectedArgs,
      createdAt: this.now(),
      replaceGeneration: session.surface.replaceGeneration,
      erroredSiblingCount: call.erroredSiblingCount,
      controller,
      promise,
    })
    return true
  }

  /**
   * 按调用 ID 取出一次预审结果。条目过期、会话内容被替换、参数改写或调用信息不匹配时取消并丢弃。
   * @param session - 待执行调用所属的会话。
   * @param exec - 用于核对工具名、参数及同批错误数的实际调用。
   * @returns 分类成功或失败的异步结果；条目不存在或已失效时返回 `undefined`。
   */
  take(
    session: Session,
    exec: ToolExecution,
  ): Promise<{ ok: true; value: ReadAheadResult<TDecision, TSchema> } | { ok: false; error: unknown }> | undefined {
    const bucket = this.bySession.get(session)
    if (bucket === undefined) return undefined
    const entry = bucket.get(exec.callId)
    if (entry === undefined) return undefined
    bucket.delete(exec.callId)
    if (bucket.size === 0) this.bySession.delete(session)

    const age = this.now() - entry.createdAt
    const currentErroredCount = exec.siblingContext?.erroredCallIds.size ?? 0
    const valid = entry.name === exec.name
      && age >= 0
      && age <= PREFETCH_TTL_MS
      && entry.replaceGeneration === session.surface.replaceGeneration
      && exec.originalArguments === undefined
      && entry.erroredSiblingCount === currentErroredCount
      && deepEqualJson(entry.expectedArgs, exec.arguments)

    if (!valid) {
      entry.controller.abort(new Error('auto-review: speculative read-ahead invalidated'))
      return undefined
    }
    return entry.promise
  }

  /**
   * 移除该会话的全部缓存条目并取消其中的预审。
   * @param session - 要清理的会话。
   * @param reason - 传给预审任务的取消错误消息。
   */
  abortSession(session: Session, reason = 'auto-review: speculative read-ahead aborted'): void {
    const bucket = this.bySession.get(session)
    if (bucket === undefined) return
    this.bySession.delete(session)
    const error = new Error(reason)
    for (const entry of bucket.values()) {
      entry.controller.abort(error)
    }
  }

  /**
   * 取消所有会话中仍在执行的预审任务。
   * @param reason - 传给各任务的取消错误消息。
   */
  abortAll(reason = 'auto-review: integration disposed'): void {
    const error = new Error(reason)
    for (const controller of [...this.activeControllers]) {
      controller.abort(error)
    }
    this.activeControllers.clear()
  }
}
