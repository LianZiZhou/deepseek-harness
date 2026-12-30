/**
 * Workspace grouping extension point: the group records a grouping plugin
 * provides to the Workspace browser, and the pure projections the browser
 * derives from them. Without a provider the browser shows no groups.
 * @see [Workspace groups](../../README.md#workspace-groups)
 */
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceDelegation } from '@deepseek-ai/dsh-tool-session-control/types'
import { TextSearchIndex, type SearchKeys } from '@deepseek-ai/dsh-util-text-search'

/** Opaque identity of one user-defined Workspace group. */
export type WorkspaceGroupId = Branded<'WorkspaceGroupId'>

/** One user-defined group of Workspaces and Sessions outside every Workspace, in the provider's order. */
export interface WorkspaceGroupView {
  readonly id: WorkspaceGroupId
  /** Non-blank display title chosen by the user. */
  readonly title: string
  /** 仅在分组提供方已确认开启协作时显示委派，缺省为关闭。 */
  readonly collaboration?: boolean
  /** Member Workspaces; the browser lists them in the Host Workspace order. */
  readonly workspaceIds: readonly WorkspaceId[]
  /** Member Sessions outside every Workspace, in the group's saved order. */
  readonly sessionIds: readonly SessionId[]
}

/** One movable group member: a Workspace or a Session outside every Workspace. */
export type WorkspaceGroupMember =
  | { readonly kind: 'workspace'; readonly workspaceId: WorkspaceId }
  | { readonly kind: 'session'; readonly sessionId: SessionId }

/** Group records and membership writes supplied by a grouping plugin. */
export interface WorkspaceGroupingProvider {
  /** Current groups in display order; each member belongs to at most one group. */
  readonly groups: ObservableSnapshot<readonly WorkspaceGroupView[]>
  /**
   * Move members into one group, removing them from any other group, or out of every group.
   * @param members - members to move.
   * @param groupId - destination group, or null to leave every group; moved Sessions join after its Sessions.
   * @returns settlement after the provider stored the change; rejects when it was refused.
   */
  readonly assign: (members: readonly WorkspaceGroupMember[], groupId: WorkspaceGroupId | null) => Promise<void>
  /**
   * Save the order of one group's member Sessions.
   * @param groupId - group whose Sessions are reordered.
   * @param sessionIds - the group's member Sessions in their new order; ids that are not members are ignored.
   * @returns settlement after the provider stored the order; rejects when it was refused.
   */
  readonly orderSessions: (groupId: WorkspaceGroupId, sessionIds: readonly SessionId[]) => Promise<void>
}

/** Grouping facts the browser renders while a provider is registered. */
export interface WorkspaceGroupingState {
  readonly groups: readonly WorkspaceGroupView[]
  readonly assign: WorkspaceGroupingProvider['assign']
  readonly orderSessions: WorkspaceGroupingProvider['orderSessions']
}

/** Account key prefix of a group's member-Session order in drag state and row keys. */
export const GROUP_KEY_PREFIX = 'workspace-group:'

/**
 * Row and drag-account key of one group.
 * @param id - group identity.
 * @returns the key the browser uses for the group's header row and Session account.
 */
export function groupKeyOf(id: WorkspaceGroupId): string {
  return `${GROUP_KEY_PREFIX}${id}`
}

/** Owning group of each member; a member listed by several groups belongs to the first. */
export interface GroupMembership {
  readonly workspaces: ReadonlyMap<WorkspaceId, WorkspaceGroupId>
  readonly sessions: ReadonlyMap<SessionId, WorkspaceGroupId>
}

/**
 * Resolve the group that owns each member.
 * @param groups - groups in display order.
 * @returns member-to-group maps; earlier groups win a member listed twice.
 */
export function groupMembership(groups: readonly WorkspaceGroupView[]): GroupMembership {
  const workspaces = new Map<WorkspaceId, WorkspaceGroupId>()
  const sessions = new Map<SessionId, WorkspaceGroupId>()
  for (const group of groups) {
    for (const id of group.workspaceIds) if (!workspaces.has(id)) workspaces.set(id, group.id)
    for (const id of group.sessionIds) if (!sessions.has(id)) sessions.set(id, group.id)
  }
  return { workspaces, sessions }
}

/** 侧栏中的任务摘要与双方当前的工作区和会话名称。 */
export interface DelegationLink {
  readonly task: WorkspaceDelegation
  readonly source: string
  readonly target: string
}

