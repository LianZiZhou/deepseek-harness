/**
 * Public type vocabulary of the workspace registry: the `WorkspaceId` and
 * `EnvironmentId` brands, the `Workspace` consumer interface, and the
 * environment a project owns. Types only — the `WorkspaceId` factory lives
 * in `index.ts` (this file carries no runtime code).
 * @module @deepseek-ai/dsh-workspace/src/types
 */

import type { Branded } from '@deepseek-ai/dsh-brand'
import type { SessionHeader, SessionId } from '@deepseek-ai/dsh-session/types'
import type { TypertResource } from '@deepseek-ai/dsh-typert-protocol'

/**
 * Identifies one workspace record. A generated uuid, never a directory: the
 * record names no directory of its own, and a reference anchor must stay stable.
 */
export type WorkspaceId = Branded<'WorkspaceId'>

/** 由分组提供方分配的稳定标识，与分组标题无关。 */
export type WorkspaceGroupId = Branded<'WorkspaceGroupId'>

/** 成员查询时目录可用的工作区，不含会话信息。 */
export interface WorkspaceGroupWorkspace extends Pick<Workspace, 'id' | 'title'> {
  readonly kind: 'workspace'
  /** 工作区环境的主目录。 */
  readonly path: string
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

/** 一个工作区分组和它登记的工作区，不检查目录是否可用。 */
export interface WorkspaceGroupSummary {
  readonly id: WorkspaceGroupId
  readonly title: string
  readonly workspaceIds: readonly WorkspaceId[]
}

/** 可选的分组查询。每次操作都应重新读取，不能复用之前的授权。 */
export interface WorkspaceGroups {
  /**
   * 列出全部分组。
   * @returns 按侧栏次序排列的分组；一个工作区最多出现在一个分组里。
   */
  list(): readonly WorkspaceGroupSummary[]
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

/** Identifies one environment. A generated uuid; a Session log stores it as a plain string. */
export type EnvironmentId = Branded<'EnvironmentId'>

/**
 * A directory of an environment. Every directory is on this machine, and
 * the record stores no host.
 */
export interface DirectoryResource {
  /** Discriminant of a directory among the kinds of {@link EnvironmentResource}. */
  readonly kind: 'dir'
  /** Physical absolute directory: the `fs.realpath` of the path given when the resource was added. */
  readonly path: string
}

/**
 * One resource of an environment, a union discriminated by `kind`. The only
 * kind is a directory; a further kind joins the union as a member with its
 * own `kind` and members, and stored directory records keep their meaning.
 */
export type EnvironmentResource = DirectoryResource

/**
 * One environment: an ordered list of resources. Exactly one workspace
 * names it as its default environment; the registry creates it with that
 * workspace and deletes it with that workspace. A Session that follows it
 * names it by id in its own log and reads its directories from the
 * registry. The value is an immutable snapshot; a write returns the next
 * one.
 */
export interface Environment {
  /** Stable record id (generated uuid). */
  readonly id: EnvironmentId

  /**
   * The resources, at least one. The first is the main directory, where a
   * new Session starts; a later change of the order moves no existing
   * Session. Directories may contain each other.
   */
  readonly resources: readonly [EnvironmentResource, ...EnvironmentResource[]]

  /** ISO-8601 creation instant, stamped at create and never rewritten. */
  readonly createdAt: string

  /** ISO-8601 instant of the last durable change (create counts as one). */
  readonly updatedAt: string
}

/**
 * The environments of the registry (`ctx.workspaceRegistry.environments`).
 * Reads are synchronous; a write resolves after durability and is ordered
 * with the registry's workspace writes.
 */
export interface EnvironmentStore {
  /**
   * Look up an environment by id.
   * @param id - Environment id.
   * @returns the current snapshot, or `undefined` when no record has the id.
   */
  get(id: EnvironmentId): Environment | undefined

