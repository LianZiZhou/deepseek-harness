/** The groups and Workspaces the debugger is active in, as a selection list over the stored scope. */

import { memo, useCallback, useMemo, useState, type ReactNode } from 'react'
import {
  ChoiceMenu, EVERY_ITEM, PageRowsSkeleton, relativeTime, SelectionList, SelectionListHeader, SelectionListMark,
  SelectionListNote, SelectionListRow,
  type MenuEntry, type SelectionLineState, type SelectionListConditions, type SelectionListCopy, type SelectionState,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { WorkspaceGroupView } from '@deepseek-ai/dsh-client-ui-workspace/client'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import { abbreviateHomePath } from '@deepseek-ai/dsh-util-workspace-path'
import {
  groupEntries, isCovered, matchEntries, scopeEntries, scopeRules, selectionOf, settingsOf, startsFolded,
  type ScopeActivity, type ScopeBasis, type ScopeEntry, type ScopeFacet, type ScopeGroup, type ScopeNames, type ScopeOrder,
  type ScopeSelectionSettings,
} from './scope-list.ts'

type Translate = PropsLocale<'subagentDebugger'>['t']

/** The stored scope, the lists to select from, and the writer. */
export interface ScopeListProps {
  readonly value: ScopeSelectionSettings
  /** Current Workspace groups; empty while grouping is switched off. */
  readonly groups: readonly WorkspaceGroupView[]
  readonly workspaces: WorkspaceSnapshot
  readonly activity: ReadonlyMap<string, ScopeActivity>
  /** Host account home, for paths shown as `~/…`. */
  readonly home: string | undefined
  /** Active locale id, for relative times. */
  readonly locale: string
  readonly disabled: boolean
  readonly write: (next: ScopeSelectionSettings) => void
  readonly t: Translate
}

const SKELETON_ROWS = 4
const ORDERS: readonly ScopeOrder[] = ['sidebar', 'recent', 'name']
const RELATIVE_UNITS = { minutes: 'minute', hours: 'hour', days: 'day', months: 'month', years: 'year' } as const

/** The list's copy in the page's language. */
function listCopy(t: Translate): SelectionListCopy {
  return {
    search: t('scope.search'), filter: t('scope.filter'), scope: t('scope.show'), scopeAll: t('scope.showAll'),
    scopeSelected: t('scope.showSelected'), openAll: t('scope.openAll'), foldAll: t('scope.foldAll'), selectAll: t('scope.selectAll'),
    selectResults: count => t('scope.selectResults', { count }), selectedCount: count => t('scope.selectedCount', { count }),
    invert: t('scope.invert'), clear: t('scope.clear'), rangeHint: t('scope.rangeHint'), noMatch: t('scope.noMatch'),
    clearConditions: t('scope.clearConditions'), noneSelected: t('scope.noneSelected'), showAll: t('scope.showEverything'),
    keys: t('scope.keys'), keyClick: t('scope.keyClick'), keySpace: t('scope.keySpace'), keyRange: t('scope.keyRange'),
    keyRangeRow: t('scope.keyRangeRow'), keyToggle: t('scope.keyToggle'), keyAll: t('scope.keyAll'), keyUndo: t('scope.keyUndo'),
    keyMove: t('scope.keyMove'), keyFold: t('scope.keyFold'), keySearch: t('search'),
  }
}

/** When an entry was last used, in the shortest form of the language. */
function usedText(usedAt: number, now: number, locale: string): string {
  const { unit, n } = relativeTime(usedAt, now)
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'short' })
  return unit === 'now' ? format.format(0, 'second') : format.format(-n, RELATIVE_UNITS[unit])
}

/**
 * Render the selection list. Every step writes the scope at once, like the switches of the page.
 * @param props - the stored scope, the lists, and the writer.
 * @returns the list, or its skeleton until the Workspaces arrive.
 */
