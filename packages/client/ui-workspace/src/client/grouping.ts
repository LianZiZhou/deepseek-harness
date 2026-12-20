/**
 * Workspace grouping extension point: the group records a grouping plugin
 * provides to the Workspace browser, and the pure projections the browser
 * derives from them. Without a provider the browser shows no groups.
 * @see [Workspace groups](../../README.md#workspace-groups)
 */
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { TextSearchIndex, type SearchKeys } from '@deepseek-ai/dsh-util-text-search'

/** Opaque identity of one user-defined Workspace group. */
export type WorkspaceGroupId = Branded<'WorkspaceGroupId'>

/** One user-defined group of Workspaces and Sessions outside every Workspace, in the provider's order. */
export interface WorkspaceGroupView {
  readonly id: WorkspaceGroupId
  /** Non-blank display title chosen by the user. */
  readonly title: string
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

/**
 * Search index over group titles in display order.
 * @param groups - groups in display order.
 * @returns the index whose search ranks title prefixes, substrings, then fuzzy matches, group order on ties.
 */
export function groupSearchIndex(groups: readonly WorkspaceGroupView[]): TextSearchIndex<WorkspaceGroupView> {
  return new TextSearchIndex(groups, (group): SearchKeys => ({ fuzzy: [group.title] }))
}
