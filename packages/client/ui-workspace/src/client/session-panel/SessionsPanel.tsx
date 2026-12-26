/**
 * 工作区或未分组的会话管理面板，以及共享回收站。
 * @see [All sessions](../../../README.md#all-sessions)
 */
import { useCallback, useEffect, useMemo, useState, type ChangeEvent } from 'react'
import clsx from 'clsx'
import {
  Button, Checkbox, IconCloseOutlineRegular, IconSearchOutlineRegular, IconSlidersTwoOutlineRegular, Input, Menu, Modal,
  SegmentedControl, StateDot, Tag, Tooltip, relativeTime,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { WorkspaceTrashListItem } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  SessionBulkAction, SessionBulkActiveEntry, SessionBulkIssue, SessionBulkPlan,
  SessionsPanelProps, SessionsPanelTarget, SessionsPanelView,
} from '../contract/session-panel.ts'
import { activityLine } from '../activity.ts'
import {
  contentSearchScope, invertSelection, panelMembers, panelRows, pruneSelection,
  type PanelArchiveFilter, type PanelRow, type PanelSortDirection, type PanelSortKey,
} from './model.ts'
import css from './SessionsPanel.module.css'

/** Rows rendered before the first Show more, and added by each. */
const PAGE_SIZE = 50
/** Pause between the latest keystroke and a Host content-search request. */
const SEARCH_DEBOUNCE_MS = 250
/** `session.search` query bound, in UTF-16 code units. */
const SEARCH_QUERY_MAX_CODE_UNITS = 500

type T = SessionsPanelProps['t']

interface Confirmation {
  readonly plan: SessionBulkPlan
  readonly mode: 'selected' | 'matching' | 'all'
  readonly active?: readonly SessionBulkActiveEntry[]
}

function dateLabel(at: number, t: T): string {
  const d = new Date(at)
  return t('date.ymd', { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() })
}

function agoLabel(at: number, now: number, t: T): string {
  const { unit, n } = relativeTime(at, now)
  return unit === 'now' ? t('time.now') : t('time.ago', { t: t(`time.${unit}`, { n }) })
}

function messageOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

/**
 * The page: header, view switch, and the selected view for the targeted Workspace.
 * @param props - the page's runtime, injected Host actions, and locale seat.
 * @returns the page.
 */
export function SessionsPanel(props: SessionsPanelProps) {
  const { usePanelTarget, useWorkspaces, setView, closePanel, t } = props
  const target = usePanelTarget(value => value)
  const workspaces = useWorkspaces(state => state.items)
  const scope = target?.scope
  const workspace = scope?.kind === 'workspace' ? workspaces.find(item => item.workspaceId === scope.workspaceId) : undefined
  const workspaceTitle = workspace === undefined ? '' : workspaceDisplayTitle(workspace.title, t('workspace.defaultName'))
  const title = scope?.kind === 'ungrouped' ? t('group.ungrouped') : workspaceTitle
  const view: SessionsPanelView = target?.view ?? 'sessions'
  const sessionsTitle = scope?.kind === 'ungrouped' ? t('menu.allChats') : t('panel.title')
  return (
    <div className={css.page}>
      <div className={css.content}>
        <header className={css.head}>
          <h1 className={css.title}>{view === 'trash' ? t('panel.trashTitle') : sessionsTitle}</h1>
          {view === 'sessions' && title !== '' && <div className={css.subtitle}>{title}</div>}
          <SegmentedControl
            id="workspace-sessions-view"
            className={css.views}
            label={t('panel.views')}
            value={view}
            options={[{ value: 'sessions', label: t('panel.view.sessions') }, { value: 'trash', label: t('panel.view.trash') }]}
            onChange={setView}
          />
          <Tooltip label={t('panel.close')} side="bottom" delayMs={500} portal>
            <button type="button" className={css.close} aria-label={t('panel.close')} onClick={closePanel}>
              <IconCloseOutlineRegular size={16} />
            </button>
          </Tooltip>
        </header>
        <div role="tabpanel" id={`workspace-sessions-view-${view}-panel`} aria-labelledby={`workspace-sessions-view-${view}`}>
          {view === 'trash' && <TrashView {...props} ungrouped={scope?.kind === 'ungrouped'} />}
          {view === 'sessions' && (target === null || (scope?.kind === 'workspace' && workspace === undefined)
            ? <p className={css.empty}>{t('panel.workspaceMissing')}</p>
            : <SessionsView key={target.opening} {...props} target={target} />)}
        </div>
      </div>
    </div>
  )
}