/**
 * 仅保留两端仍在原协作分组、原工作区且可打开的主会话。每个接收会话只对应一项任务。
 * @param list - 主机列出的会话及其摘要。
 * @param workspaces - 当前工作区目录。
 * @param groups - 提供方确认的分组。
 * @param archivedSessionIds - 不能直接打开的归档会话。
 * @returns 按分组索引的可见委派，双端摘要先后更新时保留终态。
 */
export function groupDelegations(
  list: SessionListState,
  workspaces: readonly WorkspaceView[],
  groups: readonly WorkspaceGroupView[],
  archivedSessionIds: readonly SessionId[],
): ReadonlyMap<WorkspaceGroupId, readonly DelegationLink[]> {
  const result = new Map<WorkspaceGroupId, DelegationLink[]>()
  const enabled = new Set(groups.filter(group => group.collaboration).map(group => group.id))
  if (enabled.size === 0 || list.phase !== 'ready') return result

  const membership = groupMembership(groups).workspaces
  const archived = new Set(archivedSessionIds)
  const listed = new Set(list.ids)
  const endpoints = new Map<SessionId, { workspace: WorkspaceView; title: string }>()
  const tasks = new Map<SessionId, WorkspaceDelegation>()
  for (const workspace of workspaces) {
    const groupId = membership.get(workspace.workspaceId)
    if (groupId === undefined || !enabled.has(groupId)) continue
    for (const id of workspace.sessionIds) {
      const session = list.byId[id]
      if (!listed.has(id) || archived.has(id) || !session || session.blank
        || session.origin === 'subagent' || session.origin === 'side') continue
      endpoints.set(id, { workspace, title: session.displayTitle })
      for (const task of session.projectionValues?.workspaceDelegations ?? []) {
        if (task.groupId !== groupId || (task.sourceSessionId !== id && task.targetSessionId !== id)) continue
        if (!tasks.has(task.targetSessionId) || task.status !== 'accepted') tasks.set(task.targetSessionId, task)
      }
    }
  }
  for (const task of tasks.values()) {
    const source = endpoints.get(task.sourceSessionId)
    const target = endpoints.get(task.targetSessionId)
    if (source?.workspace.workspaceId !== task.sourceWorkspaceId || target?.workspace.workspaceId !== task.targetWorkspaceId
      || membership.get(task.sourceWorkspaceId) !== task.groupId || membership.get(task.targetWorkspaceId) !== task.groupId) continue
    const links = result.get(task.groupId) ?? []
    links.push({
      task,
      source: `${source.workspace.title} · ${source.title}`,
      target: `${target.workspace.title} · ${target.title}`,
    })
    result.set(task.groupId, links)
  }
  return result
}

/**
 * 按工作区和自定义分组划分侧栏中的游离会话，不受归档筛选和折叠状态影响。
 * @param list - 会话目录。
 * @param workspaces - 当前工作区。
 * @param grouping - 已注册的分组；没有分组插件时为空。
 * @returns 已分组的游离会话及未分组成员。
 */
export function looseSessions(
  list: SessionListState, workspaces: readonly WorkspaceView[], grouping: WorkspaceGroupingState | null,
): { groupedSessions: ReadonlyMap<SessionId, WorkspaceGroupId>; ungroupedMemberIds: readonly SessionId[] } {
  const accounted = new Set(workspaces.flatMap(workspace => workspace.sessionIds))
  const groupedSessions = new Map<SessionId, WorkspaceGroupId>()
  for (const [id, group] of groupMembership(grouping?.groups ?? []).sessions) {
    if (list.byId[id] !== undefined && !accounted.has(id)) groupedSessions.set(id, group)
  }
  const ungroupedMemberIds = list.ids.filter(id => list.byId[id] !== undefined && !accounted.has(id) && !groupedSessions.has(id))
  return { groupedSessions, ungroupedMemberIds }
}

/**
 * Search index over group titles in display order.
 * @param groups - groups in display order.
 * @returns the index whose search ranks title prefixes, substrings, then fuzzy matches, group order on ties.
 */
export function groupSearchIndex(groups: readonly WorkspaceGroupView[]): TextSearchIndex<WorkspaceGroupView> {
  return new TextSearchIndex(groups, (group): SearchKeys => ({ fuzzy: [group.title] }))
}
