/**
 * Public type vocabulary of the capability library: item references, project override layers, item origins,
 * management views, and Remote request and error records. Types only — this file carries no runtime code.
 * @module @deepseek-ai/dsh-capability-library/types
 */

import type { Branded } from '@deepseek-ai/dsh-brand'
import type { DraftProblem, ServerDraft } from '@deepseek-ai/dsh-mcp-manager/server-form'
import type { McpManagedServerStatus } from '@deepseek-ai/dsh-mcp-manager/types'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { WorkspaceGroupId, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'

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
 * Where one item comes from, for grouping items by origin. `git` names the repository a Skill came from: the checkout
 * that holds its directory with the checkout's `origin` remote URL when one is configured, or, with `installedBy`, the
 * repository the library or the `skills` command line tool copied it from. `npm` names a package that holds a Skill or
 * that an MCP launcher such as `npx` runs; `url` is the origin of a streamable-http MCP endpoint or a website that
 * serves a kit of Skills; `command` is the basename of any other stdio MCP executable; `directory` is a Skill
 * directory outside a repository or package; `provider` names the Skill provider when no local directory is known;
 * `unknown` marks an item only stored settings still name.
 */
export type CapabilitySource =
  | {
    readonly kind: 'git'
    /** The checkout's top level, or the copied Skill's own directory. */
    readonly root: string
    readonly url?: string
    /** `<host>/<path>` of the remote, equal for every address of one repository. */
    readonly repository?: string
    readonly installedBy?: 'library' | 'skills-cli'
  }
  | { readonly kind: 'npm'; readonly package: string }
  | { readonly kind: 'url'; readonly url: string }
  | { readonly kind: 'command'; readonly command: string }
  | { readonly kind: 'directory'; readonly path: string }
  | { readonly kind: 'provider'; readonly provider: string }
  | { readonly kind: 'unknown' }

/** 一层保存的开关，按名称排列；没有列出的项沿用更低的层。 */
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
    /** Unix milliseconds at which the Skill was installed or its directory was created. */
    readonly installedAt?: number
  }
  /** What a manager server starts or reaches, without its secrets; absent for a Skill. */
  readonly endpoint?: string
  /** Image the user chose for the item, as a `data:` URL. */
  readonly icon?: string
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
  /** Overrides of the requested project by layer, and of its workspace group; empty without a project. */
  readonly overrides: { readonly private?: CapabilityOverride; readonly shared?: CapabilityOverride; readonly group?: CapabilityOverride }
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
  /** 该项目所在的分组；不属于任何分组时缺省。`aboveProject` 表示分组的开关高于项目自己的两层。 */
  readonly group?: { readonly id: WorkspaceGroupId; readonly title: string; readonly aboveProject: boolean }
  readonly items: readonly CapabilityItemView[]
  /** Folders an installation can write to, the default one first. */
  readonly installTargets: readonly SkillInstallFolder[]
  /** Whether views may load repository avatars and catalog icons from their public hosts. */
  readonly remoteIcons: boolean
  /** Whether the library updates installed Skills by itself. */
  readonly autoUpdate: boolean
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

/** 分组层的位置：低于项目自己的两层（本机和共享文件），或者高于它们。 */
export type CapabilityLayerOrder = 'project-first' | 'group-first'

/** 全部已保存的分组层和本机项目层的内容摘要；内容相同时相同，重启后不变。 */
export type CapabilityLayersRevision = Branded<'CapabilityLayersRevision'>

/** 各分组和各工作区的开关，键为分组或工作区的 id。没有列出的项沿用更低的层。 */
export interface CapabilityLayerMaps {
  readonly groups: Readonly<Record<string, CapabilityOverrides>>
  /** 各工作区保存在 DSH home 的开关，不含共享文件。 */
  readonly workspaces: Readonly<Record<string, CapabilityOverrides>>
}

/** 仍然存在的分组和工作区中不为空的层。 */
export interface CapabilityLayersValue extends CapabilityLayerMaps {
  /** 保存时作为 `expectedRevision`。 */
  readonly revision: CapabilityLayersRevision
}

/** 一批改动：每个列出的层整层替换，空的层删除；没有列出的层不变。 */
export type CapabilityLayerChanges = Partial<CapabilityLayerMaps>

