/**
 * Public type vocabulary of the capability library: item references, project override layers, item origins,
 * management views, and Remote request and error records. Types only — this file carries no runtime code.
 * @module @deepseek-ai/dsh-capability-library/types
 */

import type { Branded } from '@deepseek-ai/dsh-brand'
import type { DraftProblem, ServerDraft } from '@deepseek-ai/dsh-mcp-manager/server-form'
import type { McpManagedServerStatus } from '@deepseek-ai/dsh-mcp-manager/types'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'

/** Kind of one library item: a Skill addressed by its skill name, or an MCP server addressed by its `serverName`. */
export type CapabilityKind = 'skill' | 'mcp'

/** One library item: its kind and its exact skill name or MCP `serverName`. */
export interface CapabilityRef {
  readonly kind: CapabilityKind
  readonly name: string
}

/** A stored project override; an item without one in a layer inherits from the next layer. */
export type CapabilityOverride = 'on' | 'off'

/** A project override to write; `inherit` removes the override from the chosen layer. */
export type CapabilityOverrideChoice = CapabilityOverride | 'inherit'

/**
 * Where a project override is stored. `private` is the DSH home record keyed by the Workspace id and stays on this
 * machine; `shared` is `<projectRoot>/.dsh/capabilities.json`, which a team can commit. A private override wins.
 */
export type CapabilityLayer = 'private' | 'shared'

/**
 * Where one item comes from, for grouping items by origin. `git` names the repository holding a Skill directory and
 * its `origin` remote URL when one is configured; `npm` names a package that holds a Skill or that an MCP launcher
 * such as `npx` runs; `url` is the origin of a streamable-http MCP endpoint; `command` is the basename of any other
 * stdio MCP executable; `directory` is a Skill directory outside a repository or package; `provider` names the
 * Skill provider when no local directory is known; `unknown` marks an item only stored settings still name.
 */
export type CapabilitySource =
  | { readonly kind: 'git'; readonly root: string; readonly url?: string }
  | { readonly kind: 'npm'; readonly package: string }
  | { readonly kind: 'url'; readonly url: string }
  | { readonly kind: 'command'; readonly command: string }
  | { readonly kind: 'directory'; readonly path: string }
  | { readonly kind: 'provider'; readonly provider: string }
  | { readonly kind: 'unknown' }

/** One project's overrides as one layer stores them, by item name. */
export interface CapabilityOverrides {
  readonly skills: Readonly<Record<string, CapabilityOverride>>
  readonly mcp: Readonly<Record<string, CapabilityOverride>>
}

/** One item in a management listing, with its state in the requested project. */
export interface CapabilityItemView extends CapabilityRef {
  /** 管理器最近一次报告的连接状态，不含认证信息和错误详情。 */
  readonly mcpStatus?: McpManagedServerStatus['state']
  /** 注册器选中的技能来源和被遮蔽的其他路径或提供方。 */
  readonly skill?: {
    readonly origin: string
    readonly directory?: string
    readonly conflicts: readonly string[]
  }
  /** Description the Skill registry reports; absent for MCP servers. */
  readonly description?: string
  /** Origin used for grouping. */
  readonly source: CapabilitySource
  /** `project` when the item comes from the project's own files, such as `.dsh/skills` or `.dsh/mcp.json`; otherwise `global`. */
  readonly scope: 'global' | 'project'
  /**
   * The item ships with DSH or an installed plugin contributes it, rather than a user-written file or Settings entry,
   * so management surfaces must not delete it.
   */
  readonly bundled: boolean
  /** 仅用户或项目技能根目录中来源明确、未与其他技能共用的普通目录可回收。 */
  readonly removable: boolean
  /** Whether discovery currently reports the item; `false` for an item that only stored settings still name. */
  readonly present: boolean
  /**
   * Where the library-wide switch is stored: `mcp-manager` for a configured MCP manager server, whose switch is the
   * entry's `enabled` and stops or starts its connection; absent for the library's own switch, which hides the item
   * from Sessions and keeps a server connected.
   */
  readonly globalSwitch?: 'mcp-manager'
  /** The library-wide switch. */
  readonly globalEnabled: boolean
  /** Overrides of the requested project by layer; empty without a project. */
  readonly overrides: { readonly private?: CapabilityOverride; readonly shared?: CapabilityOverride }
  /** Whether a new Session of the requested project, or of no project, includes the item. */
  readonly effective: boolean
  /** Calls recorded over the last `days` days the listing request names. */
  readonly calls: number
}

