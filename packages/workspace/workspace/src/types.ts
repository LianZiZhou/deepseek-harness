/**
 * Public type vocabulary of the workspace entity: the `WorkspaceId` brand and
 * the `Workspace` consumer interface. Types only — the `WorkspaceId` factory
 * lives in `index.ts` (this file carries no runtime code).
 * @module @deepseek-ai/dsh-workspace/src/types
 */

import type { Branded } from '@deepseek-ai/dsh-brand'
import type { SessionHeader, SessionId } from '@deepseek-ai/dsh-session/types'
import type { TypertResource } from '@deepseek-ai/dsh-typert-protocol'

/**
 * Identifies one workspace record. A generated uuid, never the path: path
 * normalization rewrites paths, and a reference anchor must stay stable.
 */
export type WorkspaceId = Branded<'WorkspaceId'>

/** 由分组提供方分配的稳定标识，与分组标题无关。 */
export type WorkspaceGroupId = Branded<'WorkspaceGroupId'>

/** 成员查询时目录可用的工作区，不含会话信息。 */
export interface WorkspaceGroupWorkspace extends Pick<Workspace, 'id' | 'title' | 'path'> {
  readonly kind: 'workspace'
}

/** 单次查询的成员快照，不代表访问或委派授权。 */
export interface WorkspaceGroupMembership {
  readonly groupId: WorkspaceGroupId
  /** 该组是否开启协作。项目访问规则独立判断。 */
  readonly collaboration: boolean
  /** 属于工作区的会话按工作区归组；仅独立加入的会话按自身归组。 */
  readonly source: WorkspaceGroupWorkspace | { readonly kind: 'session'; readonly id: SessionId }
  /** 组内目录可用的工作区，包含来源工作区（如有）。 */
  readonly workspaces: readonly WorkspaceGroupWorkspace[]
}

/** 可选的分组查询。每次操作都应重新读取，不能复用之前的授权。 */
export interface WorkspaceGroups {
  /**
   * 仅用于发现委派工具，不替代执行时的成员和目录核实。
   * @param sessionId - 当前会话。
   * @returns 所属工作区是否开启组内协作，且组内还登记有其他工作区。
   */
  offersDelegation(sessionId: SessionId): boolean
  /**
   * 查询会话所属的可用工作区或单独加入分组的会话。
   * @param sessionId - 发起查询的会话。
   * @returns 当前分组；会话不存在、已归档或没有可用分组时返回 `undefined`。
   */
  forSession(sessionId: SessionId): Promise<WorkspaceGroupMembership | undefined>
  /**
   * 按工作区标识查询当前组及可用成员。
   * @param workspaceId - 发起查询的工作区。
   * @returns 当前分组；工作区不存在、目录不可用或未分组时返回 `undefined`。
   */
  forWorkspace(workspaceId: WorkspaceId): Promise<WorkspaceGroupMembership | undefined>
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertResourceMap {
    /** One Workspace; the Workspace Controller registers its default `workspaceId` wire field. */
    workspace: TypertResource<WorkspaceId>
  }

  interface RemoteErrorDetailsMap {
    /** No registration carries that Workspace identity. */
    'workspace/not-found': { readonly workspaceId: WorkspaceId }
  }
}

/**
 * Activity families a `workspace/session-activity` listener may report. This
 * package declares none: each provider merges its own key from a module both
 * its Host and Client faces import, so a consumer that renders the families
 * sees exactly the keys its program compiled and falls through to a generic
 * description for any other. The shipped providers merge `turn` (the Agent
 * registry), `job` (the job registry seam), `subagent` (the Subagent
 * runtime), and `schedule` (the Schedule plugin).
 */
export interface SessionActivityKindMap {}

/** One activity family key. */
export type SessionActivityKind = keyof SessionActivityKindMap

/** One active item of a family that has per-item identity. */
export interface SessionActivityItem {
  /** Family-specific identity: a session id, a job id, or a schedule id. */
  readonly id: string
  /** Display label when the family carries one (a job label, a subagent label). */
  readonly label?: string
}

/**
 * One reason a session counts as active for archive admission. Families with
 * per-item identity list their items so a caller can name what must stop.
 */
export interface SessionActivity {
  readonly kind: SessionActivityKind
  /** Active items of the family; absent for a family without per-item identity (`turn`). */
  readonly items?: readonly SessionActivityItem[]
}

/** 批量归档或移入回收站时，限定可停止的工作。 */
export interface BatchActivityOptions {
  /** 显式要求停止全部活动，提供确认清单时以清单为准。 */
  readonly stopActivity?: boolean
  /** 按会话、活动类型及可用的任务标识核对；新增活动需重新确认。 */
  readonly confirmedActivity?: readonly {
    readonly sessionId: SessionId
    readonly activity: readonly SessionActivity[]
  }[]
}

/**
 * One workspace: a stable id over an existing directory, a display title, and
 * an ordered candidate account of sessions. Membership validates header cwd
 * against the workspace path, but preserves an existing account when its
 * fully qualified cwd is missing. Consumers only see this interface; the
 * implementation stays private.
 */
