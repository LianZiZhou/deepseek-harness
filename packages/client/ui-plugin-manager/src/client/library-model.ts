/**
 * Pure view logic of the Skills and MCP servers library: item keys, origin groups ("series"), project groups,
 * filtering, selection arithmetic, and per-project badges over `capabilityLibrary.list` items.
 */
import type {
  CapabilityItemView, CapabilityKind, CapabilityLayer, CapabilityOverride, CapabilitySource,
  ProjectMcpServerView,
} from '@deepseek-ai/dsh-api-remotes/client'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'

/** How the library lists the items of one kind. */
export type LibraryView = 'all' | 'source' | 'project'

/** Item kinds the library lists, in rail order. */
export const LIBRARY_ENTRY_KINDS: readonly CapabilityKind[] = ['skill', 'mcp']

/** Stable identity of one item across listings: its kind and name. */
export type LibraryItemKey = `${CapabilityKind}:${string}`

/**
 * The key of one item.
 * @param item - the item's kind and name.
 * @returns `<kind>:<name>`.
 */
export function itemKey(item: { readonly kind: CapabilityKind; readonly name: string }): LibraryItemKey {
  return `${item.kind}:${item.name}`
}

/**
 * 同名资源的来源发生改变时，不能沿用之前的选择或更新检查结果。
 * @param previous - 上次清单中的资源。
 * @param next - 同一项目、类型和名称的新条目。
 * @returns 来源和同名冲突列表是否仍然匹配。
 */
export function sameTarget(previous: CapabilityItemView, next: CapabilityItemView | undefined): boolean {
  if (!next || previous.present !== next.present || previous.scope !== next.scope) return false
  if (previous.skill?.directory !== next.skill?.directory || previous.skill?.origin !== next.skill?.origin) return false
  const conflicts = previous.skill?.conflicts ?? []
  return conflicts.length === (next.skill?.conflicts.length ?? 0)
    && conflicts.every((source, i) => source === next.skill?.conflicts[i])
    && sourceIdentity(previous.source).key === sourceIdentity(next.source).key
}

/**
 * 区分 DSH 管理的条目与其他本地目录或项目文件中发现的条目。
 * @param item - 注册器当前选中的资源。
 * @returns 是否属于本地发现。
 */
export function locallyDiscovered(item: CapabilityItemView): boolean {
  if (item.kind === 'mcp') return item.scope === 'project'
  const origin = item.skill?.origin
  return origin === 'user-agents' || origin === 'project-agents' || origin === 'custom'
}

/**
 * 项目覆盖只影响会话是否包含资源，不授予信任或恢复连接。
 * @param item - 项目清单中的资源。
 * @param server - 同名项目服务器及其信任记录。
 * @returns 当前资源在新会话中是否可用。
 */
export function usable(item: CapabilityItemView, server?: ProjectMcpServerView): boolean {
  if (!item.present || !item.effective) return false
  if (item.kind === 'skill') return true
  if (item.globalSwitch === 'mcp-manager' && !item.globalEnabled) return false
  if (item.scope === 'project' && (server?.trust !== 'trusted' || server.conflict !== undefined || !server.mounted)) return false
  return item.mcpStatus === 'connected'
}

/** One group of rows: origin groups carry their source, project groups their role. */
export interface LibraryGroup {
  /** Stable id: `source:<origin key>` or `project:<role>`. */
  readonly id: string
  /** Default display name before any rename. */
  readonly label: string
  /** Secondary origin text, such as a repository URL, shown beside the name. */
  readonly detail?: string
  /** Whether the user may rename the group; only origin groups can be renamed. */
  readonly renamable: boolean
  readonly items: readonly CapabilityItemView[]
}

/** Project group roles in display order. */
export type ProjectGroupRole = 'provided' | 'overridden' | 'inherited'

/** Text a group of each project role is named by, resolved by the caller's dictionary. */
export interface ProjectGroupLabels {
  readonly provided: string
  readonly overridden: string
  readonly inherited: string
}

