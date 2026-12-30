/**
 * 按标题所属范围推导会话目录、搜索范围、排序和选择。
 */
import type { SessionListState, SessionSearchItem, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { looseSessions, type WorkspaceGroupingState } from '../grouping.ts'
import type { SessionsScope } from '../contract/session-panel.ts'

/**
 * 面板和命令使用同一份完整目录；工作区未同步时不把其成员误当作游离会话。
 * @param scope - 打开面板的标题。
 * @param list - 会话目录。
 * @param workspaces - 工作区目录与同步状态。
 * @param grouping - 自定义分组。
 * @returns 可列出的会话标识。
 */
export function panelMembers(
  scope: SessionsScope, list: SessionListState, workspaces: WorkspaceSnapshot, grouping: WorkspaceGroupingState | null,
): SessionId[] {
  if (list.phase !== 'ready' || workspaces.phase !== 'ready' || workspaces.state !== 'idle') return []
  const ids = scope.kind === 'ungrouped'
    ? looseSessions(list, workspaces.items, grouping).ungroupedMemberIds
    : workspaces.items.find(row => row.workspaceId === scope.workspaceId)?.sessionIds ?? []
  return workspaceSessions(ids, list).map(row => row.id)
}

/** Archive visibility of the page: unarchived only, every Session, or archived only. */
export type PanelArchiveFilter = 'unarchived' | 'all' | 'archived'

/** Field the page orders its rows by. */
export type PanelSortKey = 'updated' | 'created' | 'title'

/** Sort direction. */
export type PanelSortDirection = 'asc' | 'desc'

/** One listed Session. */
export interface PanelRow {
  readonly id: SessionId
  /** Stored title, or empty when the Session has none. */
  readonly title: string
  readonly updatedAt: number
  /** Creation time; the update time stands in when the Host listed none. */
  readonly createdAt: number
  readonly archived: boolean
  /** Content-search excerpt, when the query matched the Session's messages. */
  readonly snippet?: string
}

/** The inputs one page list derives from. */
export interface PanelRowsInput {
  /** 工作区或未分组的完整会话目录。 */
  readonly sessionIds: readonly SessionId[]
  readonly list: SessionListState
  readonly archived: ReadonlySet<SessionId>
  readonly filter: PanelArchiveFilter
  readonly sortKey: PanelSortKey
  readonly direction: PanelSortDirection
  /** User query; blank lists every Session the filter admits. */
  readonly query: string
  /** Content hits for the same query. */
  readonly contentHits: readonly Pick<SessionSearchItem, 'sessionId' | 'snippet'>[]
}

/**
 * The Workspace's listable Sessions: present in the Session list, not blank,
 * and not subagent or side Sessions.
 * @param sessionIds - the Workspace's accounted Sessions.
 * @param list - the Session list snapshot.
 * @returns the listable summaries in account order.
 */
export function workspaceSessions(sessionIds: readonly SessionId[], list: SessionListState): SessionSummary[] {
  const result: SessionSummary[] = []
  for (const id of sessionIds) {
    const summary = list.byId[id]
    if (summary === undefined || summary.blank || summary.origin === 'subagent' || summary.origin === 'side') continue
    result.push(summary)
  }
  return result
}

/**
 * The listable Sessions a content search covers: those the archive filter
 * admits, newest first, at most `max` of them.
 * @param input - the page inputs; query, hits, and sort are ignored.
 * @param max - the Host's scope maximum.
 * @returns the Session ids to name in the search.
 */
export function contentSearchScope(
  input: Pick<PanelRowsInput, 'sessionIds' | 'list' | 'archived' | 'filter'>,
  max: number,
): SessionId[] {
  return workspaceSessions(input.sessionIds, input.list)
    .filter(summary => admitted(input.archived.has(summary.id), input.filter))
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .slice(0, max)
    .map(summary => summary.id)
}

function admitted(archived: boolean, filter: PanelArchiveFilter): boolean {
  switch (filter) {
    case 'unarchived': return !archived
    case 'archived': return archived
    case 'all': return true
    /* v8 ignore next 2 -- closed-union backstop. */
    default: return assertNever(filter, 'archive filter')
  }
}

/**
 * The page rows: the Workspace's listable Sessions the archive filter admits,
 * narrowed by a non-blank query to title and id matches plus content hits,
 * and ordered by the selected field and direction. Equal values fall back to
 * newest update first, then Session id.
 * @param input - the page inputs.
 * @returns the rows in display order.
 */
export function panelRows(input: PanelRowsInput): PanelRow[] {
  const candidates = workspaceSessions(input.sessionIds, input.list)
    .filter(summary => admitted(input.archived.has(summary.id), input.filter))
  const snippets = new Map<SessionId, string>()
  for (const hit of input.contentHits) if (!snippets.has(hit.sessionId)) snippets.set(hit.sessionId, hit.snippet)
  let matched = candidates
  if (input.query.trim() !== '') {
    const index = new TextSearchIndex(candidates, summary => ({ fuzzy: [summary.title?.trim()], substring: [summary.id] }))
    const local = new Set(index.search(input.query).map(summary => summary.id))
    matched = candidates.filter(summary => local.has(summary.id) || snippets.has(summary.id))
  }
  const rows = matched.map((summary): PanelRow => {
    const snippet = snippets.get(summary.id)
    return {
      id: summary.id,
      title: summary.title?.trim() ?? '',
      updatedAt: summary.updatedAt,
      createdAt: summary.createdAt ?? summary.updatedAt,
      archived: input.archived.has(summary.id),
      ...snippet === undefined ? {} : { snippet },
    }
  })
  const sign = input.direction === 'asc' ? 1 : -1
  return rows.sort((left, right) => {
    const primary = compareBy(input.sortKey, left, right) * sign
    if (primary !== 0) return primary
    return right.updatedAt - left.updatedAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
  })
}

function compareBy(key: PanelSortKey, left: PanelRow, right: PanelRow): number {
  switch (key) {
    case 'updated': return left.updatedAt - right.updatedAt
    case 'created': return left.createdAt - right.createdAt
    // Untitled Sessions sort after titled ones in either direction's ascending reading.
    case 'title': return (left.title === '' ? 1 : 0) - (right.title === '' ? 1 : 0) || left.title.localeCompare(right.title)
    /* v8 ignore next 2 -- closed-union backstop. */
    default: return assertNever(key, 'sort key')
  }
}

/**
 * Keep only the selected ids that are still listed.
 * @param selected - the current selection.
 * @param rows - the rows the page lists.
 * @returns the same set when nothing dropped, otherwise the narrowed set.
 */
export function pruneSelection(selected: ReadonlySet<SessionId>, rows: readonly PanelRow[]): ReadonlySet<SessionId> {
  const listed = new Set(rows.map(row => row.id))
  const kept = [...selected].filter(id => listed.has(id))
  return kept.length === selected.size ? selected : new Set(kept)
}

/**
 * Select every listed row that is not selected, and deselect the rest.
 * @param selected - the current selection.
 * @param rows - the rows the page lists.
 * @returns the inverted selection.
 */
export function invertSelection(selected: ReadonlySet<SessionId>, rows: readonly PanelRow[]): ReadonlySet<SessionId> {
  return new Set(rows.filter(row => !selected.has(row.id)).map(row => row.id))
}
