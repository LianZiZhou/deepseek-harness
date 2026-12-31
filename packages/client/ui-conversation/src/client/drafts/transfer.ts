/** 把一份未发送的草稿从一个 Session 的输入框移到另一个。 */
import type { DraftInput, DraftSnapshot } from '../contract/draft-editor.ts'
import type { DraftAttachmentId, InputState } from '../contract/input.ts'
import { isBlankDraft, isDraftFrozen } from '../draft.ts'

/** 移动、接管和删除草稿所用到的输入 shell 成员。 */
export interface DraftShell {
  readonly snapshot: Pick<InputState, 'phase' | 'attachmentIds'>
  /** 用户自己的草稿；放进输入框、用户还没有碰过的文字不算。 */
  readonly ownDraft: DraftSnapshot
  setDraft(text: DraftInput): void
  addAttachments(ids: readonly DraftAttachmentId[]): boolean
  removeAttachment(id: DraftAttachmentId): boolean
  cancelRevision(): void
}

/**
 * 判断输入框是否有一份值得保留的草稿。
 * @param shell - Session 的输入 shell。
 * @returns 有用户写下的非空白文本或附件时为 true。
 */
export function holdsDraft(shell: DraftShell): boolean {
  return !isBlankDraft(shell.ownDraft) || shell.snapshot.attachmentIds.length > 0
}

/** 草稿移动的结果：`kept` 表示目标已有草稿，两边都没有改动。 */
export type DraftMove = 'moved' | 'kept' | 'nothing'

/**
 * 把来源的文本、引用、引用块和附件移到目标，绝不覆盖目标已有的草稿。
 * @param from - 来源输入框；提交进行中的草稿留给正在接收它的 Session。
 * @param to - 目标输入框。
 * @param rebind - 让目标 Session 重新登记移过去的附件，在来源放手之前调用。
 * @returns 移动结果。
 */
export function moveDraft(
  from: DraftShell, to: DraftShell, rebind: (ids: readonly DraftAttachmentId[]) => void,
): DraftMove {
  const { attachmentIds, phase } = from.snapshot
  const draft = from.ownDraft
  if (isDraftFrozen(phase) || !holdsDraft(from)) return 'nothing'
  if (holdsDraft(to)) return 'kept'
  if (attachmentIds.length > 0) {
    if (!to.addAttachments(attachmentIds)) return 'kept'
    rebind(attachmentIds)
  }
  if (draft.text !== '') {
    to.setDraft(draft)
    from.setDraft('')
  }
  for (const id of attachmentIds) from.removeAttachment(id)
  return 'moved'
}
