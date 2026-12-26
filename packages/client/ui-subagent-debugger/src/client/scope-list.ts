/** What the scope list offers, how it matches and groups it, and what ticking a line stores in the preferences. */

import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {
  SelectionListConditions, SelectionListGroup, SelectionListLine, SelectionListRules, SelectionState,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { WorkspaceGroupView } from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { SubagentDebuggerSettings } from '@deepseek-ai/dsh-subagent-message-debugger/settings'
import type { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'

/** Preferences that hold the selection. */
export type ScopeSelectionSettings = Pick<SubagentDebuggerSettings, 'scopeGroupIds' | 'scopeWorkspaceIds' | 'scopeOutsideWorkspaces'>

/** Key of the Sessions outside every Workspace. */
export const OUTSIDE_KEY = 'outside'

const GROUP_PREFIX = 'group:'
const WORKSPACE_PREFIX = 'workspace:'

/** One thing the scope can cover: a Workspace, a group without Workspaces, or the Sessions outside every Workspace. */
export interface ScopeEntry {
  /** The entry's key in the selection. */
  readonly key: string
  readonly kind: 'workspace' | 'group' | 'outside'
  /** Display title; the stored id for an entry that is gone. */
  readonly title: string
  /** Directory of a Workspace. */
  readonly path?: string
  /** Key of the group the Workspace is in. */
  readonly groupKey?: string
  /** The entry is selected, but its Workspace or group no longer exists. */
  readonly missing?: true
}

/** Entries under one header. */
export interface ScopeGroup extends SelectionListGroup<ScopeEntry> {
  /**
   * `group` is a Workspace group, `workspaces` the Workspaces outside every group, `outside` the one line of the
   * Sessions outside every Workspace, and `missing` the selected entries that are gone.
   */
  readonly kind: 'group' | 'workspaces' | 'outside' | 'missing'
  readonly title: string
  /** Every member of the Workspace group is shown, so its header stands for the group and not only for the shown members. */
  readonly whole: boolean
}

/** One condition of the filter menu; chosen conditions all apply. */
export type ScopeFacet = 'recent' | 'running' | 'ungrouped'

/** Order of the list. */
export type ScopeOrder = 'sidebar' | 'recent' | 'name'

/** What the Sessions of one entry last did. */
export interface ScopeActivity {
  /** Unix time of the last change in milliseconds. */
  readonly usedAt: number
  readonly running: boolean
}

/** Copy that names entries and headers. */
export interface ScopeNames {
  /** Title of the Workspace created on first use. */
  readonly defaultWorkspace: string
  readonly outside: string
  /** Header over Workspaces outside every group. */
  readonly ungrouped: string
  /** The same header while there is no group. */
  readonly workspaces: string
  readonly missing: string
}

/** What the filters and the order compare against, held still while the user works through a result. */
export interface ScopeBasis {
  readonly selected: ReadonlySet<string>
  readonly activity: ReadonlyMap<string, ScopeActivity>
  readonly now: number
}

const RECENT_MS = 7 * 86_400_000
const MINUTE_MS = 60_000
/** Entries up to which every group starts open. */
const OPEN_UP_TO = 24

const groupKeyOf = (id: string): string => GROUP_PREFIX + id
const workspaceKeyOf = (id: string): string => WORKSPACE_PREFIX + id

/**
 * Read the stored selection.
 * @param settings - accepted preferences.
 * @returns the keys of the selected groups, Workspaces, and Sessions outside every Workspace.
 */
export function selectionOf(settings: ScopeSelectionSettings): ReadonlySet<string> {
  return new Set([
    ...settings.scopeGroupIds.map(groupKeyOf), ...settings.scopeWorkspaceIds.map(workspaceKeyOf),
    ...settings.scopeOutsideWorkspaces ? [OUTSIDE_KEY] : [],
  ])
}

/**
 * Write a selection as preferences.
 * @param selected - selected keys.
 * @returns the preferences that store them.
 */
export function settingsOf(selected: ReadonlySet<string>): ScopeSelectionSettings {
  const ids = (prefix: string): string[] => [...selected].filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length))
  return { scopeGroupIds: ids(GROUP_PREFIX), scopeWorkspaceIds: ids(WORKSPACE_PREFIX), scopeOutsideWorkspaces: selected.has(OUTSIDE_KEY) }
}