/** Grouping key, display name, and optional detail of one origin; the name is `undefined` for an unknown origin. */
export interface SourceIdentity {
  readonly key: string
  readonly label: string | undefined
  readonly detail?: string
}

/**
 * Text that identifies one origin, used to group items from the same repository, package, endpoint, executable,
 * folder, or provider.
 * @param source - the item's origin.
 * @returns the grouping key and the display name with optional detail; `undefined` label for an unknown origin.
 */
export function sourceIdentity(source: CapabilitySource): SourceIdentity {
  switch (source.kind) {
    case 'git': {
      const name = source.url === undefined ? undefined : repositoryName(source.url)
      return source.url === undefined
        ? { key: `git:${source.root}`, label: lastSegment(source.root), detail: source.root }
        : { key: `git:${source.url}`, label: name ?? source.url, detail: source.url }
    }
    case 'npm':
      return { key: `npm:${source.package}`, label: source.package }
    case 'url': {
      let host = source.url
      try {
        host = new URL(source.url).host
      } catch (_unparsable) {
        // A templated endpoint has no host; the URL itself names the group.
      }
      return { key: `url:${source.url}`, label: host, detail: source.url }
    }
    case 'command':
      return { key: `command:${source.command}`, label: source.command }
    case 'directory': {
      const folder = parentPath(source.path)
      return { key: `directory:${folder}`, label: lastSegment(folder), detail: folder }
    }
    case 'provider':
      return { key: `provider:${source.provider}`, label: source.provider }
    case 'unknown':
      return { key: 'unknown', label: undefined }
    default:
      // A source kind a newer Host adds groups with the unknown origins.
      return { key: 'unknown', label: undefined }
  }
}

/** `owner/repo` of a Git remote URL in HTTPS or scp form. */
function repositoryName(url: string): string | undefined {
  const path = url.replace(/\.git$/, '').replace(/^[a-z+]+:\/\/[^/]+\//i, '').replace(/^[^@/]+@[^:]+:/, '')
  const parts = path.split('/').filter(part => part !== '')
  if (parts.length === 0) return undefined
  return parts.slice(-2).join('/')
}

function lastSegment(path: string): string {
  const parts = path.split(/[\\/]/).filter(part => part !== '')
  return parts[parts.length - 1] ?? path
}

function parentPath(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '')
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return cut <= 0 ? trimmed : trimmed.slice(0, cut)
}

/**
 * Items of one kind that match a filter, ranked by the client search rule: names fuzzily, descriptions and origin
 * text as substrings.
 * @param items - items of one kind in listing order.
 * @param query - the filter text; blank keeps every item in order.
 * @param unknownLabel - display name of the unknown origin, matched like other origin names.
 * @returns matching items.
 */
export function filterItems(items: readonly CapabilityItemView[], query: string, unknownLabel: string): readonly CapabilityItemView[] {
  if (query.trim() === '') return items
  const index = new TextSearchIndex(items, (item) => {
    const origin = sourceIdentity(item.source)
    return {
      fuzzy: [item.name, origin.label ?? unknownLabel],
      substring: [item.description, origin.detail, item.skill?.directory, ...(item.skill?.conflicts ?? [])],
    }
  })
  return index.search(query)
}

/**
 * Group items by origin, keeping the first-listed order of origins and the listing order inside each group.
 * @param items - items to group.
 * @param names - user-chosen names by group id, which replace the default names.
 * @param unknownLabel - display name of the unknown origin.
 * @returns origin groups.
 */