/** 每次从标题菜单重新打开时重置查询、筛选和选择。 */
function SessionsView({
  target, setView, useSessions, useWorkspaces, useWorkspaceGrouping, useSessionStatus, useExportAvailable,
  searchContent, searchScopeMaxSessions, prepareBulk, runBulk, open, t,
}: SessionsPanelProps & { target: SessionsPanelTarget }) {
  const { scope } = target
  const list = useSessions(state => state)
  const snapshot = useWorkspaces(state => state)
  const grouping = useWorkspaceGrouping(state => state)
  const sessionIds = useMemo(() => panelMembers(scope, list, snapshot, grouping), [scope, list, snapshot, grouping])
  const pinned = useMemo(() => new Set(snapshot.pinnedSessionIds), [snapshot.pinnedSessionIds])
  const archivedIds = snapshot.archivedSessionIds
  const archived = useMemo(() => new Set(archivedIds), [archivedIds])
  const statuses = useSessionStatus(state => state)
  const exportAvailable = useExportAvailable(value => value)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<PanelArchiveFilter>('unarchived')
  const [sortKey, setSortKey] = useState<PanelSortKey>('updated')
  const [direction, setDirection] = useState<PanelSortDirection>('desc')
  const [content, setContent] = useState<{ query: string; items: Parameters<typeof panelRows>[0]['contentHits'] }>({ query: '', items: [] })
  const [searchFailed, setSearchFailed] = useState(false)
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<SessionId>>(() => new Set())
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [issues, setIssues] = useState<readonly SessionBulkIssue[]>([])
  const [confirm, setConfirm] = useState<Confirmation | null>(() =>
    target.confirm === undefined ? null : { plan: target.confirm, mode: 'all' })
  const [optionsOpen, setOptionsOpen] = useState(false)

  const trimmed = query.trim()
  // The scope's ids, not the list snapshot, key the request: running flags and titles change the snapshot often.
  const scopeKey = useMemo(
    () => contentSearchScope({ sessionIds, list, archived, filter }, searchScopeMaxSessions).join('\n'),
    [archived, filter, list, searchScopeMaxSessions, sessionIds],
  )
  useEffect(() => {
    if (trimmed === '' || trimmed.length > SEARCH_QUERY_MAX_CODE_UNITS || scopeKey === '') return undefined
    const scope = scopeKey.split('\n') as SessionId[]
    const controller = new AbortController()
    const timer = setTimeout(() => {
      const show = (items: Awaited<ReturnType<typeof searchContent>>): void => {
        if (controller.signal.aborted) return
        setSearchFailed(false)
        setContent({ query: trimmed, items })
      }
      searchContent(trimmed, scope, controller.signal, show).then(show).catch((reason: unknown) => {
        if (controller.signal.aborted) return
        console.warn('workspace session content search failed:', reason)
        setSearchFailed(true)
      })
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [scopeKey, searchContent, trimmed])

  const rows = useMemo(() => panelRows({
    sessionIds, list, archived, filter, sortKey, direction, query,
    contentHits: content.query === trimmed ? content.items : [],
  }), [archived, content, direction, filter, list, query, sessionIds, sortKey, trimmed])
  const liveSelection = pruneSelection(selected, rows)
  const selectedIds = rows.filter(row => liveSelection.has(row.id)).map(row => row.id)
  const visible = rows.slice(0, visibleCount)
  const now = Date.now()

  const toggle = useCallback((id: SessionId, on: boolean): void => {
    setSelected((current) => {
      const next = new Set(current)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])

  const perform = useCallback((request: Confirmation): void => {
    setBusy(true)
    setError(null)
    setIssues([])
    runBulk(request.plan, request.active).then((outcome) => {
      setBusy(false)
      if (outcome.kind === 'active') {
        setConfirm({ mode: request.mode, plan: outcome.plan, active: outcome.sessions })
        return
      }
      setConfirm(null)
      setIssues(outcome.issues)
      if (request.plan.action !== 'export') setSelected(new Set())
    }).catch((reason: unknown) => {
      setBusy(false)
      setConfirm(null)
      setError(messageOf(reason))
    })
  }, [runBulk])

  const selectedArchived = selectedIds.filter(id => archived.has(id))
  const selectedUnarchived = selectedIds.filter(id => !archived.has(id))
  const titleOf = useCallback((id: SessionId): string => list.byId[id]?.title?.trim() || t('session.untitled'), [list, t])
  const allSelected = rows.length > 0 && selectedIds.length === rows.length
  const changeQuery = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    setQuery(event.target.value)
    setVisibleCount(PAGE_SIZE)
  }, [])
  const closeOptions = useCallback((): void => { setOptionsOpen(false) }, [])
  const toggleOptions = useCallback((): void => { setOptionsOpen(value => !value) }, [])
  const selectOption = useCallback((id: string): void => {
    const [group, value] = id.split(':') as [string, string]
    if (group === 'sort') {
      // Each field starts in its natural reading order: times newest first, titles A to Z.
      setSortKey(value as PanelSortKey)
      setDirection(value === 'title' ? 'asc' : 'desc')
    }
    else if (group === 'direction') setDirection(value as PanelSortDirection)
    else if (group === 'filter') { setFilter(value as PanelArchiveFilter); setVisibleCount(PAGE_SIZE) }
    setOptionsOpen(false)
  }, [])
  const toggleSelecting = useCallback((): void => { setSelecting(value => !value); setSelected(new Set()) }, [])
  const selectAll = useCallback((on: boolean): void => { setSelected(on ? new Set(rows.map(row => row.id)) : new Set()) }, [rows])
  const invert = useCallback((): void => { setSelected(invertSelection(liveSelection, rows)) }, [liveSelection, rows])
  const clear = useCallback((): void => { setSelected(new Set()) }, [])
  const act = useCallback((action: SessionBulkAction, ids: readonly SessionId[]): void => {
    const plan = prepareBulk(scope, action, ids)
    const mode = allSelected && (trimmed !== '' || filter !== 'all') ? 'matching' : 'selected'
    if (scope.kind === 'ungrouped' && (action === 'archive' || action === 'trash')) {
      setConfirm({ plan, mode })
    } else perform({ plan, mode })
  }, [allSelected, filter, perform, prepareBulk, scope, trimmed])
  const selectedPinned = selectedIds.filter(id => pinned.has(id))
  const selectedUnpinned = selectedUnarchived.filter(id => !pinned.has(id))
  const showMore = useCallback((): void => { setVisibleCount(count => count + PAGE_SIZE) }, [])
  const cancelConfirm = useCallback((): void => {
    if (busy) return
    if (target.confirm !== undefined) setView('sessions')
    setConfirm(null)
  }, [busy, setView, target.confirm])
  const running = useCallback((id: SessionId) => statuses.get(id)?.running ?? list.byId[id]?.running ?? false, [statuses, list])
  const submit = useCallback(() => {
    if (confirm === null) return
    if (target.confirm !== undefined) setView('sessions')
    perform(confirm)
  }, [confirm, perform, setView, target.confirm])
  const pinSelected = useCallback(() => { act('pin', selectedUnpinned) }, [act, selectedUnpinned])
  const unpinSelected = useCallback(() => { act('unpin', selectedPinned) }, [act, selectedPinned])
  const archiveSelected = useCallback(() => { act('archive', selectedUnarchived) }, [act, selectedUnarchived])
  const unarchiveSelected = useCallback(() => { act('unarchive', selectedArchived) }, [act, selectedArchived])
  const exportSelected = useCallback(() => { act('export', selectedIds) }, [act, selectedIds])
  const trashSelected = useCallback(() => { act('trash', selectedIds) }, [act, selectedIds])

  return (
    <>
      <div className={css.toolbar}>
        <Input
          className={css.search as string}
          type="search"
          icon={<IconSearchOutlineRegular size={14} />}
          value={query}
          placeholder={t('panel.search')}
          aria-label={t('panel.search')}
          maxLength={SEARCH_QUERY_MAX_CODE_UNITS}
          onChange={changeQuery}
        />
        <Menu
          open={optionsOpen}
          onClose={closeOptions}
          items={[
            { type: 'label' as const, id: 'sort-label', text: t('orderBy.label') },
            { id: 'sort:updated', label: t('orderBy.updated') },
            { id: 'sort:created', label: t('panel.sort.created') },
            { id: 'sort:title', label: t('panel.sort.title') },
            { type: 'separator' as const, id: 'direction-separator' },
            { id: 'direction:desc', label: t(sortKey === 'title' ? 'panel.sort.titleDesc' : 'panel.sort.newest') },
            { id: 'direction:asc', label: t(sortKey === 'title' ? 'panel.sort.titleAsc' : 'panel.sort.oldest') },
            { type: 'separator' as const, id: 'filter-separator' },
            { type: 'label' as const, id: 'filter-label', text: t('filterBy.label') },
            { id: 'filter:unarchived', label: t('viewOptions.hideArchived') },
            { id: 'filter:all', label: t('panel.filter.all') },
            { id: 'filter:archived', label: t('viewOptions.onlyArchived') },
          ]}
          selectedIds={[`sort:${sortKey}`, `direction:${direction}`, `filter:${filter}`]}
          onSelect={selectOption}
          align="end"
          dense
          portal
          anchor={(
            <Tooltip label={t('viewOptions.label')} side="bottom" delayMs={500} portal>
              <Button
                variant="outline"
                className={css.viewOptions}
                aria-label={t('viewOptions.label')}
                aria-haspopup="menu"
                aria-expanded={optionsOpen}
                onClick={toggleOptions}
              >
                <IconSlidersTwoOutlineRegular size={16} />
              </Button>
            </Tooltip>
          )}
        />
        <Button variant="outline" onClick={toggleSelecting}>
          {t(selecting ? 'panel.selectDone' : 'panel.select')}
        </Button>
      </div>
      {selecting && (
        <div className={css.selectionBar} role="toolbar" aria-label={t('panel.selection')}>
          <Checkbox
            className={css.selectAll}
            checked={allSelected}
            indeterminate={!allSelected && selectedIds.length > 0}
            label={t('panel.selectAll', { n: rows.length })}
            disabled={rows.length === 0 || busy}
            onChange={selectAll}
          />
          <Button variant="ghost" size="sm" disabled={rows.length === 0 || busy} onClick={invert}>
            {t('panel.invert')}
          </Button>
          <Button variant="ghost" size="sm" disabled={selectedIds.length === 0 || busy} onClick={clear}>
            {t('panel.clear')}
          </Button>
          <span className={css.selectedCount} aria-live="polite">{t('panel.selected', { n: selectedIds.length })}</span>
          <div className={css.bulkActions}>
            {scope.kind === 'ungrouped' && (
              <>
                <Button variant="outline" size="sm" disabled={selectedUnpinned.length === 0 || busy}
                  onClick={pinSelected}>
                  {t('actions.pin')}
                </Button>
                <Button variant="outline" size="sm" disabled={selectedPinned.length === 0 || busy}
                  onClick={unpinSelected}>
                  {t('actions.unpin')}
                </Button>
              </>
            )}
            <Button variant="outline" size="sm" disabled={selectedUnarchived.length === 0 || busy}
              onClick={archiveSelected}>
              {t('actions.archive')}
            </Button>
            <Button variant="outline" size="sm" disabled={selectedArchived.length === 0 || busy}
              onClick={unarchiveSelected}>
              {t('actions.unarchive')}
            </Button>
            {exportAvailable && (
              <Button variant="outline" size="sm" disabled={selectedIds.length === 0 || busy}
                onClick={exportSelected}>
                {t('panel.action.export')}
              </Button>
            )}
            <Button variant="outline" size="sm" className={css.danger} disabled={selectedIds.length === 0 || busy}
              onClick={trashSelected}>
              {t('panel.action.trash')}
            </Button>
          </div>
        </div>
      )}
      {error !== null && <div className={css.error} role="alert">{t('panel.actionFailed', { message: error })}</div>}
      <BulkIssues issues={issues} t={t} />
      {searchFailed && trimmed !== '' && <div className={css.notice} role="status">{t('panel.searchFailed')}</div>}
      <div className={css.count}>{t(rows.length === 1 ? 'sessions.count.one' : 'sessions.count.other', { n: rows.length })}</div>
      {rows.length === 0
        ? <p className={css.empty}>{t(trimmed !== '' ? 'search.noMatches' : filter === 'archived' ? 'empty.noneArchived' : 'empty.none')}</p>
        : (
          <ul className={css.list}>
            {visible.map(row => (
              <SessionRow
                key={row.id}
                row={row}
                now={now}
                running={running(row.id)}
                pinned={pinned.has(row.id)}
                selecting={selecting}
                selected={liveSelection.has(row.id)}
                onToggle={toggle}
                onOpen={open}
                t={t}
              />
            ))}
          </ul>
        )}
      {rows.length > visible.length && (
        <Button variant="ghost" size="sm" className={css.more} onClick={showMore}>
          {t('panel.showMore', { n: Math.min(PAGE_SIZE, rows.length - visible.length) })}
        </Button>
      )}
      {confirm !== null && (
        <BulkConfirmDialog
          request={confirm}
          running={running}
          busy={busy}
          titleOf={titleOf}
          onCancel={cancelConfirm}
          onConfirm={submit}
          t={t}
        />
      )}
    </>
  )
}

/** One listed Session; an unarchived row opens on click outside select mode. */
function SessionRow({ row, now, running, pinned, selecting, selected, onToggle, onOpen, t }: {
  row: PanelRow
  now: number
  running: boolean
  pinned: boolean
  selecting: boolean
  selected: boolean
  onToggle: (id: SessionId, on: boolean) => void
  onOpen: (id: SessionId) => void
  t: T
}) {
  const title = row.title === '' ? t('session.untitled') : row.title
  const toggle = useCallback((on: boolean): void => { onToggle(row.id, on) }, [onToggle, row.id])
  const body = (
    <>
      <span className={css.rowMain}>
        {selecting
          ? <Checkbox className={css.rowCheck} label={title} title={t('panel.selectRow', { title })} checked={selected} onChange={toggle} />
          : <span className={css.rowTitle}>{title}</span>}
        {row.snippet !== undefined && <span className={css.snippet}>{row.snippet}</span>}
      </span>
      <span className={css.rowMeta}>
        {running && <span className={css.running} title={t('status.running')}><StateDot state="ongoing" /></span>}
        {pinned && <Tag tone="neutral">{t('row.pinned')}</Tag>}
        {row.archived && <Tag tone="neutral">{t('panel.archivedTag')}</Tag>}
        <span>{t('panel.updated', { time: agoLabel(row.updatedAt, now, t) })}</span>
        <span>{t('panel.created', { date: dateLabel(row.createdAt, t) })}</span>
      </span>
    </>
  )
  return (
    <li className={clsx(selecting && css.rowSelecting, selected && css.rowSelected)}>
      {selecting
        ? <div className={css.rowButton}>{body}</div>
        : row.archived
          ? <div className={clsx(css.rowButton, css.rowArchived)} aria-description={t('panel.archivedNotOpenable')}>{body}</div>
          : <button type="button" className={css.rowButton} onClick={() => { onOpen(row.id) }}>{body}</button>}
    </li>
  )
}

function BulkConfirmDialog({ request, running, busy, titleOf, onCancel, onConfirm, t }: {
  request: Confirmation
  running: (id: SessionId) => boolean
  busy: boolean
  titleOf: (id: SessionId) => string
  onCancel: () => void
  onConfirm: () => void
  t: T
}) {
  const { plan, active, mode } = request
  const trash = plan.action === 'trash'
  const runningIds = plan.sessionIds.filter(running)
  const action = t(trash ? 'panel.action.trash' : 'actions.archive')
  const title = t(trash ? 'panel.stop.title.trash' : 'panel.stop.title.archive')
  const stop = t(trash ? 'panel.stop.confirm.trash' : 'panel.stop.confirm.archive')
  return (
    <Modal
      open
      onClose={onCancel}
      closeLabel={t('close')}
      title={active === undefined ? action : title}
      description={t(`panel.confirm.${mode}`, { n: plan.sessionIds.length })}
      footer={(
        <>
          <Button variant="outline" disabled={busy} onClick={onCancel}>{t('cancel')}</Button>
          <Button variant="outline" className={css.danger} disabled={busy || plan.sessionIds.length === 0} onClick={onConfirm}>
            {active === undefined ? action : stop}
          </Button>
        </>
      )}
    >
      {trash && mode === 'all' && <p>{t('panel.confirm.includesArchived')}</p>}
      {active === undefined && <p>{t('panel.confirm.running', { n: runningIds.length })}</p>}
      {active !== undefined && (
        <p>{t(active.length === 1 ? 'panel.stop.desc.one' : 'panel.stop.desc.other', { n: active.length })}</p>
      )}
      <ul className={css.activity} aria-label={t('archive.confirm.activity')}>
        {active === undefined && runningIds.map(id => <li key={id}>{titleOf(id)}</li>)}
        {active?.map(entry => (
          <li key={entry.sessionId}>
            <span className={css.activityTitle}>{titleOf(entry.sessionId)}</span>
            <ul>
              {entry.activity.map((item, index) => <li key={`${item.kind}-${String(index)}`}>{activityLine(item, t)}</li>)}
            </ul>
          </li>
        ))}
      </ul>
      <BulkIssues issues={plan.skipped.map(id => ({ kind: 'skipped', id }))} t={t} />
      {busy && <div className={css.status} role="status">{t('panel.pending')}</div>}
    </Modal>
  )
}

function BulkIssues({ issues, t }: { issues: readonly SessionBulkIssue[]; t: T }) {
  if (issues.length === 0) return null
  return (
    <ul role="alert" className={css.activity}>
      {issues.map(issue => (
        <li key={issue.id}>
          {issue.kind === 'skipped'
            ? t('panel.skipped', { id: issue.id })
            : t('panel.failed', { id: issue.id, message: issue.message })}
        </li>
      ))}
    </ul>
  )
}

/** The Trash view: every trashed Session the caller may see, with restore and permanent deletion. */
function TrashView({ useTrash, refreshTrash, restoreSession, restoreRecent, purgeSession, ungrouped, t }:
  SessionsPanelProps & { ungrouped: boolean }) {
  const state = useTrash(value => value)
  const [issues, setIssues] = useState<readonly SessionBulkIssue[]>([])
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [purgeTarget, setPurgeTarget] = useState<WorkspaceTrashListItem | null>(null)
  const act = useCallback((sessionId: SessionId, operation: (id: SessionId) => Promise<void>): void => {
    setIssues([])
    setPending(true)
    setError(null)
    operation(sessionId).then(() => {
      setPending(false)
      setPurgeTarget(null)
    }).catch((reason: unknown) => {
      setPending(false)
      setError(messageOf(reason))
    })
  }, [])
  const restore = useCallback((sessionId: SessionId): void => { act(sessionId, restoreSession) }, [act, restoreSession])
  const closePurge = useCallback((): void => { if (!pending) setPurgeTarget(null) }, [pending])
  const cancelPurge = useCallback((): void => { setPurgeTarget(null) }, [])
  const confirmPurge = useCallback((): void => {
    if (purgeTarget !== null) act(purgeTarget.sessionId, purgeSession)
  }, [act, purgeSession, purgeTarget])
  const titleOf = (item: WorkspaceTrashListItem): string => item.title ?? t('session.untitled')
  const restoreBatch = useCallback(() => {
    if (state.phase !== 'ready') return
    setPending(true)
    setIssues([])
    setError(null)
    restoreRecent(state.recent).then((result) => { setIssues(result.issues) })
      .catch((reason: unknown) => { setError(messageOf(reason)) })
      .finally(() => { setPending(false) })
  }, [restoreRecent, state])

  if (state.phase === 'loading') {
    return (
      <div className={css.list} aria-busy="true">
        {[0, 1, 2].map(i => (
          <div key={i} className={css.skeletonRow} aria-hidden="true">
            <span className={css.skeletonBar} />
            <span className={clsx(css.skeletonBar, css.skeletonBarWide)} />
          </div>
        ))}
      </div>
    )
  }
  if (state.phase === 'error') {
    return (
      <div className={css.error} role="alert">
        {t('trash.loadFailed')}
        <Button variant="ghost" size="sm" onClick={refreshTrash}>{t('trash.retry')}</Button>
      </div>
    )
  }
  return (
    <>
      <p className={css.notice}>
        {state.retentionDays > 0 ? t('trash.desc', { days: state.retentionDays }) : t('trash.descNoPurge')}
      </p>
      {error !== null && <div className={css.error} role="alert">{t('panel.actionFailed', { message: error })}</div>}
      <BulkIssues issues={issues} t={t} />
      {ungrouped && state.recent.length > 0 && (
        <Button variant="outline" size="sm" disabled={pending} onClick={restoreBatch}>
          {t('panel.restoreRecent', { n: state.recent.length })}
        </Button>
      )}
      {state.items.length === 0
        ? <p className={css.empty}>{t('trash.empty')}</p>
        : (
          <ul className={css.list}>
            {state.items.map(item => (
              <TrashRow
                key={item.sessionId}
                item={item}
                title={titleOf(item)}
                disabled={pending}
                onRestore={restore}
                onPurge={setPurgeTarget}
                t={t}
              />
            ))}
          </ul>
        )}
      {purgeTarget !== null && (
        <Modal
          open
          onClose={closePurge}
          closeLabel={t('close')}
          title={t('trash.delete.title')}
          description={t('trash.delete.desc', { title: titleOf(purgeTarget) })}
          footer={(
            <>
              <Button variant="outline" disabled={pending} onClick={cancelPurge}>{t('cancel')}</Button>
              <Button variant="outline" className={css.danger} disabled={pending}
                onClick={confirmPurge}>
                {t('trash.delete')}
              </Button>
            </>
          )}
        >
          {pending && <div className={css.status} role="status">{t('trash.delete.pending')}</div>}
          {error !== null && <div className={css.error} role="alert">{t('panel.actionFailed', { message: error })}</div>}
        </Modal>
      )}
    </>
  )
}

/** One trashed Session with its purge date and its restore and delete actions. */
function TrashRow({ item, title, disabled, onRestore, onPurge, t }: {
  item: WorkspaceTrashListItem
  title: string
  disabled: boolean
  onRestore: (sessionId: SessionId) => void
  onPurge: (item: WorkspaceTrashListItem) => void
  t: T
}) {
  const restore = useCallback((): void => { onRestore(item.sessionId) }, [item.sessionId, onRestore])
  const purge = useCallback((): void => { onPurge(item) }, [item, onPurge])
  const children = item.descendantIds.length
  return (
    <li>
      <div className={css.rowButton}>
        <span className={css.rowMain}>
          <span className={css.rowTitle}>{title}</span>
          <span className={css.snippet}>
            {item.purging
              ? t('trash.purging')
              : item.purgeAt === undefined
                ? t('trash.trashedAt', { date: dateLabel(item.trashedAt, t) })
                : t('trash.purgeAt', { date: dateLabel(item.purgeAt, t) })}
            {children > 0 && ` · ${t(children === 1 ? 'trash.children.one' : 'trash.children.other', { n: children })}`}
          </span>
        </span>
        <span className={css.rowActions}>
          {!item.purging && (
            <Button variant="outline" size="sm" disabled={disabled} onClick={restore}>{t('trash.restore')}</Button>
          )}
          <Button variant="outline" size="sm" className={css.danger} disabled={disabled} onClick={purge}>{t('trash.delete')}</Button>
        </span>
      </div>
    </li>
  )
}
