/**
 * Pure view logic of the Skills and MCP servers library: item keys, origin groups ("series"), project groups,
 * filtering, sorting, call counts, selection arithmetic, and project switches over `capabilityLibrary.list` items.
 */
import type {
  CapabilityItemView, CapabilityKind, CapabilityLayer, CapabilityListValue, CapabilityOverrideChoice, CapabilitySource,
  CapabilityUsage, ProjectMcpServerView,
} from '@deepseek-ai/dsh-api-remotes/client'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'

/**
 * How the library arranges the items of one kind: in origin groups, in project role groups, or as one list by name,
 * calls in the chosen window, latest call, installation time, or switch.
 */
export type LibrarySort = 'source' | 'project' | 'name' | 'name-desc' | 'calls' | 'recent' | 'installed' | 'enabled'

/** Period whose calls each row shows. */
export type UsageWindow = 'day' | 'week' | 'month'

/** Which items a list keeps by state; `all` keeps every item. */
export type LibraryStatusFilter = 'all' | 'on' | 'off' | 'attention' | 'update' | 'unused'

/** Which items a list keeps by where they were found; `all` keeps every item. */
export type LibraryCollection = 'all' | 'library' | 'local'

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
  if (item.source.kind === 'git' && item.source.installedBy !== undefined) return false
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
  /** The origin its items share; absent for a project role and for Skills that ship with DSH. */
  readonly source?: CapabilitySource
  /** Set on the group of Skills that ship with DSH. */
  readonly bundled?: true
  /** Whether the user may rename the group; only origin groups can be renamed. */
  readonly renamable: boolean
  readonly items: readonly CapabilityItemView[]
}

/** The workspace group of the listed project, with its place among the layers. */
export type ProjectGroup = CapabilityListValue['group']

/** The project whose switches rows show. */
export interface ProjectScope {
  /** The project layer switches write. */
  readonly layer: CapabilityLayer
  readonly group: ProjectGroup
}

/** Project group roles in display order. */
export type ProjectGroupRole = 'provided' | 'overridden' | 'group' | 'inherited'

