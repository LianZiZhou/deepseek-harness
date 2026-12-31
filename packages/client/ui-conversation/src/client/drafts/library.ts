/** 本设备保存的全部草稿：一个随本页和其他标签页变化的列表，以及删除操作。 */
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { DraftSnapshot } from '../contract/draft-editor.ts'
import type { DraftAttachmentId } from '../contract/input.ts'
import { isDraftFrozen } from '../draft.ts'
import { clearStoredDraft, isConversationKey, listStoredDrafts, type StoredDraft } from '../stores.ts'
import type { DraftShell } from './transfer.ts'

/** 一份保存的草稿，附带本页输入框的状态。附件只存在于本页内存，不随草稿保存。 */
export interface SavedDraft extends StoredDraft {
  readonly attachments: number
  /** 提交是否正占用着草稿；这时不能删除它。 */
  readonly sending: boolean
}

/** 草稿库依赖的输入能力。 */
export interface DraftLibraryPorts {
  /** 查询已有的输入 shell，不新建。 */
  readonly live: (id: SessionId) => DraftShell | undefined
  /** 判断保存的文字是否是放进输入框、用户还没有碰过的。 */
  readonly isPlacedText: (id: SessionId, draft: DraftSnapshot) => boolean
  readonly releaseAttachment: (id: DraftAttachmentId) => void
}

/** 可观察的草稿列表。列表在读取时才从存储枚举，所以每次按键只会让缓存失效。 */
export class DraftLibrary implements ObservableSnapshot<readonly SavedDraft[]> {
  private cached: readonly SavedDraft[] | undefined
  private scheduled = false
  private readonly listeners = new Set<() => void>()

  /** @param ports - 输入 shell 的查询和附件释放。 */
  constructor(private readonly ports: DraftLibraryPorts) {}

  /** @returns 用户当前的全部非空草稿；没有变化时返回同一个数组。 */
  getSnapshot(): readonly SavedDraft[] {
    this.cached ??= listStoredDrafts().filter(({ sessionId, draft }) => !this.ports.isPlacedText(sessionId, draft)).map((draft) => {
      const live = this.ports.live(draft.sessionId)?.snapshot
      return { ...draft, attachments: live?.attachmentIds.length ?? 0, sending: live !== undefined && isDraftFrozen(live.phase) }
    })
    return this.cached
  }

  /**
   * 观察草稿列表的变化。
   * @param listener - 同一轮的多次变化合并为一次调用。
   * @returns 取消观察的函数。
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** 标记草稿或附件已变化。输入状态先于存储写入发布，所以等本轮结束后再通知。 */
  changed(): void {
    this.cached = undefined
    if (this.scheduled) return
    this.scheduled = true
    queueMicrotask(() => {
      this.scheduled = false
      this.cached = undefined
      for (const listener of [...this.listeners]) listener()
    })
  }

  /**
   * 跟随其他标签页写入的草稿。
   * @returns 停止跟随的函数。
   */
  followOtherTabs(): () => void {
    const onStorage = ({ key }: StorageEvent): void => {
      // key 为 null 表示整个存储被清空。
      if (key === null || isConversationKey(key)) this.changed()
    }
    window.addEventListener('storage', onStorage)
    return () => { window.removeEventListener('storage', onStorage) }
  }

  /**
   * 删除草稿，保留各 Session 的 View 选择和跳转请求。输入框一并清空，避免它把草稿写回来。
   * @param ids - 要删除草稿的 Session。
   * @returns 因提交进行中而保留草稿的 Session。
   */
  remove(ids: readonly SessionId[]): readonly SessionId[] {
    const kept: SessionId[] = []
    for (const id of ids) {
      const shell = this.ports.live(id)
      if (shell !== undefined) {
        if (isDraftFrozen(shell.snapshot.phase)) {
          kept.push(id)
          continue
        }
        for (const attachment of shell.snapshot.attachmentIds) {
          if (shell.removeAttachment(attachment)) this.ports.releaseAttachment(attachment)
        }
        shell.cancelRevision()
        shell.setDraft('')
      }
      clearStoredDraft(id)
    }
    this.changed()
    return kept
  }
}
