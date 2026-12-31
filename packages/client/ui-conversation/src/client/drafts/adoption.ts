/** 草稿按 Workspace 分开时，让打开的空白新会话接管同一 Workspace 里已有的未发送草稿。 */
import type { ISessions, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { IWorkspaces } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { DraftAttachmentId } from '../contract/input.ts'
import { isBlankDraft, isDraftFrozen } from '../draft.ts'
import { clearStoredDraft } from '../stores.ts'
import type { DraftLibrary, SavedDraft } from './library.ts'
import { holdsDraft, moveDraft, type DraftShell } from './transfer.ts'

/** 接管草稿所需的列表、输入 shell 和设置。 */
export interface DraftAdoptionPorts {
  readonly sessions: Pick<ISessions, 'list'>
  readonly workspaces: Pick<IWorkspaces, 'list'>
  /** 草稿是否按 Workspace 分开。 */
  readonly separate: ObservableSnapshot<boolean>
  readonly library: DraftLibrary
  /** 查询已有的输入 shell，不新建。 */
  readonly live: (id: SessionId) => DraftShell | undefined
  /** 取得主视图 Session 的输入 shell；Session 尚未被持有时为 undefined。 */
  readonly target: (id: SessionId) => DraftShell | undefined
  readonly rebind: (id: SessionId, attachments: readonly DraftAttachmentId[]) => void
}

/**
 * 主视图每打开一个 Session 只判断一次，所以用户清空草稿后，不会再冒出另一份。
 * 判断会等到 Session 和 Workspace 列表就绪、并能查到该 Session 所属的 Workspace。
 */
export class DraftAdoption {
  private opened: SessionId | undefined
  private pending = false
  private scheduled = false

  /** @param ports - 列表、输入 shell 和设置。 */
  constructor(private readonly ports: DraftAdoptionPorts) {}

  /**
   * 开始跟随主视图。
   * @returns 停止跟随的函数。
   */
  start(): () => void {
    let stopped = false
    // 导航会先持有新 Session 再放开旧的，等它完成后主视图才只剩一个 Session。
    const schedule = (): void => {
      if (this.scheduled) return
      this.scheduled = true
      queueMicrotask(() => {
        this.scheduled = false
        if (!stopped) this.evaluate()
      })
    }
    const stops = [this.ports.sessions.list.subscribe(schedule), this.ports.workspaces.list.subscribe(schedule)]
    schedule()
    return () => {
      stopped = true
      for (const stop of stops) stop()
    }
  }

  private evaluate(): void {
    const { byId, ids, phase } = this.ports.sessions.list.getSnapshot()
    const main = Object.values(byId).find(row => (row.retainedBy.mainView ?? 0) > 0)
    if (main?.id !== this.opened) {
      this.opened = main?.id
      this.pending = true
    }
    if (main === undefined || !this.pending) return
    if (!this.ports.separate.getSnapshot()) {
      this.pending = false
      return
    }
    const workspaces = this.ports.workspaces.list.getSnapshot()
    const members = workspaces.items.find(item => item.sessionIds.includes(main.id))?.sessionIds
    const to = this.ports.target(main.id)
    if (phase !== 'ready' || workspaces.phase !== 'ready' || members === undefined || to === undefined) return
    this.pending = false
    if (!main.blank || isDraftFrozen(to.snapshot.phase) || holdsDraft(to)) return
    // 已删除或在回收站里的 Session 不在列表中，已归档的另有名单。
    const candidates = new Set(ids.filter(id => id !== main.id && members.includes(id)))
    for (const id of workspaces.archivedSessionIds) candidates.delete(id)
    const [source] = this.ports.library.getSnapshot()
      .filter(({ sessionId }) => candidates.has(sessionId) && this.isAvailable(byId[sessionId]))
      .toSorted(byLastEdit)
    if (source !== undefined) this.take(source, main.id, to)
  }

  /** 判断候选 Session 是否为未发送的普通会话，且没有提交占用着草稿。侧边会话等子会话的草稿属于它的父会话。 */
  private isAvailable(row: SessionSummary | undefined): boolean {
    if (row === undefined || !row.blank || row.running || row.origin !== undefined) return false
    const shell = this.ports.live(row.id)
    return shell === undefined || (!isDraftFrozen(shell.snapshot.phase) && !isBlankDraft(shell.draftSnapshot))
  }

  private take(source: SavedDraft, id: SessionId, to: DraftShell): void {
    const from = this.ports.live(source.sessionId)
    if (from === undefined) to.setDraft(source.draft)
    else if (moveDraft(from, to, (attachments) => { this.ports.rebind(id, attachments) }) !== 'moved') return
    // 来源的输入框可能没有挂载，这时清空它不会写入存储。
    clearStoredDraft(source.sessionId)
    this.ports.library.changed()
  }
}

/**
 * 按最后编辑时间从新到旧比较；没有时间戳的旧草稿排在最后。
 * @param left - 一份草稿。
 * @param right - 另一份草稿。
 * @returns 排序比较值。
 */
export function byLastEdit(left: Pick<SavedDraft, 'updatedAt'>, right: Pick<SavedDraft, 'updatedAt'>): number {
  return (right.updatedAt ?? 0) - (left.updatedAt ?? 0)
}