/** Result of a management listing. */
export interface CapabilityListValue {
  /** The project whose overrides the views apply, when the request named one. */
  readonly workspaceId?: WorkspaceId
  /** The directory that holds the shared layer of that project. */
  readonly projectRoot?: string
  readonly items: readonly CapabilityItemView[]
}

/** Request of a management listing. */
export interface CapabilityListRequest {
  /** Project whose overrides and project-provided Skills the listing includes. */
  readonly workspaceId?: WorkspaceId
  /** Days of call counts to sum, from 1 to the configured `usageRetentionDays`; omitted means 7. */
  readonly days?: number
}

/** Request that sets the library-wide switch of several items. */
export interface CapabilityGlobalRequest {
  readonly items: readonly CapabilityRef[]
  readonly enabled: boolean
  /** Also change live Sessions now and tell their models; otherwise only new Sessions see the change. */
  readonly applyNow?: boolean
}

/** Request that writes one override choice for several items of one project. */
export interface CapabilityOverrideRequest {
  readonly workspaceId: WorkspaceId
  readonly items: readonly CapabilityRef[]
  readonly value: CapabilityOverrideChoice
  readonly layer: CapabilityLayer
  /** Also change live Sessions of the project now and tell their models; otherwise only new Sessions see the change. */
  readonly applyNow?: boolean
}

/** 目录只用于核对本次发现结果，不提供文件操作的目标路径。 */
export interface CapabilitySkillSelection {
  readonly workspaceId?: WorkspaceId
  readonly directories?: Readonly<Record<string, string>>
}

/** 按来源批量修改一个开关层。项目层须指定工作区。 */
export interface CapabilitySkillSwitchRequest extends CapabilitySkillSelection {
  readonly names: readonly string[]
  readonly change:
    | { readonly layer: 'global'; readonly enabled: boolean }
    | { readonly layer: CapabilityLayer; readonly value: CapabilityOverrideChoice }
  readonly applyNow?: boolean
}

/** 写入该层的名称及未写入的原因。 */
export interface CapabilitySkillSwitchValue {
  readonly changed: readonly string[]
  readonly skipped: readonly { readonly name: string; readonly reason: 'missing' | 'conflict' | 'unchanged' }[]
}

/** 回收一批可独立移动的技能目录。 */
export interface CapabilityRemoveSkillsRequest extends CapabilitySkillSelection {
  readonly names: readonly string[]
}

/** 单次回收产生的记录标识。 */
export type SkillTrashId = Branded<'SkillTrashId'>

/** 原目录及回收时的 Unix 毫秒时间戳。 */
export interface RecycledSkill {
  readonly id: SkillTrashId
  readonly name: string
  readonly directory: string
  readonly removedAt: number
}

/** 列出用户及指定项目的回收记录。 */
export interface CapabilitySkillTrashRequest {
  readonly workspaceId?: WorkspaceId
}

/** 按回收时间倒序排列的可恢复技能。 */
export interface CapabilitySkillTrashValue {
  readonly skills: readonly RecycledSkill[]
}

/** 只允许将选中的记录恢复到原目录。 */
export interface CapabilityRestoreSkillsRequest extends CapabilitySkillTrashRequest {
  readonly ids: readonly SkillTrashId[]
}

/** 已恢复的技能名，及仍留在回收目录中的记录或缺失的标识。 */
export interface CapabilityRestoreSkillsValue {
  readonly restored: readonly string[]
  readonly failures: readonly { readonly id: SkillTrashId; readonly reason: 'missing' | 'conflict' | 'failed' }[]
}

