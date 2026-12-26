/**
 * 工作区和未分组标题共用的会话管理面板、回收站及批量命令。
 * @see [All sessions](../../../README.md#all-sessions)
 */
import type {
  HostObservable, InjectFace, PropsLocale, PropsRuntime,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionActivity, WorkspaceId, WorkspaceTrashListItem } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionSearchItem } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceGroupingState } from '../grouping.ts'
// Type-only: the `main` slot declaration this page registers into.
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'

/** Which list the page shows. */
export type SessionsPanelView = 'sessions' | 'trash'

/** 未分组不使用工作区标识。 */
export type SessionsScope =
  | { readonly kind: 'workspace'; readonly workspaceId: WorkspaceId }
  | { readonly kind: 'ungrouped' }

/** 每次从标题菜单打开面板时重置搜索、选择和待确认的命令。 */
export interface SessionsPanelTarget {
  readonly scope: SessionsScope
  readonly view: SessionsPanelView
  readonly opening: number
  readonly confirm?: SessionBulkPlan
}

/** 面板批量操作。 */
export type SessionBulkAction = 'archive' | 'unarchive' | 'trash' | 'export' | 'pin' | 'unpin'

/** 确认时固定作用域和候选项，执行时只可缩小范围。 */
export interface SessionBulkPlan {
  readonly scope: SessionsScope
  readonly action: SessionBulkAction
  readonly sessionIds: readonly SessionId[]
  readonly skipped: readonly SessionId[]
}

/** 逐项列出未改变的会话；失败时保留主机诊断。 */
export type SessionBulkIssue =
  | { readonly kind: 'skipped'; readonly id: SessionId }
  | { readonly kind: 'failed'; readonly id: SessionId; readonly message: string }

/** 一次批量操作的最终结果。 */
export interface SessionBulkResult {
  readonly kind: 'done'
  readonly count: number
  readonly issues: readonly SessionBulkIssue[]
}

/** One Session a bulk action found running, with the work that would stop. */
export interface SessionBulkActiveEntry {
  readonly sessionId: SessionId
  readonly activity: readonly SessionActivity[]
}

/** 活动拒绝不会产生写入，只有再次确认才允许停止工作。 */
export type SessionBulkOutcome =
  | SessionBulkResult
  | { readonly kind: 'active'; readonly sessions: readonly SessionBulkActiveEntry[]; readonly plan: SessionBulkPlan }

/** The trash as the page last read it. */
export type SessionsTrashState =
  | { readonly phase: 'loading' }
  | { readonly phase: 'error'; readonly message: string }
  | {
    readonly phase: 'ready'
    /** Trashed Sessions, most recently trashed first. */
    readonly items: readonly WorkspaceTrashListItem[]
    /** 本次未分组操作移入且仍匹配时间戳的记录。 */
    readonly recent: readonly SessionId[]
    /** Whole days a trashed Session stays restorable; `0` when automatic purging is disabled. */
    readonly retentionDays: number
  }

/** Host actions and plugin-private state the page reads through its registration. */
export type SessionsPanelInjected = {
  hooks: {
    /** 菜单首次打开面板前没有目标。 */
    panelTarget: HostObservable<SessionsPanelTarget | null>
    workspaceGrouping: HostObservable<WorkspaceGroupingState | null>
    /** Whether a Session exporter is registered through `UiWorkspace.registerSessionExport`. */
    exportAvailable: HostObservable<boolean>
    /** The trash, read again each time the Trash view opens and after each restore or purge. */
    trash: HostObservable<SessionsTrashState>
  }
  /** Switch between the Sessions and Trash views. */
  setView: (view: SessionsPanelView) => void
  /** Leave the page for the Conversation. */
  closePanel: () => void
  /** Open one unarchived Session in the Conversation. */
  open: (sessionId: SessionId) => void
  /**
   * Content-search the named Sessions; every hit among them is returned. While the Host index is still reading
   * Sessions, the search repeats and `onPartial` receives the hits found so far.
   * @returns the hits, best match first; rejects when the Host search fails or is unavailable.
   */
  searchContent: (
    query: string,
    sessionIds: readonly SessionId[],
    signal: AbortSignal,
    onPartial: (items: readonly SessionSearchItem[]) => void,
  ) => Promise<readonly SessionSearchItem[]>
  /** The most Sessions one content search may name. */
  searchScopeMaxSessions: number
  /** 固定本次选择及已知不可执行的项目。 */
  prepareBulk: (scope: SessionsScope, action: SessionBulkAction, ids: readonly SessionId[]) => SessionBulkPlan
  /** 执行前重新校验会话归属和权限。 */
  runBulk: (plan: SessionBulkPlan, stopActivity?: readonly SessionBulkActiveEntry[]) => Promise<SessionBulkOutcome>
  /** 仅恢复仍与本次未分组移入记录相符的条目。刷新列表失败不改变已恢复的数量。 */
  restoreRecent: (ids: readonly SessionId[]) => Promise<SessionBulkResult>
  /** Read the trash again after a failed read. */
  refreshTrash: () => void
  /** 恢复一条会话并重新读取回收站和会话列表。主机拒绝恢复时才报告写入失败。 */
  restoreSession: (sessionId: SessionId) => Promise<void>
  /** Permanently delete one trashed Session and reread the trash; rejects with the Host refusal. */
  purgeSession: (sessionId: SessionId) => Promise<void>
}

/** Complete props of the Workspace Sessions page. */
export type SessionsPanelProps =
  PropsRuntime<'main'>
  & InjectFace<SessionsPanelInjected>
  & PropsLocale<'workspace'>