export function ScopeList({ value, groups, workspaces, activity, home, locale, disabled, write, t }: ScopeListProps): ReactNode {
  const selected = useMemo(() => selectionOf(value), [value])
  const ready = workspaces.phase === 'ready'
  const [conditions, setConditions] = useState<SelectionListConditions<ScopeFacet>>(EVERY_ITEM)
  const [order, setOrder] = useState<ScopeOrder>('sidebar')
  // The conditions and the order compare against this moment, so rows stay in place while ticks and replies go on.
  const [basis, setBasis] = useState<ScopeBasis>(() => ({ selected, activity, now: Date.now() }))

  const copy = useMemo(() => listCopy(t), [t])
  const names = useMemo((): ScopeNames => ({
    defaultWorkspace: t('workspace.defaultName'), outside: t('scope.outside'), ungrouped: t('scope.ungrouped'),
    workspaces: t('scope.workspaces'), missing: t('scope.missing'),
  }), [t])
  // An entry that is gone stays listed after it is cleared, until the conditions change.
  const stored = useMemo(() => new Set([...basis.selected, ...selected]), [basis.selected, selected])
  const entries = useMemo(() => scopeEntries(stored, groups, workspaces, names), [stored, groups, workspaces, names])
  const index = useMemo(() => {
    const titles = new Map(groups.map(group => [`group:${group.id}`, group.title]))
    return new TextSearchIndex(entries, entry => ({
      fuzzy: [entry.title, entry.groupKey === undefined ? undefined : titles.get(entry.groupKey)], substring: [entry.path],
    }))
  }, [entries, groups])
  const result = useMemo(() => matchEntries(index, conditions, basis), [index, conditions, basis])
  const shown = useMemo(
    () => groupEntries(result, entries, groups, order, basis.activity, names), [result, entries, groups, order, basis.activity, names],
  )
  const rules = useMemo(() => scopeRules(entries), [entries])
  const starts = useCallback((group: ScopeGroup) => startsFolded(group, entries.length), [entries.length])

  const narrow = useCallback((next: Partial<SelectionListConditions<ScopeFacet>>): void => {
    setConditions(previous => ({ ...previous, ...next }))
    setBasis({ selected, activity, now: Date.now() })
  }, [selected, activity])
  const arrange = useCallback((chosen: string): void => {
    narrow({})
    setOrder(ORDERS.find(entry => entry === chosen) ?? 'sidebar')
  }, [narrow])
  const select = useCallback((next: ReadonlySet<string>): void => { write(settingsOf(next)) }, [write])

  const markOf = useCallback((key: string): string => {
    const last = activity.get(key)
    if (last === undefined) return ''
    return last.running ? t('scope.runningNow') : usedText(last.usedAt, Date.now(), locale)
  }, [activity, locale, t])
  const header = useCallback((group: ScopeGroup, line: SelectionLineState & { readonly folded: boolean }): ReactNode => {
    const chosen = group.items.filter(entry => isCovered(selected, entry))
    return (
      <ScopeHeader {...line} group={group} state={rules.state(selected, [{ id: group.id, group }])} selected={chosen.length}
        whole={selected.has(group.id)} mark={markOf(group.id)}
        summary={line.folded ? chosen.map(entry => entry.title).join(', ') : ''} t={t} />
    )
  }, [rules, selected, markOf, t])
  const row = useCallback((entry: ScopeEntry, _group: ScopeGroup, line: SelectionLineState): ReactNode => (
    <ScopeRow key={entry.key} {...line} entry={entry} checked={isCovered(selected, entry)} home={home} mark={markOf(entry.key)} t={t} />
  ), [selected, home, markOf, t])

  if (!ready) return <PageRowsSkeleton label={t('loading')} rows={SKELETON_ROWS} />
  const covered = (list: readonly ScopeEntry[]): number => list.filter(entry => isCovered(selected, entry)).length
  const filters: readonly MenuEntry[] = [
    { type: 'label', id: 'use', text: t('scope.use') },
    { id: 'recent', label: t('scope.recent') },
    { id: 'running', label: t('scope.running') },
    ...groups.length === 0 ? [] : [
      { type: 'separator' as const, id: 'membership' },
      { id: 'ungrouped', label: t('scope.ungrouped') },
    ],
  ]
  return (
    <SelectionList label={t('scope.list')} copy={copy} groups={shown} rules={rules} selected={selected} onSelect={select}
      locked={disabled} conditions={conditions} onNarrow={narrow} startsFolded={starts}
      result={{ total: result.length, selected: covered(result) }}
      toolbar={{
        total: entries.length, selected: covered(entries), filters,
        order: (
          <ChoiceMenu bare label={t('scope.order')} value={t(`scope.order.${order}`)} selected={order}
            items={ORDERS.map(entry => ({ id: entry, label: t(`scope.order.${entry}`) }))} onSelect={arrange} />
        ),
      }}
      renderHeader={header} renderRow={row}
    />
  )
}

/** Props of a header; `whole` says that the group itself is selected, and `summary` names what a folded one holds. */
interface ScopeHeaderProps extends SelectionLineState {
  readonly group: ScopeGroup
  readonly folded: boolean
  readonly state: SelectionState
  readonly selected: number
  readonly whole: boolean
  readonly mark: string
  readonly summary: string
  readonly t: Translate
}

/** One header: a Workspace group, a section of Workspaces, or the line of the Sessions outside every Workspace. */
const ScopeHeader = memo(function ScopeHeader({
  group, folded, state, selected, whole, mark, summary, t, ...line
}: ScopeHeaderProps): ReactNode {
  const total = group.items.length
  const counts = total === 0 ? {} : { folded, count: selected === 0 || selected === total ? String(total) : `${selected} / ${total}` }
  const note = group.kind === 'missing' ? t('scope.missingHint')
    : group.kind === 'group' && whole ? t('scope.wholeGroup')
      : group.kind === 'group' && total === 0 ? t('scope.emptyGroup') : undefined
  return (
    <SelectionListHeader {...line} {...counts} id={group.id} name={group.title} state={state}
      label={[
        total === 0 ? group.title : t('scope.groupLabel', { name: group.title, selected, total }), note, group.kind === 'outside' ? mark : '',
      ].filter(Boolean).join(', ')}
    >
      {note === undefined ? null : <SelectionListNote kind="explain">{note}</SelectionListNote>}
      {note === undefined && summary !== '' ? <SelectionListNote kind="summary">{summary}</SelectionListNote> : null}
      {group.kind === 'outside' ? <SelectionListMark>{mark}</SelectionListMark> : null}
    </SelectionListHeader>
  )
})

/** Props of a row. */
interface ScopeRowProps extends SelectionLineState {
  readonly entry: ScopeEntry
  readonly checked: boolean
  readonly home: string | undefined
  readonly mark: string
  readonly t: Translate
}

/** One Workspace, or a selected entry that is gone. */
const ScopeRow = memo(function ScopeRow({ entry, checked, home, mark, t, ...line }: ScopeRowProps): ReactNode {
  const detail = entry.path === undefined ? t(entry.kind === 'group' ? 'scope.kindGroup' : 'scope.kindWorkspace')
    : abbreviateHomePath(entry.path, home)
  return (
    <SelectionListRow {...line} id={entry.key} name={entry.title} checked={checked} detail={detail} detailTitle={entry.path ?? detail}
      label={[entry.title, detail, mark].filter(Boolean).join(', ')}
    >
      <SelectionListMark>{mark}</SelectionListMark>
    </SelectionListRow>
  )
})
