/**
 * The Workspace Sessions page and its Trash view: the main panel the
 * Workspace header menu opens, its injected Host actions, and the outcome of
 * one bulk action.
 * @see [All sessions](../../../README.md#all-sessions)
 */
import type {
  HostObservable, InjectFace, PropsLocale, PropsRuntime,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionActivity, WorkspaceId, WorkspaceTrashListItem } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionSearchResultItem } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
// Type-only: the `main` slot declaration this page registers into.
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'

/** Which list the page shows. */
export type SessionsPanelView = 'sessions' | 'trash'

/** The Workspace whose Sessions the page shows, and the selected view. */
export interface SessionsPanelTarget {
  readonly workspaceId: WorkspaceId
  readonly view: SessionsPanelView
}

/** One bulk action over selected Sessions. */
export type SessionBulkAction = 'archive' | 'unarchive' | 'trash' | 'export'

/** One Session a bulk action found running, with the work that would stop. */
export interface SessionBulkActiveEntry {
  readonly sessionId: SessionId
  readonly activity: readonly SessionActivity[]
}

/**
 * What one bulk action did. `active` means the Host refused the whole request
 * because these Sessions still run work, and nothing changed; repeating the
 * action with `stopActivity` stops that work first. `done` counts the Sessions
 * the action changed and those that stayed.
 */
export type SessionBulkOutcome =
  | { readonly kind: 'done'; readonly count: number; readonly failed: number }
  | { readonly kind: 'active'; readonly sessions: readonly SessionBulkActiveEntry[] }

/** The trash as the page last read it. */
export type SessionsTrashState =
  | { readonly phase: 'loading' }
  | { readonly phase: 'error'; readonly message: string }
  | {
    readonly phase: 'ready'
    /** Trashed Sessions, most recently trashed first. */
    readonly items: readonly WorkspaceTrashListItem[]
    /** Whole days a trashed Session stays restorable; `0` when automatic purging is disabled. */
    readonly retentionDays: number
  }

/** Host actions and plugin-private state the page reads through its registration. */
export type SessionsPanelInjected = {
  hooks: {
    /** The Workspace the page shows, or none before the menu first opened it. */
    panelTarget: HostObservable<SessionsPanelTarget | null>
    /** Whether a Session exporter is registered through `UiWorkspace.registerSessionExport`. */
    exportAvailable: HostObservable<boolean>
    /** The trash, read again each time the Trash view opens and after each restore or purge. */
    trash: HostObservable<SessionsTrashState>
  }
  /** Switch between the Sessions and Trash views. */
  setView: (view: SessionsPanelView) => void
  /** Leave the page for the Conversation. */
  closePanel: () => void
  /** Open one unarchived Session in the Conversation. */
  open: (sessionId: SessionId) => void
  /**
   * Content-search the named Sessions; every hit among them is returned.
   * @returns the hits, best match first; rejects when the Host search fails.
   */
  searchContent: (query: string, sessionIds: readonly SessionId[], signal: AbortSignal) => Promise<readonly SessionSearchResultItem[]>
  /** The most Sessions one content search may name. */
  searchScopeMaxSessions: number
  /**
   * Run one bulk action over the selected Sessions. Archive and trash refuse
   * as `active` while any of them runs work unless `stopActivity` is set; the
   * outcome notice is shown by the action itself.
   * @returns what the action did; rejects when the Host request fails.
   */
  runBulk: (
    action: SessionBulkAction, sessionIds: readonly SessionId[], options?: { readonly stopActivity?: boolean },
  ) => Promise<SessionBulkOutcome>
  /** Read the trash again after a failed read. */
  refreshTrash: () => void
  /** Restore one trashed Session and reread the trash; rejects with the Host refusal. */
  restoreSession: (sessionId: SessionId) => Promise<void>
  /** Permanently delete one trashed Session and reread the trash; rejects with the Host refusal. */
  purgeSession: (sessionId: SessionId) => Promise<void>
}

/** Complete props of the Workspace Sessions page. */
export type SessionsPanelProps =
  PropsRuntime<'main'>
  & InjectFace<SessionsPanelInjected>
  & PropsLocale<'workspace'>