export interface Workspace {
  /** Stable record id (generated uuid). */
  readonly id: WorkspaceId

  /**
   * Canonical directory path: the `fs.realpath` of the path given at create
   * time (trailing slashes, `..`, and symlinks all resolved). Never rewritten
   * afterwards, even when the directory disappears (see {@link status}).
   */
  readonly path: string

  /** Display title. Defaults to the final path segment, or a filesystem root's own spelling; duplicates are allowed. */
  readonly title: string

  /** ISO-8601 creation instant, stamped at create and never rewritten. */
  readonly createdAt: string

  /** ISO-8601 instant of the last durable mutation (create counts as one). */
  readonly updatedAt: string

  /**
   * Header-validated sessions in manually owned order: a new session is
   * prepended at attach, explicit reordering goes through
   * `insertSessionBefore`, and activity never reorders. The durable candidate
   * account is filtered synchronously: missing headers, invalid cwd values,
   * and canonical cwd mismatches are never returned. A fully qualified cwd
   * whose realpath or directory stat fails with ENOENT preserves an existing
   * candidate, including a dangling symlink; other filesystem failures do not.
   * A subsequent mutation prunes filtered candidates, not missing-directory
   * candidates. This does not admit new sessions or recreate directories.
   */
  readonly sessionIds: readonly SessionId[]

  /**
   * List the stored headers of the current members.
   * @returns a new array with one header per entry of {@link sessionIds}, in the same order.
   */
  getSessionHeaders(): readonly SessionHeader[]

  /**
   * Replace the display title durably.
   * @param title - New title; any string, duplicates across workspaces allowed.
   * @returns resolution after durability.
   */
  setTitle(title: string): Promise<void>

  /**
   * Prepend a session to this workspace's candidate account. An already
   * accounted id resolves without writing, aside from the durable
   * filtered-candidate prune every accepted mutation performs. A new id's
   * live or persisted
   * header cwd must resolve to an existing directory equal to {@link path};
   * unknown ids, missing or invalid cwd values, and mismatches reject without
   * writing.
   * @param sessionId - The session to record.
   * @returns resolution after durability.
   */
  attachSession(sessionId: SessionId): Promise<void>

  /**
   * Move an accounted session within the manual order, DOM-insertBefore-like:
   * with an anchor the session lands before it, without one it appends to the
   * end. Only the moved id changes position. A session or anchor absent from
   * the account rejects without writing; a move to the current position
   * resolves without writing, aside from the durable filtered-candidate
   * prune every accepted mutation performs; decided on the domain write
   * chain.
   * @param sessionId - The accounted session to move.
   * @param beforeSessionId - Accounted anchor to insert before; omitted appends.
   * @returns resolution after durability.
   */
  insertSessionBefore(sessionId: SessionId, beforeSessionId?: SessionId): Promise<void>

  /**
   * Remove a session from this workspace's account. Idempotent: an id not on
   * the account resolves without writing, aside from the durable
   * filtered-candidate prune every accepted mutation performs; decided on
   * the domain write chain like attach. Never touches the session's own stored log.
   * @param sessionId - The session to remove.
   * @returns resolution after durability.
   */
  detachSession(sessionId: SessionId): Promise<void>

  /**
   * Live directory check, uncached: whether {@link path} currently exists and
   * is a directory. A missing directory never mutates the record — the
   * directory may only be temporarily moved.
   * @returns `'ok'` when the directory exists, `'missing-dir'` otherwise.
   */
  status(): Promise<'ok' | 'missing-dir'>
}

/**
 * One trashed Session as the registry reports it: a Session the caller
 * trashed, with the subagent and side Sessions it owns that moved with it.
 */
export interface WorkspaceTrashedSession {
  readonly sessionId: SessionId
  /** Header recorded when the Session moved to the trash; absent only for an interrupted purge. */
  readonly header?: SessionHeader
  /** Unix milliseconds of the trash call. */
  readonly trashedAt: number
  /** Unix milliseconds after which the retention sweep purges it; absent when automatic purging is disabled. */
  readonly purgeAt?: number
  /** Whether a purge started and did not finish; the Session can no longer be restored. */
  readonly purging: boolean
  /** Owned subagent and side Sessions in the trash with it, purged and restored together. */
  readonly descendantIds: readonly SessionId[]
}

/** Why one requested Session did not move to the trash. */
export type SessionTrashFailureReason = 'not-found' | 'held' | 'failed'

/** One requested Session that did not move to the trash, with its reason. */
export interface SessionTrashFailure {
  readonly sessionId: SessionId
  /**
   * `not-found`: no stored or live Session has the id; `held`: a write handle
   * this process could not release, or another process, still owns its log;
   * `failed`: storage refused the move.
   */
  readonly reason: SessionTrashFailureReason
  /** Diagnostic text from the refusal. */
  readonly message: string
}

/** Outcome of one trash request over several Sessions. */
export interface TrashSessionsResult {
  /** Sessions now in the trash, in request order. */
  readonly trashed: readonly WorkspaceTrashedSession[]
  /** Requested Sessions that stayed where they were. */
  readonly failures: readonly SessionTrashFailure[]
}
