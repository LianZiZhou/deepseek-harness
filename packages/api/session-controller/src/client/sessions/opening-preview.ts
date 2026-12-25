/** 主视图只保留一个短期预览，正式历史始终由 follow 独立加载。 */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionReference } from '../contract/sessions.ts'
import type { SessionRemote } from '../transport.ts'
import type { SessionListState } from './service.ts'

interface Intent {
  readonly id: SessionId
  readonly createdAt: number
  readonly controller: AbortController
  readonly expires: ReturnType<typeof setTimeout>
  opening?: SessionReference
  text?: string
  ready?: Promise<void>
}

/** 在同一连接内把一次悬停请求交给对应的首次打开。 */
export class OpeningPreview {
  private current: Intent | undefined

  /**
   * @param remote - 只读取当前授权会话的主机快照。
   * @param list - 当前会话身份与主视图载入提示。
   */
  constructor(private readonly remote: SessionRemote, private readonly list: SnapshotStore<SessionListState>) {}

  /**
   * 预读会话快照。同一会话的打开请求可复用尚未过期的预读结果。
   * @param id - 当前指向或打开的会话。
   * @param opening - 只有主视图持有的打开请求才允许展示预览。
   * @returns 独立预读的完成信号，调用者无需等待它再打开历史。
   */
  prepare(id: SessionId, opening?: SessionReference): Promise<void> {
    const row = this.list.getSnapshot().byId[id]
    let intent = this.current
    if (opening === undefined && intent?.opening !== undefined) return Promise.resolve()
    if (intent !== undefined && (intent.id !== id || intent.createdAt !== row?.createdAt)) {
      this.clear()
      intent = undefined
    }
    if (row === undefined || row.blank || row.createdAt === undefined || row.formatStatus !== 'current'
      || row.origin === 'subagent' || row.origin === 'side' || row.parentId !== undefined) return Promise.resolve()
    if (intent === undefined) {
      intent = {
        id, createdAt: row.createdAt, controller: new AbortController(),
        // 临时文本不能跨越一次短暂的导航意图长期驻留。
        expires: setTimeout(() => { this.clear(id) }, 5000),
      }
      this.current = intent
      intent.ready = this.load(intent)
    }
    if (opening !== undefined) {
      intent.opening = opening
      const retire = (): void => { if (this.current?.opening === opening) this.clear(id) }
      void opening.ready.then(retire, retire)
      this.publish(intent)
    }
    return intent.ready ?? Promise.resolve()
  }

  /**
   * 取消预读并撤下对应的预览。
   * @param id - 只清除该会话；不传时取消整个连接的意图。
   */
  clear(id?: SessionId): void {
    const intent = this.current
    if (intent === undefined || (id !== undefined && id !== intent.id)) return
    this.current = undefined
    clearTimeout(intent.expires)
    intent.controller.abort()
    const state = this.list.getSnapshot()
    if (state.openingPreview !== undefined) {
      const { openingPreview: _discarded, ...rest } = state
      this.list.set(rest)
    }
  }

  private async load(intent: Intent): Promise<void> {
    const { signal } = intent.controller
    try {
      const result = await this.remote.preview(intent.id, signal)
      if (signal.aborted || this.current !== intent) return
      if (result.ok && result.value?.createdAt === intent.createdAt) {
        intent.text = result.value.text
        this.publish(intent)
      }
    } catch (error: unknown) {
      // 可选预览失败不影响权威历史，禁止将正文写入日志。
      if (!signal.aborted) console.warn('[session-controller] Preview unavailable', error instanceof Error ? error.name : 'unknown')
    }
  }

  private publish(intent: Intent): void {
    if (intent.opening === undefined || intent.text === undefined) return
    const state = this.list.getSnapshot()
    if (state.byId[intent.id]?.createdAt !== intent.createdAt) return
    this.list.set({ ...state, openingPreview: { sessionId: intent.id, text: intent.text } })
  }
}
