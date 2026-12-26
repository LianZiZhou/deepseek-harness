/**
 * Registers the Workspace Sessions page: the `main` panel, the Workspace menu
 * entry that opens it, and the Host actions its bulk gestures and Trash view use.
 * @see [All sessions](../../../README.md#all-sessions)
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ISessions, SessionSearchItem } from '@deepseek-ai/dsh-api-session-controller/client'
import type { IWorkspaces, WorkspaceArchiveError, WorkspaceTrashError } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import { IconFlatListOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { RowToast } from '../contract/slots.ts'
import type { SessionExporter, UiWorkspace } from '../navigation.ts'
import type { WorkspaceGroupingState } from '../grouping.ts'
import type { RemoteEndpoint } from '@deepseek-ai/dsh-api-remote-access/client'
import { panelMembers } from './model.ts'
import type {
  SessionBulkAction, SessionBulkActiveEntry, SessionBulkIssue, SessionBulkResult,
  SessionsPanelInjected, SessionsPanelTarget, SessionsPanelView, SessionsScope,
  SessionsTrashState,
} from '../contract/session-panel.ts'
import { SessionsPanel } from './SessionsPanel.tsx'

/** The `main` panel key of the page. */
export const SESSIONS_PANEL_ID = 'workspace-sessions' as MainPanelId

/** What the page needs from the plugin that registers it. */
export interface SessionsPanelDeps {
  readonly sessions: ISessions
  readonly workspaces: IWorkspaces
  /** Open one Session in the Conversation, leaving the page. */
  readonly openSession: (sessionId: SessionId) => void
  /** Show one Workspace notice. */
  readonly notify: (toast: RowToast) => void
  /** The exporter `UiWorkspace.registerSessionExport` last registered; Export is offered while one exists. */
  readonly exporter: ObservableSnapshot<{ readonly download: SessionExporter } | null>
  /** The Workspace locale seat for menu labels. */
  readonly t: (key: 'menu.allSessions' | 'menu.allChats' | 'menu.archiveAll' | 'menu.trashAll') => string
  readonly pins: Pick<UiWorkspace, 'pinSession' | 'unpinSession'>
  readonly grouping: ObservableSnapshot<WorkspaceGroupingState | null>
  /** First pause in milliseconds before an incomplete content search repeats; later pauses double. */
  readonly searchRetryMs: ObservableSnapshot<number | undefined>
  /** Longest such pause in milliseconds. */
  readonly searchRetryMaxMs: ObservableSnapshot<number | undefined>
}

/**
 * Read every hit one scoped content search has now, page by page.
 * @param sessions - Session service that streams the search.
 * @param request - search text, Session scope, and whether the search follows an earlier pass.
 * @param signal - cancellation of the search.
 * @returns the hits, and whether the Host index covers every Session.
 */
async function readScopedHits(
  sessions: ISessions,
  request: { readonly query: string; readonly sessionIds: readonly SessionId[]; readonly continuation: boolean },
  signal: AbortSignal,
): Promise<{ readonly items: readonly SessionSearchItem[]; readonly complete: boolean }> {
  const items: SessionSearchItem[] = []
  for (;;) {
    const before = items.length
    let more = false
    let complete = true
    for await (const frame of sessions.searchStream({
      query: request.query, sessionIds: request.sessionIds, archived: 'include',
      ...before === 0 ? {} : { seen: items.map(item => item.sessionId) },
      ...request.continuation || before > 0 ? { continuation: true } : {},
    }, signal)) {
      if (frame.type === 'matches') {
        items.push(...frame.items)
        continue
      }
      if (!frame.available) throw new Error('session search is unavailable')
      more = frame.hasMore
      complete = frame.complete || (frame.progress !== undefined && frame.progress.state !== 'indexing')
    }
    if (!more || items.length === before) return { items, complete }
  }
}

/** Wait `ms`, or reject with the abort reason as soon as `signal` aborts. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const stop = (): void => {
      clearTimeout(timer)
      reject(signal.reason as Error)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop)
      resolve()
    }, ms)
    signal.addEventListener('abort', stop, { once: true })
  })
}

function messageOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

/**
 * The running work a refused archive or trash request reported, or nothing
 * for any other failure. Client plugin bundles do not share error-class
 * identity, so the check goes by name.
 * @param reason - the rejection.
 * @returns the active Sessions, or undefined.
 */
