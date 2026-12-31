/** 向 Host 要一个新会话的完整结果。只采用最新一次请求的答复；等待期间保留上一次的结果。 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionDefaultsPreview, SessionDefaultsPreviewRequest } from '@deepseek-ai/dsh-session-defaults/types'
import { deepEqualJson } from '@deepseek-ai/dsh-util-values'

/** 预览请求。 */
export type PreviewRequest = SessionDefaultsPreviewRequest

/** 最终结果的状态。 */
export interface FinalResultState {
  readonly status: 'loading' | 'ready' | 'error'
  /** 最近一次成功的结果。 */
  readonly value: SessionDefaultsPreview | null
  /** `value` 回答的请求。 */
  readonly answered: PreviewRequest | null
  /** 请求失败时 Host 给出的说明。 */
  readonly error: string | null
}

/** 连续修改时，停下这么久才请求。 */
const DELAY_MS = 300

const EMPTY: FinalResultState = { status: 'loading', value: null, answered: null, error: null }

/** 请求并保存最终结果。 */
export class FinalResultController {
  /** 部件订阅的状态。 */
  readonly store: SnapshotStore<FinalResultState> = createSnapshotStore(EMPTY)

  private request: PreviewRequest | undefined
  private asking = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private changedAt = Number.NEGATIVE_INFINITY

  /**
   * @param ctx - 带有 `remote.sessionDefaults` 的插件上下文。
   * @param eager - 停顿之后的第一次修改立即请求，例如点一个开关；连续修改仍然等停下来。
   */
  constructor(private readonly ctx: ClientContext, private readonly eager = false) {}

  /**
   * 显示一个请求的结果。第一次立即请求，之后等修改停下来；与正在显示的相同时不重复请求。
   * @param request - 会话的位置和没有保存的草稿。
   */
  show(request: PreviewRequest): void {
    const previous = this.request
    if (deepEqualJson(previous, request)) return
    this.request = request
    const now = performance.now()
    const paused = this.eager && now - this.changedAt >= DELAY_MS
    this.changedAt = now
    this.ask(previous === undefined || paused ? 0 : DELAY_MS)
  }

  /** 重新请求正在显示的结果；没有显示时不做任何事。 */
  refresh(): void {
    if (this.request !== undefined) this.ask(0)
  }

  /** 不再显示；还在路上的答复会被丢弃。 */
  close(): void {
    this.request = undefined
    this.asking += 1
    clearTimeout(this.timer)
    this.store.set(EMPTY)
  }

  private ask(delay: number): void {
    const asking = ++this.asking
    clearTimeout(this.timer)
    this.store.set({ ...this.store.getSnapshot(), status: 'loading' })
    this.timer = setTimeout(() => { void this.run(asking) }, delay)
  }

  private async run(asking: number): Promise<void> {
    const { request } = this
    /* v8 ignore next -- 关闭时会取消定时器。 */
    if (request === undefined) return
    const result = await this.ctx.remote.sessionDefaults.preview(request)
    if (asking !== this.asking) return
    this.store.set(result.ok
      ? { status: 'ready', value: result.value, answered: request, error: null }
      : { ...this.store.getSnapshot(), status: 'error', error: result.error.message })
  }
}