/** 未发现、不可独立回收或来源变化、文件系统移动失败。 */
export type CapabilityRemoveFailureReason = 'missing' | 'not-removable' | 'failed'

/** 回收失败的技能及原因。 */
export interface CapabilityRemoveFailure {
  readonly name: string
  readonly reason: CapabilityRemoveFailureReason
  /** The file system's message for `failed`. */
  readonly message?: string
}

/** 按请求顺序列出已回收的技能名及未回收的项。 */
export interface CapabilityRemoveSkillsValue {
  readonly removed: readonly string[]
  readonly failures: readonly CapabilityRemoveFailure[]
}

/** Request that checks user-installed Skills cloned from git for updates; without names, every user Skill is checked. */
export interface CapabilitySkillUpdatesRequest extends CapabilitySkillSelection {
  readonly names?: readonly string[]
}

/**
 * Why a Skill cannot be updated from git: `not-user-installed` when it is not a removable Skill in `~/.dsh/skills` or
 * `~/.agents/skills`, `not-checkout` when its directory is not the top level of a git working tree, `detached` when
 * the checkout has no current branch, and `no-upstream` when that branch tracks no remote branch.
 */
export type CapabilitySkillNotUpdatableReason = 'not-user-installed' | 'not-checkout' | 'detached' | 'no-upstream'

/**
 * The update state of one Skill's git checkout. `update-available` means the upstream branch names a commit that the
 * checkout's `HEAD` does not contain; `local-changes` means the working tree has uncommitted or untracked changes, so
 * the library does not contact the remote or update it; `failed` carries git's message with URL credentials removed.
 */
export type CapabilitySkillUpdateState =
  | { readonly state: 'up-to-date' }
  | { readonly state: 'update-available' }
  | { readonly state: 'local-changes' }
  | { readonly state: 'not-updatable'; readonly reason: CapabilitySkillNotUpdatableReason }
  | { readonly state: 'failed'; readonly message: string }

/** One Skill's update state. */
export type CapabilitySkillUpdate = { readonly name: string } & CapabilitySkillUpdateState

/** Result of an update check, one entry per checked Skill in request or listing order. */
export interface CapabilitySkillUpdatesValue {
  readonly skills: readonly CapabilitySkillUpdate[]
}

/** Request that fast-forwards user-installed Skills to their upstream branch. */
export interface CapabilityUpdateSkillsRequest extends CapabilitySkillSelection {
  readonly names: readonly string[]
}

/** One Skill an update request left unchanged: `missing` when discovery does not report it, or its check state. */
export type CapabilityUpdateFailure =
  | { readonly name: string; readonly state: 'missing' }
  | ({ readonly name: string } & Exclude<CapabilitySkillUpdateState, { readonly state: 'update-available' }>)

/** Result of an update request: fast-forwarded names in request order and the names left unchanged. */
export interface CapabilityUpdateSkillsValue {
  readonly updated: readonly string[]
  readonly failures: readonly CapabilityUpdateFailure[]
}

/** Request of recorded call counts. */
export interface CapabilityCallCountRequest {
  /** Days to sum, from 1 to the configured `usageRetentionDays`; omitted means 7. */
  readonly days?: number
}

/** Calls of one item summed over the requested days. */
export interface CapabilityCallCount extends CapabilityRef {
  readonly calls: number
}

/**
 * The capability set one Session uses. It is fixed when the Session first asks and changes only through a write that
 * requests `applyNow`.
 */
export interface EffectiveCapabilities {
  /** The Workspace whose overrides apply; absent when the Session's directory is in no Workspace. */
  readonly workspaceId?: WorkspaceId
  /**
   * Whether the Session includes one item. An item no layer names is included.
   * @param ref - the Skill or MCP server.
   * @returns `true` when included.
   */
  enabled(ref: CapabilityRef): boolean
}

