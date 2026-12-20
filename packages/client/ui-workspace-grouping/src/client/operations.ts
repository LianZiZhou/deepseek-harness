/**
 * Pure edits of the stored group list. Every edit returns a new list in which each member belongs to at most one
 * group; the input list is never modified.
 */
import type { WorkspaceGroupRecord } from '../types.ts'

/** One member of a group: a Workspace or a Session outside every Workspace. */
export type GroupMemberRef =
  | { readonly kind: 'workspace'; readonly id: string }
  | { readonly kind: 'session'; readonly id: string }

function without(record: WorkspaceGroupRecord, members: readonly GroupMemberRef[]): WorkspaceGroupRecord {
  const workspaces = new Set(members.flatMap(member => member.kind === 'workspace' ? [member.id] : []))
  const sessions = new Set(members.flatMap(member => member.kind === 'session' ? [member.id] : []))
  return {
    ...record,
    workspaceIds: record.workspaceIds.filter(id => !workspaces.has(id)),
    sessionIds: record.sessionIds.filter(id => !sessions.has(id)),
  }
}

/**
 * Keep the first listing of every group id and member, dropping later duplicates.
 * @param records - stored groups, possibly edited by hand.
 * @returns groups in which every id and member appears once.
 */
export function normalizeGroups(records: readonly WorkspaceGroupRecord[]): WorkspaceGroupRecord[] {
  const ids = new Set<string>()
  const workspaces = new Set<string>()
  const sessions = new Set<string>()
  const firstListings = (members: readonly string[], seen: Set<string>): string[] => {
    const kept: string[] = []
    for (const id of members) {
      if (seen.has(id)) continue
      seen.add(id)
      kept.push(id)
    }
    return kept
  }
  const result: WorkspaceGroupRecord[] = []
  for (const record of records) {
    if (ids.has(record.id)) continue
    ids.add(record.id)
    result.push({
      ...record,
      workspaceIds: firstListings(record.workspaceIds, workspaces),
      sessionIds: firstListings(record.sessionIds, sessions),
    })
  }
  return result
}

/**
 * Append a group.
 * @param records - current groups.
 * @param id - new group identity.
 * @param title - non-blank title.
 * @param members - members that move into the new group.
 * @returns groups with the new group last.
 */
export function createGroup(
  records: readonly WorkspaceGroupRecord[],
  id: string,
  title: string,
  members: readonly GroupMemberRef[] = [],
): WorkspaceGroupRecord[] {
  return [...records.map(record => without(record, members)), {
    id,
    title,
    workspaceIds: members.flatMap(member => member.kind === 'workspace' ? [member.id] : []),
    sessionIds: members.flatMap(member => member.kind === 'session' ? [member.id] : []),
  }]
}

/**
 * Rename one group.
 * @param records - current groups.
 * @param id - renamed group.
 * @param title - non-blank title.
 * @returns groups with the title replaced; unchanged when the group is absent.
 */
export function renameGroup(records: readonly WorkspaceGroupRecord[], id: string, title: string): WorkspaceGroupRecord[] {
  return records.map(record => record.id === id ? { ...record, title } : record)
}

/**
 * Delete groups; their members return to the ungrouped list.
 * @param records - current groups.
 * @param ids - deleted groups.
 * @returns the remaining groups.
 */
export function deleteGroups(records: readonly WorkspaceGroupRecord[], ids: readonly string[]): WorkspaceGroupRecord[] {
  const removed = new Set(ids)
  return records.filter(record => !removed.has(record.id))
}

/**
 * Move members into one group, appending them after its current members, or out of every group.
 * @param records - current groups.
 * @param members - moved members.
 * @param id - destination group, or null to leave every group.
 * @returns groups with the members moved; members leave every group when the destination is absent.
 */
export function assignMembers(
  records: readonly WorkspaceGroupRecord[],
  members: readonly GroupMemberRef[],
  id: string | null,
): WorkspaceGroupRecord[] {
  return records.map((record) => {
    const rest = without(record, members)
    if (record.id !== id) return rest
    return {
      ...rest,
      workspaceIds: [...rest.workspaceIds, ...members.flatMap(member => member.kind === 'workspace' ? [member.id] : [])],
      sessionIds: [...rest.sessionIds, ...members.flatMap(member => member.kind === 'session' ? [member.id] : [])],
    }
  })
}

/**
 * Reorder one group's member Sessions.
 * @param records - current groups.
 * @param id - reordered group.
 * @param sessionIds - the group's Sessions in their new order; ids that are not members are ignored, and members
 * left out keep their relative order after the listed ones.
 * @returns groups with the order saved.
 */
export function orderSessions(
  records: readonly WorkspaceGroupRecord[],
  id: string,
  sessionIds: readonly string[],
): WorkspaceGroupRecord[] {
  return records.map((record) => {
    if (record.id !== id) return record
    const members = new Set(record.sessionIds)
    const listed = [...new Set(sessionIds)].filter(sessionId => members.has(sessionId))
    const placed = new Set(listed)
    return { ...record, sessionIds: [...listed, ...record.sessionIds.filter(sessionId => !placed.has(sessionId))] }
  })
}

/**
 * Move groups one position up or down, keeping the moved groups' relative order.
 * @param records - current groups.
 * @param ids - moved groups.
 * @param direction - -1 moves toward the top, 1 toward the bottom.
 * @returns groups in the new order; a group already at the edge stays there.
 */
export function moveGroups(
  records: readonly WorkspaceGroupRecord[],
  ids: readonly string[],
  direction: -1 | 1,
): WorkspaceGroupRecord[] {
  const moved = new Set(ids)
  const result = [...records]
  const indexes = result.map((_, index) => index)
  if (direction === 1) indexes.reverse()
  for (const index of indexes) {
    const target = index + direction
    const record = result[index]
    const neighbor = result[target]
    if (record === undefined || neighbor === undefined || !moved.has(record.id) || moved.has(neighbor.id)) continue
    result[target] = record
    result[index] = neighbor
  }
  return result
}

/**
 * Drop members whose Workspace or Session no longer exists.
 * @param records - current groups.
 * @param exists - whether a member still exists.
 * @returns groups without missing members.
 */
export function pruneMembers(
  records: readonly WorkspaceGroupRecord[],
  exists: (member: GroupMemberRef) => boolean,
): WorkspaceGroupRecord[] {
  return records.map(record => ({
    ...record,
    workspaceIds: record.workspaceIds.filter(id => exists({ kind: 'workspace', id })),
    sessionIds: record.sessionIds.filter(id => exists({ kind: 'session', id })),
  }))
}