export function groupBySource(
  items: readonly CapabilityItemView[],
  names: Readonly<Record<string, string>>,
  unknownLabel: string,
): readonly LibraryGroup[] {
  const groups = new Map<string, { label: string; detail?: string; items: CapabilityItemView[] }>()
  for (const item of items) {
    const origin = sourceIdentity(item.source)
    const id = `source:${origin.key}`
    let group = groups.get(id)
    if (group === undefined) {
      group = { label: names[id] ?? origin.label ?? unknownLabel, items: [] }
      if (origin.detail !== undefined && origin.detail !== group.label) group.detail = origin.detail
      groups.set(id, group)
    }
    group.items.push(item)
  }
  return [...groups].map(([id, group]) => ({ id, renamable: true, ...group }))
}

/**
 * Group items by their role in one project: the project's own items, items the project overrides, and items that
 * follow the library-wide switch. Empty groups are left out.
 * @param items - items listed for the project.
 * @param labels - the group names.
 * @returns project groups in role order.
 */
export function groupByProject(items: readonly CapabilityItemView[], labels: ProjectGroupLabels): readonly LibraryGroup[] {
  const roles: Record<ProjectGroupRole, CapabilityItemView[]> = { provided: [], overridden: [], inherited: [] }
  for (const item of items) {
    if (item.scope === 'project') roles.provided.push(item)
    else if (item.overrides.private !== undefined || item.overrides.shared !== undefined) roles.overridden.push(item)
    else roles.inherited.push(item)
  }
  return (['provided', 'overridden', 'inherited'] as const)
    .filter(role => roles[role].length > 0)
    .map(role => ({ id: `project:${role}`, label: labels[role], renamable: false, items: roles[role] }))
}

/**
 * The override that decides an item in the listed project, with the layer that stores it; a private override wins.
 * @param item - an item listed for a project.
 * @returns the deciding override, or `undefined` when the item inherits the library-wide switch.
 */
export function projectOverride(
  item: CapabilityItemView,
): { readonly value: CapabilityOverride; readonly layer: CapabilityLayer } | undefined {
  if (item.overrides.private !== undefined) return { value: item.overrides.private, layer: 'private' }
  if (item.overrides.shared !== undefined) return { value: item.overrides.shared, layer: 'shared' }
  return undefined
}

/**
 * Select every item that matches the filter, keeping selected items of other kinds or outside the filter.
 * @param selected - the current selection.
 * @param matching - the items the filter shows.
 * @returns the new selection.
 */
export function selectAll(selected: readonly LibraryItemKey[], matching: readonly CapabilityItemView[]): readonly LibraryItemKey[] {
  const next = new Set(selected)
  for (const item of matching) next.add(itemKey(item))
  return [...next]
}

/**
 * Invert the selection among the items the filter shows; selected items outside the filter stay selected.
 * @param selected - the current selection.
 * @param matching - the items the filter shows.
 * @returns the new selection.
 */
export function invertSelection(selected: readonly LibraryItemKey[], matching: readonly CapabilityItemView[]): readonly LibraryItemKey[] {
  const next = new Set(selected)
  for (const item of matching) {
    const key = itemKey(item)
    if (next.has(key)) next.delete(key)
    else next.add(key)
  }
  return [...next]
}

/**
 * Add or remove a set of items, as a group checkbox does.
 * @param selected - the current selection.
 * @param items - the items to add or remove.
 * @param include - whether to add them.
 * @returns the new selection.
 */
export function toggleItems(
  selected: readonly LibraryItemKey[],
  items: readonly CapabilityItemView[],
  include: boolean,
): readonly LibraryItemKey[] {
  const next = new Set(selected)
  for (const item of items) {
    if (include) next.add(itemKey(item))
    else next.delete(itemKey(item))
  }
  return [...next]
}

/**
 * The listed items a selection names, in listing order; keys of items no longer listed are ignored.
 * @param items - the listed items of one kind.
 * @param selected - the selection.
 * @returns the selected items.
 */
export function selectedItems(items: readonly CapabilityItemView[], selected: readonly LibraryItemKey[]): readonly CapabilityItemView[] {
  const keys = new Set(selected)
  return items.filter(item => keys.has(itemKey(item)))
}