/** Text a group of each project role is named by, resolved by the caller's dictionary. */
export interface ProjectGroupLabels {
  readonly provided: string
  readonly overridden: string
  /** Items the project's workspace group decides. */
  readonly group: string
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
      if (source.url === undefined) return { key: `git:${source.root}`, label: lastSegment(source.root), detail: source.root }
      const label = source.repository?.replace(/^[^/]+\//, '') ?? repositoryName(source.url) ?? source.url
      return { key: `git:${source.repository ?? source.url}`, label, detail: source.url }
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
      return { key: `directory:${folder}`, label: lastSegments(folder), detail: folder }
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

/** Names of the origins that have none of their own. */
export interface OriginLabels {
  readonly unknown: string
  /** Skills that ship with DSH, whichever package holds them. */
  readonly bundled: string
}

/**
 * The origin an item is grouped and shown under: Skills that ship with DSH share one, others name where they came from.
 * @param item - a listed item.
 * @param labels - names of the origins without one.
 * @returns the grouping key and display name with optional detail.
 */
export function itemOrigin(item: CapabilityItemView, labels: OriginLabels): SourceIdentity & { readonly label: string } {
  if (shipped(item)) return { key: 'bundled', label: labels.bundled }
  const origin = sourceIdentity(item.source)
  return { ...origin, label: origin.label ?? labels.unknown }
}

/**
 * Whether an item is a Skill that ships with DSH.
 * @param item - a listed item.
 * @returns whether it does.
 */
export function shipped(item: CapabilityItemView): boolean {
  return item.kind === 'skill' && item.bundled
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

/** The folder and its parent, since many Skill roots are called `skills`. */
function lastSegments(path: string): string {
  const parts = path.split(/[\\/]/).filter(part => part !== '')
  return parts.length === 0 ? path : parts.slice(-2).join('/')
}

/**
 * The public avatar of the account that owns an item's repository.
 * @param source - the item's origin.
 * @returns an image URL on GitHub, or `undefined` for any other origin.
 */
export function sourceAvatar(source: CapabilitySource): string | undefined {
  const owner = source.kind === 'git' ? /^github\.com\/([\w.-]+)\//.exec(source.repository ?? '')?.[1] : undefined
  return owner === undefined ? undefined : `https://github.com/${owner}.png?size=96`
}

/**
 * The web page of an item's origin.
 * @param source - the item's origin.
 * @returns the repository, package, or website page, or `undefined` when the origin has none.
 */
export function sourcePage(source: CapabilitySource): string | undefined {
  if (source.kind === 'git') return source.repository === undefined ? undefined : `https://${source.repository}`
  if (source.kind === 'npm') return `https://www.npmjs.com/package/${source.package}`
  return source.kind === 'url' && /^https?:\/\//.test(source.url) ? source.url : undefined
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
 * @param labels - names of the origins without one, matched like other origin names.
 * @returns matching items.
 */
export function filterItems(items: readonly CapabilityItemView[], query: string, labels: OriginLabels): readonly CapabilityItemView[] {
  if (query.trim() === '') return items
  const index = new TextSearchIndex(items, (item) => {
    const origin = itemOrigin(item, labels)
    return {
      fuzzy: [item.name, origin.label],
      substring: [item.description, origin.detail, item.skill?.directory, ...(item.skill?.conflicts ?? [])],
    }
  })
  return index.search(query)
}

/**
 * Group items by origin, keeping the first-listed order of origins and the listing order inside each group.
 * @param items - items to group.
 * @param names - user-chosen names by group id, which replace the default names.
 * @param labels - names of the origins without one.
 * @returns origin groups.
 */
export function groupBySource(
  items: readonly CapabilityItemView[],
  names: Readonly<Record<string, string>>,
  labels: OriginLabels,
): readonly LibraryGroup[] {
  const groups = new Map<string, Omit<LibraryGroup, 'id' | 'items'> & { readonly items: CapabilityItemView[] }>()
  for (const item of items) {
    const origin = itemOrigin(item, labels)
    const id = `source:${origin.key}`
    let group = groups.get(id)
    if (group === undefined) {
      // Names given before addresses of one repository shared a group are stored under the remote URL.
      const stored = names[id] ?? (item.source.kind === 'git' && !shipped(item) ? names[`source:git:${item.source.url ?? ''}`] : undefined)
      const label = stored ?? origin.label
      group = {
        label, renamable: true, items: [],
        ...shipped(item) ? { bundled: true } : { source: item.source },
        ...origin.detail === undefined || origin.detail === label ? {} : { detail: origin.detail },
      }
      groups.set(id, group)
    }
    group.items.push(item)
  }
  return [...groups].map(([id, group]) => ({ id, ...group }))
}

/**
 * Group items by their role in one project: the project's own items, items the project overrides, items its workspace
 * group decides, and items that follow the library-wide switch. Empty groups are left out.
 * @param items - items listed for the project.
 * @param labels - the group names.
 * @param group - the project's workspace group.
 * @returns project groups in role order.
 */
export function groupByProject(
  items: readonly CapabilityItemView[], labels: ProjectGroupLabels, group: ProjectGroup,
): readonly LibraryGroup[] {
  const roles: Record<ProjectGroupRole, CapabilityItemView[]> = { provided: [], overridden: [], group: [], inherited: [] }
  for (const item of items) {
    const decided = decidingLayer(item, group)
    if (item.scope === 'project') roles.provided.push(item)
    else if (decided === undefined) roles.inherited.push(item)
    else roles[decided === 'group' ? 'group' : 'overridden'].push(item)
  }
  return (['provided', 'overridden', 'group', 'inherited'] as const)
    .filter(role => roles[role].length > 0)
    .map(role => ({ id: `project:${role}`, label: labels[role], renamable: false, items: roles[role] }))
}

/**
 * The layer whose override decides an item in the listed project: the group when it ranks above the project, then the
 * private and the shared layer, then a group below them.
 * @param item - an item listed for a project.
 * @param group - the project's workspace group.
 * @returns the deciding layer, or `undefined` when the item follows the library-wide switch.
 */
export function decidingLayer(item: CapabilityItemView, group: ProjectGroup): keyof CapabilityItemView['overrides'] | undefined {
  const order = group?.aboveProject === true ? ['group', 'private', 'shared'] as const : ['private', 'shared', 'group'] as const
  return order.find(layer => item.overrides[layer] !== undefined)
}

/** What one item's switch shows and why it refuses changes. */
export interface ItemSwitch {
  readonly on: boolean
  /**
   * The item is gone, shares its name with another source, its connection is off for every project, or a workspace
   * group ranked above the project decides it.
   */
  readonly locked?: 'missing' | 'conflict' | 'disconnected' | 'group'
}

/**
 * The switch of one item: library-wide without a project; what a group ranked above the project decides; or the result
 * of the chosen project layer and the layers below it, so a change of the switch is a change of that layer.
 * @param item - a listed item.
 * @param scope - the project layer switches write and the project's group, or `undefined` without a project.
 * @returns the switch state.
 */
export function itemSwitch(item: CapabilityItemView, scope: ProjectScope | undefined): ItemSwitch {
  const byGroup = scope?.group?.aboveProject === true ? stored(item, 'group') : undefined
  const on = scope === undefined ? item.globalEnabled : byGroup ?? stored(item, scope.layer) ?? inheritedSwitch(item, scope)
  if (!item.present) return { on, locked: 'missing' }
  if ((item.skill?.conflicts.length ?? 0) > 0) return { on, locked: 'conflict' }
  if (scope !== undefined && item.globalSwitch === 'mcp-manager' && !item.globalEnabled) return { on: false, locked: 'disconnected' }
  return byGroup === undefined ? { on } : { on, locked: 'group' }
}

function stored(item: CapabilityItemView, layer: keyof CapabilityItemView['overrides']): boolean | undefined {
  const value = item.overrides[layer]
  return value === undefined ? undefined : value === 'on'
}

/** What the layers below one project layer decide. */
function inheritedSwitch(item: CapabilityItemView, { layer, group }: ProjectScope): boolean {
  return (layer === 'private' ? stored(item, 'shared') : undefined)
    ?? (group?.aboveProject === true ? undefined : stored(item, 'group'))
    ?? item.globalEnabled
}

/**
 * The override that gives an item the wanted state in one project layer; a state the lower layers already give needs
 * no override of its own.
 * @param item - a listed item.
 * @param scope - the layer to write and the project's group.
 * @param enabled - the wanted state.
 * @returns the choice to write.
 */
export function overrideFor(item: CapabilityItemView, scope: ProjectScope, enabled: boolean): CapabilityOverrideChoice {
  if (inheritedSwitch(item, scope) === enabled) return 'inherit'
  return enabled ? 'on' : 'off'
}

/**
 * Order origin groups for display: repositories first, then folders, then packages and providers, unknown origins, and
 * the Skills that ship with DSH last.
 * @param groups - origin groups in listing order.
 * @returns the groups by kind of origin and name.
 */
export function orderGroups(groups: readonly LibraryGroup[]): readonly LibraryGroup[] {
  const rank = (group: LibraryGroup): number => {
    if (group.bundled === true) return 4
    const kind = group.source?.kind
    if (kind === 'git') return 0
    if (kind === 'directory') return 1
    return kind === 'unknown' ? 3 : 2
  }
  return [...groups].sort((left, right) => rank(left) - rank(right) || left.label.localeCompare(right.label, undefined, { sensitivity: 'base' }))
}

/**
 * The text of a filter field when it names something to install rather than words to search for.
 * @param text - what the user typed or pasted.
 * @returns the address, or `undefined` for a search.
 */
export function installAddress(text: string): string | undefined {
  const address = text.trim()
  const named = /^(?:https?:\/\/|ssh:\/\/|git@)\S+$/.test(address) || /^[\w.-]+\/[\w.-]+(?:\/\S+)?$/.test(address)
    || /^(?:~|\/|[A-Za-z]:[\\/])\S*[\\/]/.test(address) || /^npx\s+(?:-y\s+)?skills\s+add\s+\S/.test(address)
  return named ? address : undefined
}

/** Recorded calls by item. */
export type UsageIndex = ReadonlyMap<LibraryItemKey, CapabilityUsage>

const WINDOW_DAYS = { week: 7, month: 30 } as const

/**
 * Sum one item's calls in a window.
 * @param usage - recorded calls by item.
 * @param key - the item.
 * @param window - the period that ends now.
 * @returns the number of calls.
 */
export function callsOf(usage: UsageIndex, key: LibraryItemKey, window: UsageWindow): number {
  const series = usage.get(key)
  if (series === undefined) return 0
  const buckets = window === 'day' ? series.hours : series.days.slice(-WINDOW_DAYS[window])
  return buckets.reduce((sum, calls) => sum + calls, 0)
}

/**
 * Order the items of a single list; origin and project arrangements keep the listing order inside their groups.
 * @param items - items of one kind.
 * @param sort - the arrangement.
 * @param facts - recorded calls, the window they are counted in, and the project whose switches rows show.
 * @returns the items in display order; equal items stay sorted by name.
 */
export function sortItems(items: readonly CapabilityItemView[], sort: LibrarySort, facts: {
  readonly usage: UsageIndex
  readonly window: UsageWindow
  readonly scope: ProjectScope | undefined
}): readonly CapabilityItemView[] {
  if (sort === 'source' || sort === 'project') return items
  const byName = (left: CapabilityItemView, right: CapabilityItemView): number => (
    left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' })
  )
  if (sort === 'name') return [...items].sort(byName)
  if (sort === 'name-desc') return [...items].sort((left, right) => byName(right, left))
  const rank = (item: CapabilityItemView): number => {
    switch (sort) {
      case 'calls': return callsOf(facts.usage, itemKey(item), facts.window)
      case 'recent': return facts.usage.get(itemKey(item))?.lastUsedAt ?? 0
      case 'installed': return item.skill?.installedAt ?? 0
      case 'enabled': return itemSwitch(item, facts.scope).on ? 1 : 0
    }
  }
  const ranks = new Map(items.map(item => [item, rank(item)]))
  return [...items].sort((left, right) => (ranks.get(right) ?? 0) - (ranks.get(left) ?? 0) || byName(left, right))
}

/**
 * The items between two rows of a list, both included, as a Shift-click selects them.
 * @param order - the visible items in display order.
 * @param from - the row the range starts at; a row that is no longer visible selects only the other end.
 * @param to - the row that was clicked.
 * @returns the keys of the range.
 */
export function rangeOf(order: readonly LibraryItemKey[], from: LibraryItemKey | undefined, to: LibraryItemKey): readonly LibraryItemKey[] {
  const start = from === undefined ? -1 : order.indexOf(from)
  const end = order.indexOf(to)
  if (start === -1 || end === -1) return [to]
  return order.slice(Math.min(start, end), Math.max(start, end) + 1)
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
