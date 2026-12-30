/** Display facts of group members and of the Workspaces and Sessions that can join a group. */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { WorkspaceGroupRecord } from '../types.ts'
import type { GroupMemberRef } from './operations.ts'

/** One member or candidate row. */
export interface MemberRow {
  readonly ref: GroupMemberRef
  /** Workspace title or Session title; empty for an unnamed Session. */
  readonly title: string
  /** Workspace path; absent for Sessions. */
  readonly detail?: string
  /** The Workspace or Session no longer exists, or the Session joined a Workspace. */
  readonly missing: boolean
  /** Group the candidate currently belongs to, if any. */
  readonly groupId?: string
}

/**
 * Stable key of one member.
 * @param ref - the member.
 * @returns `workspace:<id>` or `session:<id>`.
 */
export function memberKey(ref: GroupMemberRef): string {
  return `${ref.kind}:${ref.id}`
}

/** Sessions outside every Workspace that a group can hold: listed, ordinary, non-blank, and unarchived. */
function ungroupedSessionIds(workspaces: WorkspaceSnapshot, sessions: SessionListState): Set<string> {
  const accounted = new Set<string>(workspaces.items.flatMap(workspace => workspace.sessionIds))
  const archived = new Set<string>(workspaces.archivedSessionIds)
  return new Set(sessions.ids.filter((id) => {
    const summary = sessions.byId[id]
    return summary !== undefined && !summary.blank && summary.origin !== 'subagent' && summary.origin !== 'side'
      && !accounted.has(id) && !archived.has(id)
  }))
}

/**
 * Rows of one group's members in stored order: Workspaces first, then Sessions.
 * @param record - the group.
 * @param workspaces - current Workspace snapshot.
 * @param sessions - current Session list.
 * @returns member rows; a member whose Workspace or Session is gone, or whose Session joined a Workspace, is missing.
 */
export function groupMemberRows(
  record: WorkspaceGroupRecord,
  workspaces: WorkspaceSnapshot,
  sessions: SessionListState,
): MemberRow[] {
  const byWorkspace = new Map<string, WorkspaceSnapshot['items'][number]>(
    workspaces.items.map(workspace => [workspace.workspaceId, workspace]),
  )
  const accounted = new Set<string>(workspaces.items.flatMap(workspace => workspace.sessionIds))
  return [
    ...record.workspaceIds.map((id): MemberRow => {
      const workspace = byWorkspace.get(id)
      return workspace === undefined
        ? { ref: { kind: 'workspace', id }, title: id, missing: true }
        : { ref: { kind: 'workspace', id }, title: workspace.title, detail: workspace.path, missing: false }
    }),
    ...record.sessionIds.map((id): MemberRow => {
      const summary: SessionSummary | undefined = sessions.byId[brandString<SessionId>(id)]
      return { ref: { kind: 'session', id }, title: summary?.title?.trim() ?? '', missing: summary === undefined || accounted.has(id) }
    }),
  ]
}

/**
 * Workspaces and Sessions outside every Workspace that can join a group, with the group each now belongs to.
 * @param target - the group members join; its own members are left out.
 * @param records - every group.
 * @param workspaces - current Workspace snapshot.
 * @param sessions - current Session list.
 * @returns Workspace candidates in Host order and Session candidates in list order.
 */
export function memberCandidates(
  target: string,
  records: readonly WorkspaceGroupRecord[],
  workspaces: WorkspaceSnapshot,
  sessions: SessionListState,
): { readonly workspaces: readonly MemberRow[]; readonly sessions: readonly MemberRow[] } {
  const owner = new Map<string, string>()
  for (const record of records) {
    for (const id of record.workspaceIds) if (!owner.has(`workspace:${id}`)) owner.set(`workspace:${id}`, record.id)
    for (const id of record.sessionIds) if (!owner.has(`session:${id}`)) owner.set(`session:${id}`, record.id)
  }
  const groupOf = (ref: GroupMemberRef): { groupId?: string } => {
    const groupId = owner.get(memberKey(ref))
    return groupId === undefined ? {} : { groupId }
  }
  const loose = ungroupedSessionIds(workspaces, sessions)
  return {
    workspaces: workspaces.items.flatMap((workspace) => {
      const ref: GroupMemberRef = { kind: 'workspace', id: workspace.workspaceId }
      const row = { ref, title: workspace.title, detail: workspace.path, missing: false, ...groupOf(ref) }
      return row.groupId === target ? [] : [row]
    }),
    sessions: sessions.ids.flatMap((id) => {
      if (!loose.has(id)) return []
      const ref: GroupMemberRef = { kind: 'session', id }
      const row = { ref, title: sessions.byId[id]?.title?.trim() ?? '', missing: false, ...groupOf(ref) }
      return row.groupId === target ? [] : [row]
    }),
  }
}
