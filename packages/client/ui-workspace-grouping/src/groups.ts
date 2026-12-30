/** Host 查询和客户端编辑采用相同的成员归属规则。 */
import type { VolatileSnapshot } from '@deepseek-ai/cordis'
import type { WorkspaceGroupRecord } from './types.ts'

/**
 * 每个分组标识、工作区和独立会话只保留首次出现的位置。
 * @param records - 当前分组配置，可能含手工编辑产生的重复项。
 * @returns 按配置顺序去重后的分组。
 */
export function normalizeGroups(records: VolatileSnapshot<WorkspaceGroupRecord[]>): WorkspaceGroupRecord[] {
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