/**
 * One kind's list in a Session layer. `add` includes every listed item over the result of the lower layers. `only`
 * includes every listed item, keeps the lower layers' result for `keep` items and for items the project's own files
 * provide, and excludes every other item.
 */
export interface CapabilitySessionList {
  readonly mode: 'only' | 'add'
  /** Skill names or MCP `serverName`s. */
  readonly items: readonly string[]
  /** Items `only` does not exclude although unlisted. */
  readonly keep?: readonly string[]
}

/** A per-Session layer above the project overrides, such as a scenario kit's Skill and MCP server lists. */
export interface CapabilitySessionLayer {
  readonly skills?: CapabilitySessionList
  readonly mcp?: CapabilitySessionList
}

/**
 * One server a project's `.dsh/mcp.json` defines. A stdio `cwd` is relative to the project root, which is also the
 * default; values may use `${credential:REF}` templates.
 */
export type ProjectMcpServerDefinition =
  | {
    readonly transport: 'stdio'
    readonly command: string
    readonly args: readonly string[]
    readonly env: Readonly<Record<string, string>>
    readonly cwd?: string
  }
  | {
    readonly transport: 'streamable-http'
    readonly url: string
    readonly headers: Readonly<Record<string, string>>
  }

/** SHA-256 digest of one canonical server definition, in `sha256:<hex>` form; trust is granted to one digest. */
export type ProjectMcpDefinitionHash = Branded<'ProjectMcpDefinitionHash'>

/**
 * Trust state of one project server definition. `trusted` matches a granted digest; `untrusted` has no grant;
 * `changed` has a grant for an earlier definition. Only a `trusted` server starts.
 */
export type ProjectMcpTrust = 'trusted' | 'untrusted' | 'changed'

/** Why a trusted project server does not start: a global server or another project's running server holds its name. */
export type ProjectMcpConflict = 'global' | 'project'

/** One server of a project's `.dsh/mcp.json` with its trust and runtime state. */
export interface ProjectMcpServerView {
  /** The `serverName`, which is also its tool namespace `mcp__<name>__`. */
  readonly name: string
  /** The definition as the file states it, with templates unexpanded. */
  readonly definition: ProjectMcpServerDefinition
  /** Digest a trust grant must name. */
  readonly hash: ProjectMcpDefinitionHash
  readonly trust: ProjectMcpTrust
  /** Whether the MCP manager currently runs the server for this project. */
  readonly mounted: boolean
  /** 仅在当前定义已挂载且管理器提供了状态时可用。 */
  readonly mcpStatus?: McpManagedServerStatus['state']
  /** Present when the name is held elsewhere, so the server cannot start. */
  readonly conflict?: ProjectMcpConflict
}

/** One project's servers, and the servers of its `.mcp.json` that an import can add. */
export interface ProjectMcpListValue {
  readonly workspaceId: WorkspaceId
  readonly projectRoot: string
  /** Absolute path of the project's `.dsh/mcp.json`, present or not. */
  readonly path: string
  readonly servers: readonly ProjectMcpServerView[]
  /** Absolute path of the project's `.mcp.json`, present or not. */
  readonly importPath: string
  /** Names in `.mcp.json` that `.dsh/mcp.json` does not define, sorted. */
  readonly importable: readonly string[]
  /** Why `.mcp.json` cannot be read, when it exists and cannot. */
  readonly importError?: string
}

/** Request naming one project. */
export interface ProjectMcpRequest {
  readonly workspaceId: WorkspaceId
}

/** Request that trusts the listed definitions of one project's servers. */
export interface ProjectMcpTrustRequest {
  readonly workspaceId: WorkspaceId
  /** Each server with the digest the user reviewed; a digest that no longer matches the file rejects the request. */
  readonly servers: readonly { readonly name: string; readonly hash: ProjectMcpDefinitionHash }[]
}

/** Request that withdraws trust from servers of one project. */
export interface ProjectMcpRevokeRequest {
  readonly workspaceId: WorkspaceId
  readonly names: readonly string[]
}