/**
 * Tell whether an entry is covered, by itself or by its group.
 * @param selected - selected keys.
 * @param entry - the entry.
 * @returns whether the debugger is active in it.
 */
export function isCovered(selected: ReadonlySet<string>, entry: ScopeEntry): boolean {
  return selected.has(entry.key) || (entry.groupKey !== undefined && selected.has(entry.groupKey))
}

/**
 * List everything the scope can cover.
 * @param stored - keys of the stored selection.
 * @param groups - current Workspace groups in sidebar order; empty while grouping is switched off.
 * @param workspaces - current Workspaces; selected entries are reported missing only once the list is ready.
 * @param names - copy for entries without a title of their own.
 * @returns grouped Workspaces and empty groups in sidebar order, then the other Workspaces, then the Sessions outside
 * every Workspace, then selected entries that are gone.
 */
export function scopeEntries(
  stored: ReadonlySet<string>, groups: readonly WorkspaceGroupView[], workspaces: Pick<WorkspaceSnapshot, 'items' | 'phase'>,
  names: Pick<ScopeNames, 'defaultWorkspace' | 'outside'>,
): readonly ScopeEntry[] {
  const groupOf = new Map(groups.flatMap(group => group.workspaceIds.map(id => [id, groupKeyOf(group.id)] as const)))
  const members = Map.groupBy(workspaces.items.map((workspace): ScopeEntry => {
    const groupKey = groupOf.get(workspace.workspaceId)
    return {
      key: workspaceKeyOf(workspace.workspaceId), kind: 'workspace', path: workspace.path,
      title: workspaceDisplayTitle(workspace.title, names.defaultWorkspace), ...groupKey === undefined ? {} : { groupKey },
    }
  }), entry => entry.groupKey)
  const known: readonly ScopeEntry[] = [
    ...groups.flatMap((group) => {
      const key = groupKeyOf(group.id)
      return members.get(key) ?? [{ key, kind: 'group' as const, title: group.title }]
    }),
    ...members.get(undefined) ?? [],
    { key: OUTSIDE_KEY, kind: 'outside', title: names.outside },
  ]
  if (workspaces.phase !== 'ready') return known
  const present = new Set([...known.map(entry => entry.key), ...groups.map(group => groupKeyOf(group.id))])
  return [
    ...known,
    ...[...stored].filter(key => !present.has(key)).map((key): ScopeEntry => ({
      key, kind: key.startsWith(GROUP_PREFIX) ? 'group' : 'workspace', title: key.slice(key.indexOf(':') + 1), missing: true,
    })),
  ]
}

/**
 * Summarize what the Sessions of each Workspace, and those outside every Workspace, last did.
 * @param sessions - the Session list.
 * @param workspaces - current Workspaces.
 * @returns the activity of every entry that has a used Session, by the entry's key.
 */
export function scopeActivity(
  sessions: Pick<SessionListState, 'ids' | 'byId'>, workspaces: Pick<WorkspaceSnapshot, 'items'>,
): ReadonlyMap<string, ScopeActivity> {
  const ownerOf = new Map(workspaces.items.flatMap(({ workspaceId, sessionIds }) =>
    sessionIds.map(id => [id, workspaceKeyOf(workspaceId)] as const)))
  const activity = new Map<string, ScopeActivity>()
  for (const id of sessions.ids) {
    const session = sessions.byId[id]
    // A blank Session is an unused new chat, and a child belongs to the Session that started it.
    if (session === undefined || session.blank || session.origin === 'subagent' || session.origin === 'side') continue
    const key = ownerOf.get(id) ?? OUTSIDE_KEY
    const previous = activity.get(key)
    activity.set(key, {
      usedAt: Math.max(previous?.usedAt ?? 0, session.updatedAt),
      running: session.running || previous?.running === true,
    })
  }
  return activity
}

