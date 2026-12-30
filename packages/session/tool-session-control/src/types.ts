/** 工作区委派的会话摘要。@module */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-session-projection/types'
import type { WorkspaceGroupId, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'

/** 每项任务对应一个独立的目标主会话。摘要不包含任务正文、回复或目录。 */
export interface WorkspaceDelegation {
  readonly groupId: WorkspaceGroupId
  readonly sourceWorkspaceId: WorkspaceId
  readonly targetWorkspaceId: WorkspaceId
  readonly sourceSessionId: SessionId
  readonly targetSessionId: SessionId
  readonly title: string
  readonly status: 'accepted' | 'completed' | 'failed'
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** 当前会话直接发起或接收的任务，不包含派生会话继承的记录。 */
    workspaceDelegations: readonly WorkspaceDelegation[]
  }
}
