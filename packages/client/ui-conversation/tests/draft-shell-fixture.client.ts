/** 内存里的输入 shell，供移动、接管和删除草稿的 spec 使用。 */
import type { DraftInput, DraftSnapshot } from '../src/client/contract/draft-editor.ts'
import type { DraftAttachmentId, InputState } from '../src/client/contract/input.ts'
import { resolveDraftInput } from '../src/client/draft.ts'
import type { DraftShell } from '../src/client/drafts/transfer.ts'

/** 与真实 shell 一样：提交进行中时拒绝修改附件。 */
export class FakeDraftShell implements DraftShell {
  draftSnapshot: DraftSnapshot
  attachmentIds: readonly DraftAttachmentId[]
  phase: InputState['phase'] = 'plain'
  revisionsCancelled = 0
  /** 放进输入框、用户还没有碰过的文字。 */
  placed: string | undefined

  constructor(draft: DraftInput = '', attachments: readonly string[] = []) {
    this.draftSnapshot = resolveDraftInput(draft)
    this.attachmentIds = attachments as readonly DraftAttachmentId[]
  }

  get snapshot(): DraftShell['snapshot'] {
    return { phase: this.phase, attachmentIds: this.attachmentIds }
  }

  get ownDraft(): DraftSnapshot {
    return this.draftSnapshot.text === this.placed ? resolveDraftInput('') : this.draftSnapshot
  }

  setDraft(text: DraftInput): void { this.draftSnapshot = resolveDraftInput(text) }

  addAttachments(ids: readonly DraftAttachmentId[]): boolean {
    if (this.phase !== 'plain') return false
    this.attachmentIds = [...this.attachmentIds, ...ids]
    return true
  }

  removeAttachment(id: DraftAttachmentId): boolean {
    const left = this.attachmentIds.filter(candidate => candidate !== id)
    const removed = left.length !== this.attachmentIds.length
    this.attachmentIds = left
    return removed
  }

  cancelRevision(): void { this.revisionsCancelled += 1 }
}
