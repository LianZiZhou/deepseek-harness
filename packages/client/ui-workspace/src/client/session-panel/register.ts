/**
 * Registers the Workspace Sessions page: the `main` panel, the Workspace menu
 * entry that opens it, and the Host actions its bulk gestures and Trash view use.
 * @see [All sessions](../../../README.md#all-sessions)
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type { IWorkspaces, WorkspaceArchiveError, WorkspaceTrashError } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import { IconFlatListOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { RowToast } from '../contract/slots.ts'
import type { SessionExporter } from '../navigation.ts'
import type {
  SessionBulkActiveEntry, SessionBulkOutcome, SessionsPanelInjected, SessionsPanelTarget, SessionsPanelView,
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
  readonly t: (key: 'menu.allSessions') => string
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
  const { sessions, workspaces, notify, exporter } = deps
  const target = createSnapshotStore<SessionsPanelTarget | null>(null)
  const exportAvailable = createSnapshotStore(false)
  const trash = createSnapshotStore<SessionsTrashState>({ phase: 'loading' })
  let trashRead = 0
  const refreshTrash = (): void => {
    const read = ++trashRead
    if (trash.getSnapshot().phase !== 'ready') trash.set({ phase: 'loading' })
    workspaces.listTrash().then((value) => {
      if (read !== trashRead) return
      trash.set({ phase: 'ready', items: [...value.items].sort((a, b) => b.trashedAt - a.trashedAt), retentionDays: value.retentionDays })
    }).catch((reason: unknown) => {
      if (read !== trashRead) return
      console.warn('workspace trash read failed:', reason)
      trash.set({ phase: 'error', message: reason instanceof Error ? reason.message : String(reason) })
    })
  }
  const show = (next: SessionsPanelTarget): void => {
    target.set(next)
    if (next.view === 'trash') refreshTrash()
    ctx.layout.selectPanel(SESSIONS_PANEL_ID)
  }
  ctx.effect(() => {
    const sync = (): void => { exportAvailable.set(exporter.getSnapshot() !== null) }
    sync()
    return exporter.subscribe(sync)
  }, 'ui-workspace: Session export availability')

  const runBulk: SessionsPanelInjected['runBulk'] = async (action, sessionIds, options = {}) => {
    const stop = options.stopActivity === true ? { stopActivity: true } : {}
    let outcome: SessionBulkOutcome
    try {
      switch (action) {
        case 'archive': {
          const archived = await workspaces.archiveSessions(sessionIds, stop)
          outcome = { kind: 'done', count: archived.length, failed: 0 }
          if (archived.length > 0) ctx.emit('workspace/sessions-archived', archived)
          break
        }
        case 'unarchive': {
          const results = await Promise.allSettled(sessionIds.map(id => workspaces.unarchiveSession(id)))
          const failed = results.filter(result => result.status === 'rejected').length
          outcome = { kind: 'done', count: results.length - failed, failed }
          break
        }
        case 'trash': {
          const result = await workspaces.trashSessions(sessionIds, stop)
          outcome = { kind: 'done', count: result.trashed.length, failed: result.failures.length }
          break
        }
        case 'export': {
          const registered = exporter.getSnapshot()
          if (registered === null) throw new Error('no Session exporter is registered')
          for (const id of sessionIds) await registered.download(id)
          outcome = { kind: 'done', count: sessionIds.length, failed: 0 }
          break
        }
        /* v8 ignore next 2 -- closed-union backstop. */
        default:
          return assertNever(action, 'bulk action')
      }
    } catch (reason) {
      const active = activeRefusal(reason)
      if (active !== undefined) return { kind: 'active', sessions: active }
      throw reason
    }
    notify({ kind: 'sessionsChanged', action, count: outcome.count, failed: outcome.failed })
    return outcome
  }

  const injected = (): SessionsPanelInjected => ({
    hooks: { panelTarget: target, exportAvailable, trash },
    setView: (view: SessionsPanelView) => {
      const current = target.getSnapshot()
      if (current !== null) show({ ...current, view })
    },
    closePanel: () => { ctx.layout.selectPanel(null) },
    open: deps.openSession,
    searchContent: async (query, sessionIds, signal) => {
      const result = await sessions.search(query, signal, { sessionIds })
      if (!result.ok) throw new Error(result.error.message)
      return result.value.items
    },
    searchScopeMaxSessions: sessions.searchScopeMaxSessions,
    runBulk,
    refreshTrash,
    restoreSession: async (sessionId) => {
      await workspaces.restoreSession(sessionId)
      notify({ kind: 'sessionsChanged', action: 'restore', count: 1, failed: 0 })
      refreshTrash()
    },
    purgeSession: async (sessionId) => {
      await workspaces.purgeSession(sessionId)
      notify({ kind: 'sessionsChanged', action: 'purge', count: 1, failed: 0 })
      refreshTrash()
    },
  })
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: SESSIONS_PANEL_ID, locale: 'workspace', inject: injected,
  }, SessionsPanel))
  ctx.slots.inject('contextMenu.icon', () => ctx.slots.register(
    { name: 'contextMenu.icon', key: 'workspace.allSessions' }, IconFlatListOutlineRegular,
  ))
  ctx.effect(() => ctx.contextMenus.register({
    id: 'workspace.allSessions', target: 'workspace', order: 50,
    // A management page: it opens only for a Peer that may change the Sessions it lists.
    resolve: ({ workspaceId }) => ctx.remoteAccess.source('workspace', workspaceId, 'workspace/archiveSessions').getSnapshot()
      ? [{
        id: 'allSessions', label: deps.t('menu.allSessions'), icon: { key: 'workspace.allSessions' },
        run: () => { show({ workspaceId, view: 'sessions' }) },
      }]
      : [],
  }), 'workspace: all sessions menu action')
}