/**
 * Compare two activity summaries, so a running reply does not draw the list again before something shown changes.
 * @param left - one summary.
 * @param right - the other summary.
 * @returns whether both say the same, to the minute.
 */
export function sameActivity(left: ReadonlyMap<string, ScopeActivity>, right: ReadonlyMap<string, ScopeActivity>): boolean {
  const minute = (at: number): number => Math.floor(at / MINUTE_MS)
  return left.size === right.size && [...left].every(([key, { usedAt, running }]) => {
    const other = right.get(key)
    return other !== undefined && minute(other.usedAt) === minute(usedAt) && other.running === running
  })
}

/**
 * Select the entries that meet every condition.
 * @param index - search index over all entries.
 * @param conditions - the current search, scope, and filters.
 * @param basis - the selection and activity that the conditions compare against.
 * @returns the matching entries, best search match first.
 */
export function matchEntries(
  index: TextSearchIndex<ScopeEntry>, conditions: SelectionListConditions<ScopeFacet>, basis: ScopeBasis,
): readonly ScopeEntry[] {
  const { query, scope, facets } = conditions
  return index.search(query).filter((entry) => {
    const activity = basis.activity.get(entry.key)
    return (scope === 'all' || isCovered(basis.selected, entry))
      && (!facets.has('recent') || (activity !== undefined && basis.now - activity.usedAt <= RECENT_MS))
      && (!facets.has('running') || activity?.running === true)
      && (!facets.has('ungrouped') || (entry.kind === 'workspace' && entry.groupKey === undefined && entry.missing !== true))
  })
}

/**
 * Put entries under their headers.
 * @param entries - the entries to show.
 * @param all - every entry, which tells whether a group is shown whole.
 * @param groups - current Workspace groups in sidebar order.
 * @param order - order of the groups and of the entries in them; the other headers keep their place at the end.
 * @param activity - activity that the `recent` order follows.
 * @param names - titles of the headers that are not Workspace groups.
 * @returns the groups in display order.
 */
export function groupEntries(
  entries: readonly ScopeEntry[], all: readonly ScopeEntry[], groups: readonly WorkspaceGroupView[], order: ScopeOrder,
  activity: ScopeBasis['activity'], names: Pick<ScopeNames, 'outside' | 'ungrouped' | 'workspaces' | 'missing'>,
): readonly ScopeGroup[] {
  const usedAt = (entry: ScopeEntry): number => activity.get(entry.key)?.usedAt ?? 0
  const sorted = order === 'sidebar' ? entries
    : entries.toSorted((a, b) => order === 'name' ? a.title.localeCompare(b.title) : usedAt(b) - usedAt(a))
  const held = Map.groupBy(sorted, entry => entry.missing === true ? 'missing' : entry.groupKey ?? entry.key)
  const sizes = Map.groupBy(all, entry => entry.groupKey)
  const grouped = groups.flatMap((group): ScopeGroup[] => {
    const id = groupKeyOf(group.id)
    const found = held.get(id)
    if (found === undefined) return []
    const items = found.filter(entry => entry.kind === 'workspace')
    return [{ id, kind: 'group', title: group.title, items, whole: items.length === (sizes.get(id)?.length ?? 0) }]
  })
  const latest = (group: ScopeGroup): number => Math.max(0, ...group.items.map(usedAt))
  if (order === 'name') grouped.sort((a, b) => a.title.localeCompare(b.title))
  if (order === 'recent') grouped.sort((a, b) => latest(b) - latest(a))
  const loose = sorted.filter(entry => entry.kind === 'workspace' && entry.groupKey === undefined && entry.missing !== true)
  const section = (kind: 'workspaces' | 'missing', title: string, items: readonly ScopeEntry[]): ScopeGroup[] =>
    items.length === 0 ? [] : [{ id: kind, kind, title, items, whole: false }]
  return [
    ...grouped,
    ...section('workspaces', groups.length === 0 ? names.workspaces : names.ungrouped, loose),
    ...held.has(OUTSIDE_KEY) ? [{ id: OUTSIDE_KEY, kind: 'outside' as const, title: names.outside, items: [], whole: false }] : [],
    ...section('missing', names.missing, held.get('missing') ?? []),
  ]
}