/** Request that copies servers from a project's `.mcp.json` into its `.dsh/mcp.json`. */
export interface ProjectMcpImportRequest {
  readonly workspaceId: WorkspaceId
  /** Servers to import; omitted imports every importable server. */
  readonly names?: readonly string[]
}

/** Outcome of an import; imported servers start untrusted. */
export interface ProjectMcpImportValue {
  readonly imported: readonly string[]
  readonly skipped: readonly { readonly name: string; readonly reason: string }[]
}

/** One server of the MCP manager's `servers` dictionary, as the library's server form edits it. */
export interface ConfiguredMcpServerView {
  /** The `serverName`, which is the entry's key. */
  readonly name: string
  /** The resolved entry with `${credential:REF}` templates unexpanded; Settings secrets are redacted. */
  readonly entry: Readonly<Record<string, JsonValue>>
  /** The entry's `enabled`, which is the server's library-wide switch. */
  readonly enabled: boolean
  /** Whether a layer below the user's Settings defines the entry; removing such a server restores that definition. */
  readonly inherited: boolean
  /** Whether `removeMcpServer` deletes the entry: only entries the user's Settings add. */
  readonly removable: boolean
}

/** The configured MCP servers, or that this Host has no settings service or manager entry to edit them through. */
export type ConfiguredMcpList =
  | { readonly available: false }
  | {
    readonly available: true
    /** The Settings revision a save or removal must name. */
    readonly revision: number
    readonly servers: readonly ConfiguredMcpServerView[]
  }

/** Request that adds or replaces one configured MCP server from the server form. */
export interface ConfiguredMcpSaveRequest {
  /** The form's values, including newly entered secret values, which are stored in the credentials service. */
  readonly draft: ServerDraft
  /** The revision of the list the form was filled in on. */
  readonly revision: number
  /** `edit` replaces the server the draft names; `add` refuses a name any server holds. */
  readonly mode: 'add' | 'edit'
}

/** Request that deletes one configured MCP server the user's Settings add. */
export interface ConfiguredMcpRemoveRequest {
  readonly name: string
  readonly revision: number
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** 项目层开关缺少工作区。 */
    'capability-library/project-required': Record<string, never>
    /** A request names an item whose name its kind does not accept. */
    'capability-library/invalid-name': { readonly kind: CapabilityKind; readonly name: string }
    /** A request names a Workspace that no registration carries. */
    'capability-library/unknown-workspace': { readonly workspaceId: WorkspaceId }
    /** A `days` value is outside 1 to the configured retention. */
    'capability-library/invalid-days': { readonly days: number; readonly max: number }
    /** The project's shared layer file cannot be read or fails validation. */
    'capability-library/invalid-shared-layer': { readonly path: string; readonly reason: string }
    /** A project's `.dsh/mcp.json` cannot be read or fails validation. */
    'capability-library/invalid-project-mcp': { readonly path: string; readonly reason: string }
    /** A request names a server that the project's `.dsh/mcp.json` does not define. */
    'capability-library/unknown-project-mcp': { readonly workspaceId: WorkspaceId; readonly name: string }
    /** A request switches configured MCP servers on a Host without a settings service or MCP manager entry id. */
    'capability-library/mcp-settings-unavailable': { readonly names: readonly string[] }
    /** The configured MCP servers changed after the revision a save or removal names; read them again. */
    'capability-library/mcp-conflict': { readonly name: string }
    /** The server form's draft cannot be saved; each problem names one field rule. */
    'capability-library/invalid-mcp-server': { readonly name: string; readonly problems: readonly DraftProblem[] }
    /** A save or removal of a configured MCP server was refused; the message names the refused step. */
    'capability-library/mcp-refused': { readonly name: string }
    /** A trust grant names a digest other than the definition the file now holds. */
    'capability-library/stale-project-mcp': { readonly workspaceId: WorkspaceId; readonly name: string; readonly hash: ProjectMcpDefinitionHash }
  }
}