  /**
   * Read an environment that must exist, such as the default environment of a workspace.
   * @param id - Environment id.
   * @returns the current snapshot.
   * @throws `EnvironmentUnknownError` when no record has the id.
   */
  require(id: EnvironmentId): Environment

  /**
   * Read the main directory of an environment: the directory a new Session
   * that follows it starts in. For where a workspace starts its Sessions,
   * pass its `defaultEnvironmentId`. Readers that need this directory call this
   * method and do not interpret the order of `resources` themselves.
   * @param id - Environment id.
   * @returns the physical absolute path of the main directory.
   * @throws `EnvironmentUnknownError` when no record has the id.
   */
  mainDirectory(id: EnvironmentId): string

  /**
   * Replace the resource list of an environment. The write changes no
   * Session log: one that follows the environment takes the new directories
   * when its next turn starts. A directory the record already stores keeps
   * its stored path without a filesystem check, so a list that still names a
   * deleted directory stays valid; any other directory is resolved through
   * `fs.realpath` and stored as that physical path, because the sandbox
   * refuses a write root that passes through a symlink.
   * @param id - Environment to change.
   * @param resources - The complete new list, the main directory first. The `path` of a directory may be any
   *   fully qualified spelling of it.
   * @returns the stored environment after the change.
   * @throws `EnvironmentUnknownError` when no record has the id.
   * @throws `EnvironmentResourcesInvalidError` when the list is empty, repeats a directory, or names a new entry
   *   that is not an existing directory. Nothing is written.
   */
  setResources(id: EnvironmentId, resources: readonly EnvironmentResource[]): Promise<Environment>

  /**
   * Report which of the given resources are unavailable on this Host now: a
   * directory whose path does not resolve to an existing directory, by the
   * rule {@link setResources} applies to a new entry. The check reads the
   * filesystem alone and no record, so it also answers for a list that is
   * not stored. A stored directory can be among them, because a write does
   * not check the directories a record already holds.
   * @param resources - Resources to check.
   * @returns the unavailable ones, in the given order.
   */
  unavailable(resources: readonly EnvironmentResource[]): Promise<EnvironmentResource[]>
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
  /** Display label when the family carries one (a job's description or label, a subagent label). */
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
 * One workspace: a stable id, a display title, an ordered account of
 * Sessions, and the default environment new Sessions of the group start in. The
 * record names no directory: a Session belongs to the workspace that accounts
 * its id, whatever directory it works in. Consumers only see this interface;
 * the implementation stays private.
 */
export interface Workspace {
  /** Stable record id (generated uuid). */
  readonly id: WorkspaceId

  /**
   * Identity of the default environment: the one this workspace owns and its
   * new Sessions follow. It always names a stored environment, which
   * `environments.require` reads; `environments.mainDirectory` gives the
   * directory a new Session of this workspace starts in.
   */
  readonly defaultEnvironmentId: EnvironmentId

  /**
   * Display title. Defaults to the final path segment of the directory the workspace was created for, or a
   * filesystem root's own spelling; duplicates are allowed.
   */
  readonly title: string

  /** ISO-8601 creation instant, stamped at create and never rewritten. */
  readonly createdAt: string

  /** ISO-8601 instant of the last durable mutation (create counts as one). */
  readonly updatedAt: string

  /**
   * Accounted Sessions in manually owned order: a new Session is prepended at
   * attach, explicit reordering goes through `insertSessionBefore`, and
   * activity never reorders. The durable account is filtered synchronously:
   * an id whose Session header the registry has not indexed is never
   * returned, and a subsequent mutation prunes it. A Session's directory
   * decides nothing here.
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
   * Prepend a session to this workspace's account. An already accounted id
   * resolves without writing, aside from the durable filtered-candidate prune
   * every accepted mutation performs. A new id must name a live or persisted
   * Session that no other workspace accounts; an unknown id and an id another
   * workspace accounts reject without writing. The Session's directory is not
   * compared with anything.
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