/** 一次保存多个分组和工作区的改动。 */
export interface CapabilityLayersSaveRequest extends CapabilityLayerChanges {
  /** 编辑所依据的版本。 */
  readonly expectedRevision: CapabilityLayersRevision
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

/** Folder a Skill is installed into, by the origin its discovery reports. */
export type SkillInstallTarget = 'user-agents' | 'user-dsh' | 'project-dsh' | 'project-agents'

/** One install folder of the current scope. */
export interface SkillInstallFolder {
  readonly target: SkillInstallTarget
  readonly directory: string
}

/**
 * What a check finds in a Skill's files. Warnings: `download` fetches and runs code, `credentials` reads stored
 * credentials, `hidden` is text a rendered page does not show, `override` tells the agent to ignore its instructions
 * or keep something from the user, `telemetry` sends the user's data away, `promotion` advertises to the user, and
 * `program` is a compiled executable. Notes: `network` reaches the network and `secret` reads a key from the
 * environment, both ordinary in a script that calls an API.
 */
export type SkillFindingKind =
  | 'download' | 'credentials' | 'hidden' | 'override' | 'telemetry' | 'promotion' | 'program' | 'network' | 'secret'

/** One line, or one file without a line, that a user may want to read before using the Skill. */
export interface SkillFinding {
  readonly kind: SkillFindingKind
  readonly level: 'warning' | 'note'
  readonly file: string
  readonly line?: number
  readonly text: string
}

/** Handle of one source the library read for an installation; it expires after `skillInstall.probeTtlMs`. */
export type SkillProbeId = Branded<'SkillProbeId'>

/** Request that reads the Skills of a repository or folder. */
export interface SkillProbeRequest {
  /**
   * `owner/repo`, a GitHub, GitLab, Gitea, or skills.sh page, any git URL, an absolute folder on the Host, or a pasted
   * `npx skills add` command.
   */
  readonly address: string
  readonly workspaceId?: WorkspaceId
}

/** One Skill of a source. */
export interface SkillProbeItem {
  /** Folder in the source, which names the Skill in an installation request. */
  readonly path: string
  readonly name: string
  readonly description: string
  /** Why the Skill cannot be installed: its front matter lacks a usable name or a description. */
  readonly problem?: 'invalid-name' | 'no-description'
  /** The discovered Skill of the same name, and whether it came from this source. */
  readonly existing?: { readonly directory?: string; readonly sameSource: boolean }
  /** The agent whose folder holds the Skill, for a source {@link SkillAgentFoldersValue} reports. */
  readonly agent?: string
}

/** A source the library read. */
export interface SkillProbeValue {
  readonly id: SkillProbeId
  readonly source:
    | { readonly kind: 'git'; readonly url: string; readonly repository?: string; readonly ref?: string; readonly path?: string; readonly commit: string }
    | { readonly kind: 'directory'; readonly path: string }
  readonly skills: readonly SkillProbeItem[]
  /** Paths the address itself selects, such as the Skill of a skills.sh page. */
  readonly picked: readonly string[]
}

/** Request that checks the files of Skills of a source before an installation. */
export interface SkillProbeCheckRequest {
  readonly id: SkillProbeId
  readonly paths: readonly string[]
}

/** The findings of each checked Skill, by path; a Skill without findings has an empty list. */
export interface SkillProbeCheckValue {
  readonly findings: Readonly<Record<string, readonly SkillFinding[]>>
}

/** Request that copies Skills of a source into an install folder. */
export interface SkillInstallRequest {
  readonly id: SkillProbeId
  readonly paths: readonly string[]
  readonly target: SkillInstallTarget
  /** The project of a `project-dsh` or `project-agents` target. */
  readonly workspaceId?: WorkspaceId
  /** Move a Skill directory that already holds the name into the recycle folder and install in its place. */
  readonly replace?: boolean
}

/**
 * Why a Skill was not installed: `missing` when the source does not list it, `exists` when the folder already holds the
 * name, `occupied` when that folder cannot be moved aside, `invalid` when its front matter has a problem, `too-large`
 * when it exceeds the configured limits, and `failed` for a git or file system error.
 */
export type SkillInstallFailureReason = 'missing' | 'exists' | 'occupied' | 'invalid' | 'too-large' | 'failed'

/** Outcome of an installation. */
export interface SkillInstallValue {
  readonly installed: readonly string[]
  readonly failures: readonly { readonly name: string; readonly reason: SkillInstallFailureReason; readonly message?: string }[]
}

/** Request that writes a new Skill folder. */
export interface SkillCreateRequest {
  readonly name: string
  readonly description: string
  /** Markdown after the front matter. */
  readonly instructions: string
  readonly target: SkillInstallTarget
  readonly workspaceId?: WorkspaceId
}

/** Request that reads one listed Skill for a detail view. */
export interface SkillDetailRequest extends CapabilitySkillSelection {
  readonly name: string
}

/** One Skill's text, files, and check. */
export interface SkillDetailValue {
  readonly name: string
  readonly directory?: string
  /** The Markdown after the front matter. */
  readonly body: string
  readonly files: readonly { readonly path: string; readonly size: number }[]
  readonly findings: readonly SkillFinding[]
  /** Set when the folder is too large to list and check. */
  readonly partial?: true
}

/** Skills that other agents on this computer keep in their own folders and the library does not list. */
export interface SkillAgentFoldersValue {
  readonly probe: SkillProbeValue
}

/** One MCP server another agent on this computer has configured. */
export interface AgentMcpServer {
  readonly agent: string
  readonly name: string
  readonly transport: 'stdio' | 'streamable-http'
  /** Command line or URL with secret-looking values masked. */
  readonly endpoint: string
  /** Set for a server-sent events server, a transport the MCP manager does not speak. */
  readonly unsupported?: true
  /** The configured server that already reaches the same endpoint, or that holds the name. */
  readonly existing?: { readonly name: string; readonly same: boolean }
}

/** MCP servers of other agents on this computer, and the files that could not be read. */
export interface AgentMcpValue {
  readonly servers: readonly AgentMcpServer[]
  readonly unreadable: readonly { readonly agent: string; readonly path: string }[]
}

/** Request that copies other agents' MCP servers into the configured ones. */
export interface AgentMcpImportRequest {
  readonly servers: readonly { readonly agent: string; readonly name: string }[]
  /** The revision of the configured list the request was made on. */
  readonly revision: number
}

/** Request that reads the MCP servers a pasted text defines. */
export interface McpConfigReadRequest {
  readonly text: string
}

/** One MCP server of a pasted text, with the server form's draft of it. */
export interface McpConfigServer extends Omit<AgentMcpServer, 'agent'> {
  /** Values that name a variable or stand for the user's own are empty secret rows. */
  readonly draft: ServerDraft
  /** Variables and headers whose value the user must enter: a stand-in, or a variable that is not set. */
  readonly needs: readonly string[]
}

/** The MCP servers a pasted text defines. */
export interface McpConfigValue {
  readonly servers: readonly McpConfigServer[]
}

/** Request that configures MCP servers of a pasted text. */
export interface McpConfigImportRequest extends McpConfigReadRequest {
  /** Names the text gives them. */
  readonly names: readonly string[]
  /** The revision of the configured list the request was made on. */
  readonly revision: number
}

/** Outcome of a batch of configured MCP server writes. */
export interface McpBatchValue {
  readonly changed: readonly string[]
  readonly failures: readonly { readonly name: string; readonly message: string }[]
}

/** Request that deletes several configured MCP servers. */
export interface McpBatchRemoveRequest {
  readonly names: readonly string[]
  readonly revision: number
}

/** The page on which the user signs in to an MCP server. */
export interface McpSignInValue {
  readonly url: string
}

/** One tool of a connected MCP server. */
export interface McpToolView {
  /** The tool's name on the server. */
  readonly name: string
  readonly description: string
  /** Whether Sessions may see the tool. */
  readonly enabled: boolean
}

/** Request that switches tools of one MCP server. */
export interface McpToolSwitchRequest {
  readonly server: string
  readonly tools: readonly string[]
  readonly enabled: boolean
}

/** Request that searches the Skill catalog; an empty query lists the most installed Skills. */
export interface SkillCatalogRequest {
  readonly query: string
}

/** One Skill the catalog lists. */
export interface SkillCatalogEntry {
  /** `<source>/<skill>`. */
  readonly id: string
  /** `owner/repo` on GitHub. */
  readonly source: string
  readonly skill: string
  readonly name: string
  /** Installations the catalog counted; absent when it reports a recent count instead of a total. */
  readonly installs?: number
  /** Whether the catalog marks the publisher as official. */
  readonly official: boolean
}

/** Catalog Skills, and the message of a refused search when cached or partial results are listed. */
export interface SkillCatalogValue {
  readonly skills: readonly SkillCatalogEntry[]
  readonly failure?: string
}

/** Descriptions of catalog Skills by id; a Skill without one is absent. */
export interface SkillCatalogSummaries {
  readonly summaries: Readonly<Record<string, string>>
}

/** A value a catalog MCP server needs before it starts. */
export interface McpCatalogInput {
  readonly key: string
  /** Where the value goes: an environment variable, a request header, or the end of the argument list. */
  readonly where: 'env' | 'header' | 'arg'
  readonly label: string
  readonly description?: string
  readonly placeholder?: string
  readonly secret: boolean
  readonly required: boolean
  /** The stored value around the input, with `{}` in its place, such as `Bearer {}`. */
  readonly format?: string
}

/** One MCP server the catalog offers. */
export interface McpCatalogEntry {
  readonly id: string
  /** Suggested `serverName`. */
  readonly name: string
  readonly title: string
  readonly description: string
  /** Descriptions in other languages by language code, for featured servers. */
  readonly translations?: Readonly<Record<string, string>>
  readonly publisher?: string
  readonly icon?: string
  readonly homepage?: string
  /** GitHub stars of the server's repository when the catalog was built. */
  readonly stars?: number
  /** Whether the entry is one of the servers checked by hand. */
  readonly featured: boolean
  /** Whether the server asks the user to sign in through the browser. */
  readonly signIn: boolean
  readonly launch:
    | { readonly transport: 'stdio'; readonly command: string; readonly args: readonly string[]; readonly env: Readonly<Record<string, string>> }
    | { readonly transport: 'streamable-http'; readonly url: string; readonly headers: Readonly<Record<string, string>> }
  readonly inputs: readonly McpCatalogInput[]
  /** The configured server that already runs this package or reaches this endpoint. */
  readonly existing?: string
}

/** Request that searches the MCP server catalog; an empty query lists featured and popular servers. */
export interface McpCatalogRequest {
  readonly query: string
}

/** Catalog servers, and the message of a refused registry search when only shipped servers are listed. */
export interface McpCatalogValue {
  readonly servers: readonly McpCatalogEntry[]
  readonly failure?: string
}

/** Request that sets or clears the image of one item. */
export interface CapabilityIconRequest extends CapabilityRef {
  /** A `data:image/…;base64,` URL, or `null` to show the default again. */
  readonly image: string | null
}

/** Request that switches unattended updates of installed Skills. */
export interface SkillAutoUpdateRequest {
  readonly enabled: boolean
}

/** Request that checks user-installed Skills cloned from git for updates; without names, every user Skill is checked. */
export interface CapabilitySkillUpdatesRequest extends CapabilitySkillSelection {
  readonly names?: readonly string[]
}

/**
 * Why a Skill cannot be updated from git: `not-user-installed` when it is not a removable Skill in `~/.dsh/skills` or
 * `~/.agents/skills`, `not-checkout` when its directory is not the top level of a git working tree, `detached` when
 * the checkout has no current branch, and `no-upstream` when that branch tracks no remote branch. A Skill the library
 * or the `skills` tool copied from a repository needs no checkout.
 */
export type CapabilitySkillNotUpdatableReason = 'not-user-installed' | 'not-checkout' | 'detached' | 'no-upstream'

/**
 * The update state of one Skill's git checkout. `update-available` means the upstream branch names a commit that the
 * checkout's `HEAD` does not contain; `local-changes` means the working tree has uncommitted or untracked changes, so
 * the library does not contact the remote or update it; `failed` carries git's message with URL credentials removed.
 * For a copied Skill, `update-available` means the repository holds different files than the copy, `edited` that the
 * copy no longer has the files as installed, and `removed` that the repository no longer has the Skill.
 */
export type CapabilitySkillUpdateState =
  | { readonly state: 'up-to-date'; readonly edited?: true }
  | { readonly state: 'update-available'; readonly edited?: true }
  | { readonly state: 'removed' }
  | { readonly state: 'local-changes' }
  | { readonly state: 'not-updatable'; readonly reason: CapabilitySkillNotUpdatableReason }
  | { readonly state: 'failed'; readonly message: string }

/** One Skill's update state. */
export type CapabilitySkillUpdate = { readonly name: string } & CapabilitySkillUpdateState

/** Result of an update check, one entry per checked Skill in request or listing order. */
export interface CapabilitySkillUpdatesValue {
  readonly skills: readonly CapabilitySkillUpdate[]
  /** Skills that repositories of installed Skills added since the library last read them. */
  readonly added: readonly SkillRepositoryAdditions[]
}

/** New Skills of one repository. */
export interface SkillRepositoryAdditions {
  readonly url: string
  readonly repository?: string
  /** Address that probes the repository again. */
  readonly address: string
  readonly names: readonly string[]
}

/** Request that fast-forwards user-installed Skills to their upstream branch. */
export interface CapabilityUpdateSkillsRequest extends CapabilitySkillSelection {
  readonly names: readonly string[]
  /** Also replace copies whose files changed since they were installed; the replaced folder goes to the recycle folder. */
  readonly replaceEdited?: boolean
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

/** Call counts of one item as bucket series, oldest bucket first. */
export interface CapabilityUsage extends CapabilityRef {
  /** Calls in each of the last 24 UTC hours, the current one last. */
  readonly hours: readonly number[]
  /** Calls on each of the last retained UTC days, today last. */
  readonly days: readonly number[]
  /** Start of the latest hour or day with a call, in Unix milliseconds. */
  readonly lastUsedAt: number
}

/** Call series of every item with a recorded call. */
export interface CapabilityUsageValue {
  /** Length of each `days` series: at most 30, fewer when the configured retention is shorter. */
  readonly days: number
  readonly items: readonly CapabilityUsage[]
  /** Enabled configured MCP servers the library has known for at least 30 days without a recorded call. */
  readonly unusedServers: readonly string[]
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

/** {@link CapabilityPreviewItem} 的请求。 */
export interface CapabilityPreviewRequest {
  /** 会话所在的工作区；省略时会话不属于任何工作区。 */
  readonly workspaceId?: WorkspaceId
  /** 会话层，从低到高。 */
  readonly layers: readonly CapabilitySessionLayer[]
  /** 尚未保存的改动，视为已经保存，并按保存时的规则校验。 */
  readonly changes?: CapabilityLayerChanges
  /** 代替正在使用的分组层位置。 */
  readonly order?: CapabilityLayerOrder
}

/**
 * 决定一项能否使用的一层：`default` 表示没有任何设置，因此可用；`project-file` 表示项目自己的文件提供了它，也没有其他设置；
 * `library` 是全局开关，包括 MCP 管理器里该服务器的 `enabled`；`private` 和 `shared` 是工作区的覆盖；`group` 是工作区所在分组的开关；
 * `session-layer` 是请求中的第 `index` 个会话层。
 */
export type CapabilityDecision =
  | { readonly by: 'default' | 'project-file' | 'library' | CapabilityLayer }
  | { readonly by: 'group'; readonly groupId: WorkspaceGroupId }
  | { readonly by: 'session-layer'; readonly index: number }

/** 一项在假设的新会话里的结果。继承的字段不计会话层，但已计入请求中的改动。 */
export interface CapabilityPreviewItem extends CapabilityItemView {
  readonly enabled: boolean
  /** 给出这个结果的最高的一层。 */
  readonly decidedBy: CapabilityDecision
  /** 给出了相反的结果、因此没有生效的层，从低到高。不含 `default` 和 `project-file`。 */
  readonly overridden: readonly CapabilityDecision[]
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

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * 全局开关（含单个 MCP 工具的开关）、本机的项目层、分组层、分组或它的成员、层的次序变了，或者通过本服务写入了共享文件；使用者重新读取。
     * 直接编辑共享文件、技能和 MCP 服务器本身的增减都不发出此事件。
     * @mode emit
     */
    'capability-library/changed'(): void
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** 读取之后，分组层或项目层又被修改过；重新读取后再保存。 */
    'capability-library/layers-conflict': { readonly revision: CapabilityLayersRevision }
    /** 没有这个 id 的分组，或者当前没有组合提供分组的插件。 */
    'capability-library/unknown-group': { readonly groupId: WorkspaceGroupId }
    /** A pasted text defines no MCP server. */
    'capability-library/invalid-mcp-config': Record<string, never>
    /** An address names neither a repository nor a folder, or carries a password. */
    'capability-library/invalid-address': { readonly problem: 'empty' | 'unsupported' | 'credentials' }
    /** A repository or folder could not be read; `reason` is git's or the file system's message. */
    'capability-library/source-unreadable': { readonly reason: string }
    /** A probe expired or was never made; read the source again. */
    'capability-library/probe-expired': { readonly id: SkillProbeId }
    /** A new Skill's name is taken in its folder, or the folder cannot be written. */
    'capability-library/skill-not-created': { readonly name: string; readonly reason: 'exists' | 'failed' }
    /** A detail view names a Skill discovery does not report. */
    'capability-library/unknown-skill': { readonly name: string }
    /** An icon is not a supported image or exceeds the size limit. */
    'capability-library/invalid-icon': { readonly maxBytes: number }
    /** `discover.enabled` is off, so the Host contacts no catalog. */
    'capability-library/discover-disabled': Record<string, never>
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
