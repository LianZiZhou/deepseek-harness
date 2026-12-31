/** 设置页的数据：Host 上保存的各层，以及用户还没有保存的改动。改动留在这里，关闭设置再打开仍然在。 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { tidySettings } from '@deepseek-ai/dsh-session-defaults/resolve'
import type { SessionDefaultsSettings, SessionDefaultsView } from '@deepseek-ai/dsh-session-defaults/types'
import { deepEqualJson } from '@deepseek-ai/dsh-util-values'

/** 上一次保存为什么没有成功。 */
export type SaveProblem =
  /** 别处先保存了修改；只能重新载入后再改。 */
  | { readonly kind: 'conflict' }
  /** 其他原因；Host 说明了哪里不对时带上原文。 */
  | { readonly kind: 'failed'; readonly reason?: string }

/** 设置页的数据和读写状态。 */
export interface SessionDefaultsPageState {
  readonly status: 'loading' | 'ready' | 'error'
  /** 改动所依据的 Host 数据。 */
  readonly view: SessionDefaultsView | null
  /** 编辑后的各层；没有改动时与 `view` 相同。 */
  readonly draft: SessionDefaultsSettings | null
  readonly dirty: boolean
  readonly saving: boolean
  readonly problem: SaveProblem | null
}

/** 读取、编辑和保存各层默认值。 */
export class SessionDefaultsController {
  /** 页面订阅的状态。 */
  readonly store: SnapshotStore<SessionDefaultsPageState> = createSnapshotStore<SessionDefaultsPageState>({
    status: 'loading', view: null, draft: null, dirty: false, saving: false, problem: null,
  })

  /** 最近一次读取的编号；更早的读取返回后不再采用。 */
  private reading = 0

  /**
   * @param ctx - 带有 `remote.sessionDefaults` 的插件上下文。
   */
  constructor(private readonly ctx: ClientContext) {}

  /**
   * 读取 Host 上的各层。有未保存的改动时保留改动；若保存的内容已在别处变化，标记为冲突。
   * @returns 状态更新后完成。
   */
  async load(): Promise<void> {
    const reading = ++this.reading
    const result = await this.ctx.remote.sessionDefaults.read()
    // 保存期间不采用读到的内容：保存的结果更新，随后会再读一次。
    if (reading !== this.reading || this.store.getSnapshot().saving) return
    if (!result.ok) {
      this.set({ status: 'error' })
      return
    }
    const { value } = result
    const { view, draft, dirty } = this.store.getSnapshot()
    if (!dirty || view === null) {
      this.adopt(value)
      return
    }
    if (value.revision === view.revision) this.set({ status: 'ready', view: value })
    else if (deepEqualJson(tidySettings(value.settings), draft)) this.adopt(value)
    else this.set({ status: 'ready', problem: { kind: 'conflict' } })
  }

  /**
   * 修改草稿。
   * @param change - 由当前的各层得出新的各层。
   */
  edit(change: (settings: SessionDefaultsSettings) => SessionDefaultsSettings): void {
    const { view, draft, saving, problem } = this.store.getSnapshot()
    if (view === null || draft === null || !view.writable || saving) return
    const next = tidySettings(change(draft))
    this.set({
      draft: next,
      dirty: !deepEqualJson(next, tidySettings(view.settings)),
      problem: problem?.kind === 'conflict' ? problem : null,
    })
  }

  /**
   * 放弃改动，回到上次读到的内容；别处已经改过时重新读取。
   * @returns 恢复或读到新内容后完成。
   */
  async revert(): Promise<void> {
    const { view, problem } = this.store.getSnapshot()
    if (view !== null) this.adopt(view)
    if (problem?.kind === 'conflict') await this.load()
  }

  /**
   * 保存草稿。
   * @returns Host 答复后完成；失败时草稿不变。
   */
  async save(): Promise<void> {
    const { view, draft, dirty, saving, problem } = this.store.getSnapshot()
    if (view === null || draft === null || !dirty || saving || problem?.kind === 'conflict') return
    this.set({ saving: true, problem: null })
    const result = await this.ctx.remote.sessionDefaults.save({ settings: draft, expectedRevision: view.revision })
    if (result.ok) this.adopt(result.value)
    else {
      const { error } = result
      this.set({
        saving: false,
        problem: error.code === 'session-defaults/conflict'
          ? { kind: 'conflict' }
          : { kind: 'failed', ...error.code === 'session-defaults/invalid' ? { reason: error.details.reason } : {} },
      })
    }
    await this.load()
  }

  private adopt(view: SessionDefaultsView): void {
    this.set({ status: 'ready', view, draft: tidySettings(view.settings), dirty: false, saving: false, problem: null })
  }

  private set(patch: Partial<SessionDefaultsPageState>): void {
    this.store.set({ ...this.store.getSnapshot(), ...patch })
  }
}
