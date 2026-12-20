/**
 * Browser-safe request, result, and state-stream vocabulary for the Workspace
 * and directory-picking Remote namespaces this package owns. The picking seam
 * declares its own listing types, so they are re-exported here rather than
 * restated: a browser consumer reads the very declaration the backend answers.
 */

import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  SessionActivity, SessionTrashFailure, WorkspaceId, WorkspaceTrashedSession,
} from '@deepseek-ai/dsh-workspace/types'

export type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
export type {
  SessionActivity, SessionActivityItem, SessionActivityKind, SessionActivityKindMap,
  SessionTrashFailure, SessionTrashFailureReason, WorkspaceTrashedSession,
} from '@deepseek-ai/dsh-workspace/types'
export type { DirectoryEntry, DirectoryListing } from '@deepseek-ai/dsh-host-directory-picker/types'

/** One durable Workspace projected for browser consumers. */
export interface WorkspaceView {
  readonly workspaceId: WorkspaceId
  /** Canonical host directory path. */
  readonly path: string
  /** User-visible title. */
  readonly title: string
  /** Sessions accounted to this Workspace in manual order. */
  readonly sessionIds: readonly SessionId[]
  /** ISO-8601 creation instant. */
  readonly createdAt: string
  /** ISO-8601 last-mutation instant. */
  readonly updatedAt: string
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The requested directory cannot back a Workspace. */
    'workspace/invalid-path': { readonly path: string }
    /** Another Workspace already uses the requested name. */
    'workspace/name-conflict': { readonly name: string }
    /**
     * The Session still has running work — its own turn, a subagent, a
     * background job, or an active schedule — so archiving was refused
     * without a write; `activity` names what must stop first.
     */
    'workspace/session-active': {
      readonly sessionId: SessionId
      readonly activity: readonly SessionActivity[]
    }
    /**
     * At least one of the Workspace's unarchived Sessions still has running
     * work, so archiving its Sessions was refused without a write; `sessions`
     * names every active Session and what must stop first.
     */
    'workspace/sessions-active': {
      readonly workspaceId: WorkspaceId
      readonly sessions: readonly {
        readonly sessionId: SessionId
        readonly activity: readonly SessionActivity[]
      }[]
    }
    /**
     * At least one Session a trash request would move, owned subagent and
     * side Sessions included, still has running work, so nothing moved;
     * `sessions` names every active Session and what must stop first.
     */
    'session-trash/active': {
      readonly sessions: readonly {
        readonly sessionId: SessionId
        readonly activity: readonly SessionActivity[]
      }[]
    }
    /**
     * A Workspace deletion with `deleteSessions` kept the registration because
     * these Sessions did not move to the trash; the others did.
     */
    'session-trash/incomplete': {
      readonly workspaceId: WorkspaceId
      readonly failures: readonly SessionTrashFailure[]
    }
    /** A stored Session already uses the trashed Session's id, so it cannot be restored. */
    'session-trash/conflict': { readonly sessionId: SessionId }
    /** The trashed Session's purge started, so it can no longer be restored. */
    'session-trash/purging': { readonly sessionId: SessionId }
    /**
     * At least one Session an archive request named still has running work,
     * so nothing was archived; `sessions` names every active Session and what
     * must stop first.
     */
    'session-archive/active': {
      readonly sessions: readonly {
        readonly sessionId: SessionId
        readonly activity: readonly SessionActivity[]
      }[]
    }
    /** The Session or its anchor is not in the Workspace's manual order. */
    'workspace/move-invalid': {
      readonly workspaceId: WorkspaceId
      readonly sessionId: SessionId
      readonly beforeSessionId?: SessionId
    }
    /** The verb needs an interaction the composed backend does not serve. */
    'directory-picker/unavailable': { readonly capability: string }
    /** The target is not fully qualified, or the backend cannot list it. */
    'directory-picker/unreadable': { readonly path: string }
    /** A child of that name is already there. */
    'directory-picker/exists': { readonly path: string }
    /** The parent is not fully qualified, the name is not one segment, or creation failed. */
    'directory-picker/create-failed': { readonly path: string }
  }
}

/** Existing directory requested for Workspace adoption. */
export interface WorkspaceCreateRequest {
  readonly path: string
}

/** Created or previously registered Workspace. */
export interface WorkspaceCreateValue {
  readonly workspace: WorkspaceView
  readonly created: boolean
}

/** Workspace title mutation. */
export interface WorkspaceRenameRequest {
  readonly workspaceId: WorkspaceId
  readonly title: string
}

/** Workspace mutation returning the complete changed row. */
export interface WorkspaceValue {
  readonly workspace: WorkspaceView
}

/** Workspace registration deletion. */
export interface WorkspaceDeleteRequest {
  readonly workspaceId: WorkspaceId
  /**
   * Also move every Session the Workspace accounts, archived ones included,
   * to the trash; the registration stays when any of them cannot move.
   * Defaults to false, which keeps every Session.
   */
  readonly deleteSessions?: boolean
  /** With `deleteSessions`, stop running work instead of refusing as `session-trash/active`. */
  readonly stopActivity?: boolean
}

/** Receipt after one Workspace registration is deleted. */
export interface WorkspaceDeleteValue {
  readonly deleted: true
}

/** DOM-insertBefore-like Workspace order mutation. */
export interface WorkspaceInsertBeforeRequest {
  readonly workspaceId: WorkspaceId
  readonly beforeWorkspaceId?: WorkspaceId
}