export function activeRefusal(reason: unknown): readonly SessionBulkActiveEntry[] | undefined {
  if (!(reason instanceof Error)) return undefined
  if (reason.name === 'WorkspaceArchiveError') {
    const { rpcError } = reason as WorkspaceArchiveError
    return rpcError.code === 'session-archive/active' ? rpcError.details.sessions : undefined
  }
  if (reason.name === 'WorkspaceTrashError') {
    const { rpcError } = reason as WorkspaceTrashError
    return rpcError.code === 'session-trash/active' ? rpcError.details.sessions : undefined
  }
  return undefined
}

/**
 * Register the page, its menu entry, and its export availability.
 * @param ctx - the Workspace plugin context.
 * @param deps - Session and Workspace services and the plugin's navigation and notices.
 */
export function registerSessionsPanel(ctx: Context, deps: SessionsPanelDeps): void {
  const { sessions, workspaces, notify, exporter, grouping } = deps
  let opening = 0
  const recentTrash = new Map<SessionId, number>()
  const target = createSnapshotStore<SessionsPanelTarget | null>(null)
  const exportAvailable = createSnapshotStore(false)
  const trash = createSnapshotStore<SessionsTrashState>({ phase: 'loading' })
  let trashRead = 0
  const refreshTrash = (): Promise<void> => {
    const read = ++trashRead
    if (trash.getSnapshot().phase !== 'ready') trash.set({ phase: 'loading' })
    return workspaces.listTrash().then((value) => {
      if (read !== trashRead) return
      const items = [...value.items].sort((a, b) => b.trashedAt - a.trashedAt)
      const recent = items.filter(item => !item.purging && recentTrash.get(item.sessionId) === item.trashedAt).map(item => item.sessionId)
      trash.set({ phase: 'ready', items, recent, retentionDays: value.retentionDays })
    }).catch((reason: unknown) => {
      if (read !== trashRead) return
      console.warn('workspace trash read failed:', reason)
      trash.set({ phase: 'error', message: reason instanceof Error ? reason.message : String(reason) })
    })
  }
  const show = (next: SessionsPanelTarget): void => {
    target.set(next)
    if (next.view === 'trash') void refreshTrash()
    ctx.layout.selectPanel(SESSIONS_PANEL_ID)
  }
  ctx.effect(() => {
    const sync = (): void => { exportAvailable.set(exporter.getSnapshot() !== null) }
    sync()
    return exporter.subscribe(sync)
  }, 'ui-workspace: Session export availability')

  const members = (scope: SessionsScope) => panelMembers(
    scope, sessions.list.getSnapshot(), workspaces.list.getSnapshot(), grouping.getSnapshot(),
  )
  const allowed = (id: SessionId, action: RemoteEndpoint) => ctx.remoteAccess.source('session', id, action).getSnapshot()
  const endpoints = { archive: 'workspace/archiveSessions', trash: 'workspace/trashSessions', unarchive: 'workspace/unarchiveSession',
    pin: 'workspace/pinSession', unpin: 'workspace/unpinSession', export: 'session/events' } satisfies Record<SessionBulkAction, RemoteEndpoint>
  const prepareBulk: SessionsPanelInjected['prepareBulk'] = (scope, action, ids) => {
    const available = new Set(members(scope))
    const snapshot = workspaces.list.getSnapshot()
    const archived = new Set(snapshot.archivedSessionIds)
    const pinned = new Set(snapshot.pinnedSessionIds)
    const sessionIds: SessionId[] = []
    const skipped: SessionId[] = []
    for (const id of new Set(ids)) {
      const wrongState = (action === 'archive' && archived.has(id))
        || (action === 'unarchive' && !archived.has(id))
        || (action === 'pin' && (archived.has(id) || pinned.has(id)))
        || (action === 'unpin' && !pinned.has(id))
      if (!available.has(id) || wrongState || !allowed(id, endpoints[action])) skipped.push(id)
      else sessionIds.push(id)
    }
    return { scope, action, sessionIds, skipped }
  }

  const finish = (
    action: SessionBulkAction | 'restore', count: number, issues: SessionBulkIssue[], listIncomplete = false,
  ): SessionBulkResult => {
    const failed = issues.filter(issue => issue.kind === 'failed').length
    notify({ kind: 'sessionsChanged', action, count, failed, listIncomplete })
    return { kind: 'done', count, issues }
  }
  const runBulk: SessionsPanelInjected['runBulk'] = async (plan, stopActivity) => {
    const { scope, action } = plan
    const checked = prepareBulk(scope, action, plan.sessionIds)
    const { sessionIds, skipped } = checked
    const excluded = [...plan.skipped, ...skipped]
    const issues: SessionBulkIssue[] = excluded.map(id => ({ kind: 'skipped', id }))
    if (sessionIds.length === 0) return finish(action, 0, issues)
    if (action === 'archive' || action === 'trash') {
      const confirmed = new Set(stopActivity?.map(entry => entry.sessionId))
      const statuses = ctx.uiSession.sessionStatus.getSnapshot()
      const list = sessions.list.getSnapshot()
      const started = sessionIds.some(id => !confirmed.has(id) && (statuses.get(id)?.running ?? list.byId[id]?.running))
      const stop = stopActivity !== undefined && confirmed.size > 0 && !started ? { confirmedActivity: stopActivity } : {}
      const changed = new Set<SessionId>()
      const failures = new Map<SessionId, string>()
      try {
        if (action === 'archive') {
          const archived = await workspaces.archiveSessions(sessionIds, stop)
          for (const id of archived) changed.add(id)
          if (archived.length > 0) ctx.emit('workspace/sessions-archived', archived)
        } else {
          const result = await workspaces.trashSessions(sessionIds, stop)
          if (scope.kind === 'ungrouped' && result.trashed.length > 0) recentTrash.clear()
          for (const item of result.trashed) {
            changed.add(item.sessionId)
            if (scope.kind === 'ungrouped') recentTrash.set(item.sessionId, item.trashedAt)
          }
          for (const item of result.failures) failures.set(item.sessionId, item.message)
          if (result.failures.some(item => item.reason === 'not-found')) {
            // The Host no longer stores a listed Session, so the held list is stale.
            void sessions.refresh().catch((reason: unknown) => {
              console.warn('workspace session list refresh after trash failed:', reason)
            })
          }
        }
      } catch (reason) {
        const active = activeRefusal(reason)
        if (active !== undefined) {
          return { kind: 'active', sessions: active, plan: { ...checked, skipped: excluded } }
        }
        for (const id of sessionIds) failures.set(id, messageOf(reason))
      }
      for (const id of sessionIds) {
        if (changed.has(id)) continue
        const message = failures.get(id)
        issues.push(message === undefined ? { kind: 'skipped', id } : { kind: 'failed', id, message })
      }
      return finish(action, changed.size, issues)
    }

    // 单条置顶会把该项放到最前，逆序执行保持面板中的相对顺序。
    const order = action === 'pin' ? sessionIds.toReversed() : sessionIds
    let count = 0
    for (const id of order) {
      if (prepareBulk(scope, action, [id]).sessionIds.length === 0) {
        issues.push({ kind: 'skipped', id })
        continue
      }
      try {
        switch (action) {
          case 'pin': await deps.pins.pinSession(id); break
          case 'unpin': await deps.pins.unpinSession(id); break
          case 'unarchive': await workspaces.unarchiveSession(id); break
          case 'export': {
            const registered = exporter.getSnapshot()
            if (registered === null) throw new Error('no Session exporter is registered')
            await registered.download(id)
            break
          }
          default: return assertNever(action, 'bulk action')
        }
        count++
      } catch (reason) {
        issues.push({ kind: 'failed', id, message: messageOf(reason) })
      }
    }
    return finish(action, count, issues)
  }

  const finishRestore = async (restored: SessionId[], issues: SessionBulkIssue[]): Promise<SessionBulkResult> => {
    const trashRead = refreshTrash()
    let listIncomplete = false
    if (restored.length > 0) {
      // 恢复只写入持久化，不会为未打开的会话推送新增事件。
      try {
        await sessions.refresh()
        const listed = new Set(sessions.list.getSnapshot().ids)
        listIncomplete = restored.some(id => !listed.has(id))
      } catch (reason) {
        console.warn('workspace session list refresh after restore failed:', reason)
        listIncomplete = true
      }
    }
    await trashRead
    return finish('restore', restored.length, issues, listIncomplete)
  }

  const restoreRecent: SessionsPanelInjected['restoreRecent'] = async (ids) => {
    const current = await workspaces.listTrash()
    const entries = new Map(current.items.map(item => [item.sessionId, item]))
    const issues: SessionBulkIssue[] = []
    const restored: SessionId[] = []
    for (const id of new Set(ids)) {
      const item = entries.get(id)
      const snapshot = workspaces.list.getSnapshot()
      if (target.getSnapshot()?.scope.kind !== 'ungrouped' || item === undefined || item.purging
        || recentTrash.get(id) !== item.trashedAt || !allowed(id, 'workspace/restoreSession')
        || snapshot.phase !== 'ready' || snapshot.state !== 'idle'
        || snapshot.items.some(row => row.sessionIds.includes(id))
        || grouping.getSnapshot()?.groups.some(group => group.sessionIds.includes(id))) {
        issues.push({ kind: 'skipped', id })
        continue
      }
      try {
        await workspaces.restoreSession(id)
        recentTrash.delete(id)
        restored.push(id)
      } catch (reason) {
        issues.push({ kind: 'failed', id, message: messageOf(reason) })
      }
    }
    return finishRestore(restored, issues)
  }

  const injected = (): SessionsPanelInjected => ({
    hooks: { panelTarget: target, exportAvailable, trash, workspaceGrouping: grouping },
    setView: (view: SessionsPanelView) => {
      const current = target.getSnapshot()
      if (current !== null) show({ scope: current.scope, opening: current.opening, view })
    },
    closePanel: () => { ctx.layout.selectPanel(null) },
    open: deps.openSession,
    searchContent: async (query, sessionIds, signal, onPartial) => {
      let delay: number | undefined
      for (;;) {
        const { items, complete } = await readScopedHits(sessions, { query, sessionIds, continuation: delay !== undefined }, signal)
        const first = deps.searchRetryMs.getSnapshot()
        const max = deps.searchRetryMaxMs.getSnapshot()
        // Without the synced pauses an incomplete search is not repeated.
        if (complete || first === undefined || max === undefined) return items
        onPartial(items)
        delay = Math.min(delay === undefined ? first : delay * 2, max)
        await pause(delay, signal)
      }
    },
    searchScopeMaxSessions: sessions.searchScopeMaxSessions,
    prepareBulk,
    runBulk,
    restoreRecent,
    refreshTrash: () => { void refreshTrash() },
    restoreSession: async (sessionId) => {
      await workspaces.restoreSession(sessionId)
      recentTrash.delete(sessionId)
      await finishRestore([sessionId], [])
    },
    purgeSession: async (sessionId) => {
      await workspaces.purgeSession(sessionId)
      notify({ kind: 'sessionsChanged', action: 'purge', count: 1, failed: 0 })
      await refreshTrash()
    },
  })
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: SESSIONS_PANEL_ID, locale: 'workspace', inject: injected,
  }, SessionsPanel))
  ctx.slots.inject('contextMenu.icon', () => ctx.slots.register(
    { name: 'contextMenu.icon', key: 'workspace.allSessions' }, IconFlatListOutlineRegular,
  ))
  ctx.effect(() => ctx.contextMenus.register({
    id: 'workspace.allSessions', target: 'workspace', order: 260,
    // A management page: it opens only for a Peer that may change the Sessions it lists.
    resolve: ({ workspaceId }) => ctx.remoteAccess.source('workspace', workspaceId, 'workspace/archiveSessions').getSnapshot()
      ? [{
        id: 'allSessions', label: deps.t('menu.allSessions'), icon: { key: 'workspace.allSessions' },
        run: () => { show({ scope: { kind: 'workspace', workspaceId }, view: 'sessions', opening: ++opening }) },
      }]
      : [],
  }), 'workspace: all sessions menu action')
  ctx.effect(() => ctx.contextMenus.register({
    id: 'workspace.ungrouped', target: 'ungrouped', order: 50,
    observe: () => [sessions.list, workspaces.list, grouping, ctx.locale],
    resolve: () => {
      const scope: SessionsScope = { kind: 'ungrouped' }
      const ids = members(scope)
      const archived = new Set(workspaces.list.getSnapshot().archivedSessionIds)
      const archive = prepareBulk(scope, 'archive', ids.filter(id => !archived.has(id)))
      const trashAll = prepareBulk(scope, 'trash', ids)
      return [
        { id: 'allSessions', label: deps.t('menu.allChats'), icon: { key: 'workspace.allSessions' },
          run: () => { show({ scope, view: 'sessions', opening: ++opening }) } },
        { id: 'archive', label: deps.t('menu.archiveAll'), icon: { key: 'workspace.archive' },
          disabled: archive.sessionIds.length === 0, run: () => { show({ scope, view: 'sessions', opening: ++opening, confirm: archive }) } },
        { id: 'trash', label: deps.t('menu.trashAll'), icon: { key: 'workspace.delete' }, danger: true, separatorBefore: true,
          disabled: trashAll.sessionIds.length === 0, run: () => { show({ scope, view: 'sessions', opening: ++opening, confirm: trashAll }) } },
      ]
    },
  }), 'workspace: ungrouped session actions')
}