/**
 * Decide whether a group nobody folded or opened starts folded.
 * @param group - the group.
 * @param total - number of entries in the whole list.
 * @returns whether its Workspaces start hidden, which keeps a long list readable as an overview.
 */
export function startsFolded(group: ScopeGroup, total: number): boolean {
  return total > OPEN_UP_TO && group.kind === 'group'
}

type Line = SelectionListLine<ScopeEntry, ScopeGroup>

/** Key that a line selects by itself: a whole group's, or that of the Sessions outside every Workspace. */
function ownKey({ group, item }: Line): string | undefined {
  if (item !== undefined) return undefined
  return group.kind === 'outside' || (group.kind === 'group' && group.whole) ? group.id : undefined
}

/**
 * Build the rules of ticking a line. The header of a group shown whole selects the group itself, which also covers
 * its later members; any other line selects Workspaces one by one. Clearing one Workspace of a selected group keeps
 * the others selected.
 * @param all - every entry.
 * @returns the rules of the list.
 */
export function scopeRules(all: readonly ScopeEntry[]): SelectionListRules<ScopeEntry, ScopeGroup> {
  const members = Map.groupBy(all, entry => entry.groupKey)
  const membersOf = (groupKey: string): readonly string[] => (members.get(groupKey) ?? []).map(entry => entry.key)
  const itemsOf = (line: Line): readonly ScopeEntry[] => line.item === undefined ? line.group.items : [line.item]
  const change = (selected: ReadonlySet<string>, lines: readonly Line[], include: boolean): ReadonlySet<string> => {
    const next = new Set(selected)
    const own = lines.flatMap(line => ownKey(line) ?? [])
    for (const key of own) {
      for (const member of membersOf(key)) next.delete(member)
      if (include) next.add(key)
      else next.delete(key)
    }
    const items = lines.filter(line => ownKey(line) === undefined).flatMap(itemsOf)
    // A bulk step never selects an entry that is gone, unless nothing else was named.
    const some = own.length > 0 || items.some(entry => entry.missing !== true)
    for (const entry of items) {
      if (include) {
        if (!isCovered(next, entry) && (entry.missing !== true || !some)) next.add(entry.key)
        continue
      }
      if (entry.groupKey !== undefined && next.delete(entry.groupKey)) {
        for (const member of membersOf(entry.groupKey)) next.add(member)
      }
      next.delete(entry.key)
    }
    return next
  }
  const stateOf = (selected: ReadonlySet<string>, line: Line): SelectionState => {
    const key = ownKey(line)
    const covered = itemsOf(line).filter(entry => isCovered(selected, entry))
    if (key !== undefined) return selected.has(key) ? 'all' : covered.length > 0 ? 'some' : 'none'
    if (covered.length === 0) return 'none'
    const present = itemsOf(line).filter(entry => entry.missing !== true)
    return (present.length > 0 ? present : itemsOf(line)).every(entry => isCovered(selected, entry)) ? 'all' : 'some'
  }
  return {
    change,
    state: (selected, lines) => {
      const present = lines.filter(line => line.group.kind !== 'missing')
      if (lines.every(line => stateOf(selected, line) === 'none')) return 'none'
      return (present.length > 0 ? present : lines).every(line => stateOf(selected, line) === 'all') ? 'all' : 'some'
    },
    invert: (selected, lines) => {
      // A partly selected group flips member by member; every other header flips as one line.
      const single = lines.flatMap((line): readonly Line[] => {
        if (ownKey(line) !== undefined && stateOf(selected, line) !== 'some') return [line]
        return itemsOf(line).map(item => ({ id: item.key, group: line.group, item }))
      })
      const off = single.filter(line => stateOf(selected, line) !== 'none')
      const on = single.filter(line => stateOf(selected, line) === 'none' && line.item?.missing !== true)
      return change(change(selected, off, false), on, true)
    },
  }
}
