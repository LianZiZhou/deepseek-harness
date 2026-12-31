/** 换代期间暂停定时投递：旧代在移交前排空，新代在恢复完成前不开始。 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-schedule'
import { DesktopUpdateTaskError } from './update-task-error.ts'

/** 一个 Host 对定时投递的暂停；没有加载 Schedule 时所有操作都不生效。 */
export class ScheduleHold {
  /** 最近一次暂停；其 Promise 在此前接受的投递和写入落盘后完成。 */
  private held: Promise<() => void> | undefined

  /**
   * @param ctx - 已启动的 Host context。
   * @param drainMs - 等待已接受投递的毫秒数上限。
   */
  constructor(private readonly ctx: Context, private readonly drainMs: number) {}

  /** 是否有未释放的暂停。 */
  get active(): boolean { return this.held !== undefined }

  /**
   * 暂停新投递并等待已接受的投递和管理写入。已暂停时再次排空，期间不恢复投递。
   * @returns 全部落盘之后。
   * @throws 排空失败的原因，或超时的 {@link DesktopUpdateTaskError}；暂停由 {@link release} 结束。
   */
  async drain(): Promise<void> {
    const schedule = this.ctx.get('schedule')
    if (schedule === undefined) return
    const earlier = this.held
    const held = this.held = schedule.holdForHandoff()
    releaseWhenReady(earlier)
    const expired = Promise.withResolvers<never>()
    const timer = setTimeout(() => {
      expired.reject(new DesktopUpdateTaskError('desktop update: a scheduled delivery is still running', 'DESKTOP_UPDATE_SCHEDULE_PENDING'))
    }, this.drainMs)
    try { await Promise.race([held, expired.promise]) }
    finally { clearTimeout(timer) }
  }

  /** 恢复投递；仍在排空的暂停在排空后立即释放。 */
  release(): void {
    const { held } = this
    this.held = undefined
    releaseWhenReady(held)
  }
}

function releaseWhenReady(held: Promise<() => void> | undefined): void {
  // 失败的暂停没有可释放的内容，原因已交给 drain 的调用方。
  void held?.then((release) => { release() }, () => {})
}

/**
 * 让新代的定时投递等到恢复完成。必须在加载 Schedule 之前调用；放行后重新加载 Schedule 会立即开始投递。
 * @param ctx - 尚未加载配置行的 Host context，它的销毁会移除监听器。
 * @returns 幂等的放行函数。
 */
export function holdScheduleStart(ctx: Context): () => void {
  const released = Promise.withResolvers<void>()
  ctx.on('schedule/start', async (next) => {
    await released.promise
    await next()
  })
  return () => { released.resolve() }
}
