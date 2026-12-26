/** Rows of the scope list: groups with their Workspaces, ungrouped Workspaces, and selected entries that are gone. */
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { WorkspaceGroupView } from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { SubagentDebuggerSettings } from '@deepseek-ai/dsh-subagent-message-debugger/settings'

/** One selectable Workspace group or Workspace. */
export interface ScopeRow {
  readonly kind: 'group' | 'workspace'
  readonly id: string
  /** Display title; the stored id for an entry that is gone. */
  readonly title: string
  /** Workspace directory; absent for groups and entries that are gone. */
  readonly path?: string
  /** Whether the entry's own checkbox is on. */
  readonly selected: boolean
  /** The Workspace is covered by its selected group, whatever its own checkbox says. */
  readonly inherited: boolean
  /** The Workspace is listed below its group. */
  readonly nested: boolean
  /** The entry is selected but no longer exists, or grouping is switched off. */
  readonly missing: boolean
}

/**
 * List what the scope can select.
 * @param settings - accepted scope selection.
 * @param groups - current Workspace groups; empty while grouping is switched off.
 * @param workspaces - current Workspaces; entries are reported missing only once the list is ready.
 * @returns groups in sidebar order, each followed by its Workspaces, then the other Workspaces in Host order,
 * then selected entries that are gone.
 */
export function scopeRows(
  settings: Pick<SubagentDebuggerSettings, 'scopeGroupIds' | 'scopeWorkspaceIds'>,
  groups: readonly WorkspaceGroupView[],
  workspaces: Pick<WorkspaceSnapshot, 'items' | 'phase'>,
): ScopeRow[] {
  const selectedGroups = new Set(settings.scopeGroupIds)
  const selectedWorkspaces = new Set(settings.scopeWorkspaceIds)
  const listed = new Set<string>()
  const workspaceRows = (ids: ReadonlySet<string> | undefined, inherited: boolean): ScopeRow[] =>
    workspaces.items.flatMap((workspace): ScopeRow[] => {
      const id = workspace.workspaceId
      if (listed.has(id) || (ids !== undefined && !ids.has(id))) return []
      listed.add(id)
      return [{
        kind: 'workspace', id, title: workspace.title, path: workspace.path,
        selected: selectedWorkspaces.has(id), inherited, nested: ids !== undefined, missing: false,
      }]
    })
  const rows = groups.flatMap((group): ScopeRow[] => {
    const selected = selectedGroups.has(group.id)
    return [
      { kind: 'group', id: group.id, title: group.title, selected, inherited: false, nested: false, missing: false },
      ...workspaceRows(new Set<string>(group.workspaceIds), selected),
    ]
  })
  rows.push(...workspaceRows(undefined, false))
  if (workspaces.phase !== 'ready') return rows
  const groupIds = new Set<string>(groups.map(group => group.id))
  const gone = (kind: ScopeRow['kind'], id: string): ScopeRow =>
    ({ kind, id, title: id, selected: true, inherited: false, nested: false, missing: true })
  return [
    ...rows,
    ...settings.scopeGroupIds.filter(id => !groupIds.has(id)).map(id => gone('group', id)),
    ...settings.scopeWorkspaceIds.filter(id => !listed.has(id)).map(id => gone('workspace', id)),
  ]
}