/** Complete Workspace registry order after a mutation. */
export interface WorkspaceOrderValue {
  readonly workspaceIds: readonly WorkspaceId[]
}

/** DOM-insertBefore-like Session membership order mutation. */
export interface WorkspaceInsertSessionBeforeRequest {
  readonly workspaceId: WorkspaceId
  readonly sessionId: SessionId
  readonly beforeSessionId?: SessionId
}

/** Session requested for archival from Workspace grouping surfaces. */
export interface WorkspaceArchiveSessionRequest {
  readonly sessionId: SessionId
  /**
   * Stop the Session's running work — its turn, subagent descendants, owned
   * background jobs, and active schedules — instead of refusing the archive
   * as `workspace/session-active`. The stops are requested before the
   * archive write and are not awaited; the response arrives once the archive
   * set is durable.
   */
  readonly stopActivity?: boolean
}

/** Session requested for restoration from the archived Session list. */
export interface WorkspaceUnarchiveSessionRequest {
  readonly sessionId: SessionId
}

/** Complete archived Session set after a mutation. */
export interface WorkspaceArchiveValue {
  readonly archivedSessionIds: readonly SessionId[]
}

/** Workspace whose unarchived Sessions are requested for archival. */
export interface WorkspaceArchiveAllSessionsRequest {
  readonly workspaceId: WorkspaceId
}

/** Archive result for one Workspace's Sessions. */
export interface WorkspaceArchiveAllSessionsValue extends WorkspaceArchiveValue {
  /** Sessions this call archived, in Workspace order; empty when every member was already archived. */
  readonly newlyArchivedSessionIds: readonly SessionId[]
}

/** Sessions requested for archival, from any Workspace. */
export interface WorkspaceArchiveSessionsRequest {
  /** Sessions to archive; already archived and repeated ids count once. */
  readonly sessionIds: readonly SessionId[]
  /** Stop running work instead of refusing the whole request as `session-archive/active`. */
  readonly stopActivity?: boolean
}

/** Session requested for pinning ahead of unpinned Sessions on grouping surfaces. */
export interface WorkspacePinSessionRequest {
  readonly sessionId: SessionId
}

/** Session requested for removal from the pin set. */
export interface WorkspaceUnpinSessionRequest {
  readonly sessionId: SessionId
}

/** Complete pinned Session set after a mutation, most recently pinned first. */
export interface WorkspacePinValue {
  readonly pinnedSessionIds: readonly SessionId[]
}

/** Complete reconnect baseline for Workspace browser state. */
export interface WorkspaceBaseline {
  readonly items: readonly WorkspaceView[]
  readonly archivedSessionIds: readonly SessionId[]
  /** Registry-global pin set, most recently pinned first. */
  readonly pinnedSessionIds: readonly SessionId[]
}

/**
 * One ordered Workspace change after a generation's baseline. `replace`
 * carries the complete state that supersedes everything delivered before it
 * in the generation; it is a change, not a new generation's opening frame.
 */
export type WorkspaceFollowIncrement =
  | { readonly type: 'replace'; readonly value: WorkspaceBaseline }
  | { readonly type: 'upsert'; readonly workspace: WorkspaceView }
  | { readonly type: 'remove'; readonly workspaceId: WorkspaceId }
  | { readonly type: 'order'; readonly workspaceIds: readonly WorkspaceId[] }
  | { readonly type: 'archived'; readonly archivedSessionIds: readonly SessionId[] }
  | { readonly type: 'pinned'; readonly pinnedSessionIds: readonly SessionId[] }

/** Workspace state stream; every generation starts with exactly one baseline. */
export type WorkspaceFollowFrame =
  | { readonly type: 'baseline'; readonly value: WorkspaceBaseline }
  | WorkspaceFollowIncrement

/** Sessions requested for the trash. */
export interface WorkspaceTrashSessionsRequest {
  /** Sessions to move; each moves with the subagent and side Sessions it owns. */
  readonly sessionIds: readonly SessionId[]
  /** Stop running work instead of refusing the whole request as `session-trash/active`. */
  readonly stopActivity?: boolean
}

/** Outcome of a trash request. */
export interface WorkspaceTrashSessionsValue {
  /** Sessions now in the trash, in request order. */
  readonly trashed: readonly WorkspaceTrashedSession[]
  /** Requested Sessions that stayed, with the reason. */
  readonly failures: readonly SessionTrashFailure[]
}

/** One trashed Session as the trash list reports it. */
export interface WorkspaceTrashListItem extends WorkspaceTrashedSession {
  /** Title the projection cache held for the Session; absent when it had none or the cache is not mounted. */
  readonly title?: string
}

/** Every trashed Session the caller may see. */
export interface WorkspaceTrashListValue {
  readonly items: readonly WorkspaceTrashListItem[]
  /** Whole days a trashed Session stays restorable; `0` when automatic purging is disabled. */
  readonly retentionDays: number
}

/** One trashed Session addressed for restore or purge. */
export interface WorkspaceTrashedSessionRequest {
  readonly sessionId: SessionId
}

/** Receipt after a trashed Session is restored. */
export interface WorkspaceRestoreSessionValue {
  readonly restored: true
}

/** Receipt after a trashed Session is purged. */
export interface WorkspacePurgeSessionValue {
  readonly purged: true
}
