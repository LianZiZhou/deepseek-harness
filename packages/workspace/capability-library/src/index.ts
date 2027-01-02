/**
 * The capability library (`ctx.capabilityLibrary`): library-wide switches and per-project overrides for Skills and
 * MCP servers, the capability set each Session uses, per-Agent MCP tool visibility, and daily call counts.
 * @see [Understand the implementation](../README.md#understand-the-implementation)
 * @module @deepseek-ai/dsh-capability-library
 */

import { readFile, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { createScope, type Scope } from '@deepseek-ai/dsh-scope'
import { dshCachePath, resolveAgentsHome } from '@deepseek-ai/dsh-home-paths'
import { isSkillName } from '@deepseek-ai/dsh-skill'
import * as skillFilesystem from '@deepseek-ai/dsh-skill-filesystem'
import { SERVER_NAME_PATTERN } from '@deepseek-ai/dsh-mcp-client'
import type { Session } from '@deepseek-ai/dsh-session'
import type { Domain, DomainWrite, KvTable } from '@deepseek-ai/dsh-storage-domain'
import { realpathNormalize, type Workspace, type WorkspaceGroupId, type WorkspaceGroupSummary, type WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import {
  agentMcpDraft, agentMcpView, findAgentMcp, freeServerName, McpConfigTextError, neededMcpValues, pastedMcpDraft, readMcpConfigText,
  type FoundMcpServer,
} from './agent-mcp.ts'
import { findAgentSkills } from './agent-skills.ts'
import type { SkillGitOptions } from './git-command.ts'
import { digestKey, installKey } from './install-key.ts'
import { mapLimited } from './map-limited.ts'
import { catalogServerKey, McpCatalog } from './mcp-catalog.ts'
import { endpointLine, serverKey, type McpEndpoint } from './mcp-endpoint.ts'
import { SkillCatalog } from './skill-catalog.ts'
import { checkSkillFiles } from './skill-check.ts'
import { listSkillFiles, readSkillText, SkillFolderLimitError } from './skill-files.ts'
import { SkillInstaller, type SkillCopy } from './skill-installer.ts'
import { readSkillLock } from './skill-lock.ts'
import { Effective, mapKey, overridesOf, storedEnabled, storedRefs, type Layers, type SessionLayers } from './layers.ts'
import { capabilityLibraryDomainSpec, type StoredGlobalState, type StoredOverrides, type StoredProjectMcpTrust, type StoredUsageDay } from './spec.ts'
import { findProjectRoot, readSharedLayer, sharedLayerPath, writeSharedLayer } from './shared-layer.ts'
import {
  canonicalJson, claudeMcpPath, definitionSummary, managerEntry, projectMcpPath, readClaudeMcp, readProjectMcp, writeProjectMcp,
  type ProjectMcpServer,
} from './project-mcp.ts'
import { trustDisplayReason } from './locales.ts'
import { listConfiguredMcp, removeConfiguredMcp, saveConfiguredMcp } from './configured-mcp.ts'
import { mcpSource, skillDirectorySource, tracedSkillSource, type SkillOrigins } from './sources.ts'
import { managedSkills, matchesSelection, skillRoots, standaloneSkill } from './skill-management.ts'
import { listRecycledSkills, recycleSkill, restoreSkill } from './skill-trash.ts'
import { checkSkillCheckout, updateSkillCheckout } from './skill-updates.ts'
import { DAY_MS, dayKey, HOUR_MS, hourKey, USAGE_HOURS, usageSeries } from './usage.ts'
import type {
  AgentMcpImportRequest,
  AgentMcpValue,
  CapabilityCallCount,
  CapabilityCallCountRequest,
  CapabilityGlobalRequest,
  CapabilityIconRequest,
  CapabilityItemView,
  CapabilityKind,
  CapabilityLayerChanges,
  CapabilityLayerOrder,
  CapabilityLayersRevision,
  CapabilityLayersSaveRequest,
  CapabilityLayersValue,
  CapabilityListRequest,
  CapabilityListValue,
  CapabilityOverrideRequest,
  CapabilityPreviewItem,
  CapabilityPreviewRequest,
  CapabilityRef,
  CapabilityRemoveFailure,
  CapabilityRemoveSkillsRequest,
  CapabilityRemoveSkillsValue,
  CapabilityRestoreSkillsRequest,
  CapabilityRestoreSkillsValue,
  CapabilitySkillSelection,
  CapabilitySkillSwitchRequest,
  CapabilitySkillSwitchValue,
  CapabilitySkillTrashRequest,
  CapabilitySkillTrashValue,
  CapabilitySkillUpdate,
  CapabilitySkillUpdatesRequest,
  CapabilitySkillUpdatesValue,
  CapabilitySessionLayer,
  CapabilityUpdateFailure,
  CapabilityUpdateSkillsRequest,
  CapabilityUpdateSkillsValue,
  CapabilityUsageValue,
  ConfiguredMcpList,
  ConfiguredMcpRemoveRequest,
  ConfiguredMcpSaveRequest,
  EffectiveCapabilities,
  McpBatchRemoveRequest,
  McpBatchValue,
  McpConfigImportRequest,
  McpConfigReadRequest,
  McpConfigServer,
  McpConfigValue,
  McpCatalogRequest,
  McpCatalogValue,
  McpSignInValue,
  McpToolSwitchRequest,
  McpToolView,
  ProjectMcpImportRequest,
  ProjectMcpImportValue,
  ProjectMcpListValue,
  ProjectMcpRequest,
  ProjectMcpRevokeRequest,
  ProjectMcpServerDefinition,
  ProjectMcpServerView,
  ProjectMcpTrustRequest,
  SkillAgentFoldersValue,
  SkillAutoUpdateRequest,
  SkillCatalogRequest,
  SkillCatalogSummaries,
  SkillCatalogValue,
  SkillCreateRequest,
  SkillDetailRequest,
  SkillDetailValue,
  SkillInstallFolder,
  SkillInstallRequest,
  SkillInstallTarget,
  SkillInstallValue,
  SkillProbeCheckRequest,
  SkillProbeCheckValue,
  SkillProbeRequest,
  SkillProbeValue,
} from './types.ts'
// Side-effect type imports: declare the optional services this library reads through `ctx.get`.
import type {} from '@deepseek-ai/dsh-mcp-manager'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-user-approval'
import type {} from '@deepseek-ai/dsh-working-directory'

export type * from './types.ts'
export { capabilityLibraryDomainSpec } from './spec.ts'
export { SHARED_LAYER_PATH, findProjectRoot } from './shared-layer.ts'
export { CLAUDE_MCP_PATH, PROJECT_MCP_PATH } from './project-mcp.ts'

/** Tool name that project MCP trust questions carry on the approval service. */
export const PROJECT_MCP_TRUST_TOOL = 'project-mcp-trust'

/** Days of call counts a listing or count request sums when it names none. */
const DEFAULT_COUNT_DAYS = 7
/** Most day buckets a usage listing reports, which is also how long a server goes without a call to count as unused. */
const USAGE_DAYS = 30
/** How often the service looks whether an unattended update is due. */
const UPKEEP_TICK_MS = 600_000
/** Largest stored icon; views show it at 32 pixels. */
const MAX_ICON_BYTES = 96 * 1024
const ICON_URL = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/
/** Install folders in the order a picker lists them. */
const INSTALL_TARGETS: readonly SkillInstallTarget[] = ['user-agents', 'user-dsh', 'project-dsh', 'project-agents']
/** Skill registry sources of user-installed Skills, the only ones an update may change. */
const USER_SKILL_SOURCES: ReadonlySet<string> = new Set(['user-dsh', 'user-agents'])

/** Provider name of the library's own Skill discovery in the Skill registry. */
export const LIBRARY_SKILL_PROVIDER = 'capability-library'

/**
 * The library's own filesystem Skill discovery, which lists user, custom, and project Skills for management views in
 * profiles whose Host Skill registry discovers none, such as Web profiles where agent presets own discovery.
 */
export interface SkillDiscoveryConfig {
  /** Mount the discovery; disable it where the Host Skill registry already discovers filesystem Skills. */
  enabled: boolean
  /** Skill roots scanned after the project roots and before the user roots, as the presets' discovery scans them. */
  customSkillDirs: string[]
  /** A root of Skills that ship with DSH, listed as bundled. */
  bundledSkillDir?: string
  /** DSH home whose `skills` directory is scanned; defaults to `$DSH_HOME` or `~/.dsh`. */
  dshHome?: string
  /** Shared agent home whose `skills` directory is scanned; defaults to `$DSH_AGENTS_HOME` or `~/.agents`. */
  agentsHome?: string
  /** Watch the roots so a listing reflects added and deleted Skills without a restart. */
  watch: boolean
}

/** Bounds of the git commands that check and update user-installed Skills. */
export interface SkillUpdatesConfig {
  /** Milliseconds each git command may run before it is killed and the Skill reports `failed`. */
  timeoutMs: number
  /** Skills and repositories checked or updated at once. */
  concurrency: number
  /** Hours between unattended updates while the user has them switched on. */
  autoHours: number
}

/** Limits of installing Skills from repositories and folders. */
export interface SkillInstallConfig {
  /** Milliseconds each git command of an installation may run, the download of a repository included. */
  timeoutMs: number
  /** Most bytes one Skill folder may hold. */
  maxBytes: number
  /** Most files one Skill folder may hold. */
  maxFiles: number
  /** Most Skills one source lists. */
  maxSkills: number
  /** Milliseconds a read source and its temporary files are kept after their last use. */
  probeTtlMs: number
  /** Folder an installation writes to unless the user picks another. */
  defaultTarget: 'user-agents' | 'user-dsh'
}

/** The public catalogs of Skills and MCP servers. */
export interface DiscoverConfig {
  /** Ask the catalogs at all; without it, only an installation from an address the user gives contacts a host. */
  enabled: boolean
  /** Origin of the Skill catalog. */
  skillsUrl: string
  /** Origin of the MCP registry. */
  registryUrl: string
  /** Milliseconds one catalog request may take. */
  timeoutMs: number
  /** Milliseconds the list of popular Skills is used before the catalog is asked again. */
  cacheMs: number
  /** Let views load repository avatars and catalog icons from their public hosts. */
  remoteIcons: boolean
}

/** Folders and files of other coding agents on this computer, which the library only reads. */
export interface AgentFoldersConfig {
  /** Look for Skills and MCP servers of other agents. */
  enabled: boolean
  /** Home directory the agents' folders are below; defaults to the user's. */
  home?: string
}

/** Capability library configuration. */
export interface Config {
  /** Days of daily call counts kept in the private layer; older days are deleted. */
  usageRetentionDays: number
  /** Milliseconds a project's MCP servers keep running after the project's last Agent ends; `0` stops them at once. */
  projectMcpIdleMs: number
  /**
   * Ask through the approval service, at the next step of a top-level Session in the project, whether to trust each
   * project MCP server that has no grant for its current definition. Without it, only the Remote grant trusts.
   */
  projectMcpTrustPrompt: boolean
  /** The library's own Skill discovery for listings. */
  skillDiscovery: SkillDiscoveryConfig
  /** Update checks and updates of user-installed Skills. */
  skillUpdates: SkillUpdatesConfig
  /** Installing Skills from repositories and folders. */
  skillInstall: SkillInstallConfig
  /** The public catalogs the discover page lists. */
  discover: DiscoverConfig
  /** Skills and MCP servers of other agents on this computer. */
  agentFolders: AgentFoldersConfig
}

/**
 * Reads the Session layer of one Session when the library computes its set; `undefined` adds no layer. Layers of
 * several providers apply in registration order. It runs synchronously and must not throw.
 */
export type CapabilitySessionLayerProvider = (session: Session) => CapabilitySessionLayer | undefined

/** 解析时代替已保存内容的部分。 */
type LayerDraft = Pick<CapabilityPreviewRequest, 'changes' | 'order'>

/** 一层的一次写入。 */
interface LayerEdit {
  readonly write: DomainWrite<typeof capabilityLibraryDomainSpec>
  /** 这一层的 MCP 服务器有改动时，它影响的项目。 */
  readonly mcpProjects: readonly WorkspaceId[]
}

/** 各层的内容摘要，用于判断是否有变化。 */
interface LayerState {
  readonly placement: string
  readonly stored: string
}

/** 没有任何开关的一层。 */
const NO_OVERRIDES: StoredOverrides = { skills: {}, mcp: {} }

/** 保存各层的表；空字符串是存放全局开关的单例。 */
const LAYER_TABLES: ReadonlySet<string> = new Set(['', 'projects', 'groups', 'mcp_tool_switches'])

/** One project MCP server the library registered with the MCP manager. */
interface ProjectMount {
  readonly workspaceId: WorkspaceId
  readonly hash: string
  dispose?: () => void
}

/** One item's change in a Session that a write applied immediately. */
export interface CapabilityChange extends CapabilityRef {
  readonly enabled: boolean
}

/** Durable source of the notice that tells a model about an immediately applied change. */
export interface CapabilityChangeSource {
  readonly kind: 'capability-change'
  readonly form: 'notice'
  /** Items whose availability changed, in request order. */
  readonly changes: readonly CapabilityChange[]
}

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'capability-change': CapabilityChangeSource
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Skill and MCP server switches, project overrides, and the capability set of each Session. */
    capabilityLibrary: CapabilityLibrary
  }
}

/** A Skill an update may address, or why it follows no repository. */
type FollowedSkill = SkillCopy | { readonly directory: string } | { readonly reason: 'not-checkout' | 'not-user-installed' }

/** One Session's fixed set and any changes its model has not been told about. */
interface Pinned {
  readonly effective: Effective
  pending: CapabilityChange[]
}

/**
 * The capability library service. Every write is serialized; reads see the layers as the last completed write left
 * them. A Session's set is computed on first use and stays fixed until a write requests `applyNow`.
 */
export default class CapabilityLibrary extends TypertRemoteService {
  /** Schema for {@link Config}. */
  static Config: z<Partial<Config>, Config> = z.object({
    usageRetentionDays: z.natural().min(1).default(30),
    projectMcpIdleMs: z.natural().max(2_147_483_647).default(600_000),
    projectMcpTrustPrompt: z.boolean().default(true),
    skillDiscovery: z.object({
      enabled: z.boolean().default(true),
      customSkillDirs: z.array(z.string().min(1)).default([]),
      bundledSkillDir: z.string().min(1),
      dshHome: z.string().min(1),
      agentsHome: z.string().min(1),
      watch: z.boolean().default(true),
    }),
    skillUpdates: z.object({
      timeoutMs: z.natural().min(1_000).max(600_000).default(30_000),
      concurrency: z.natural().min(1).max(16).default(4),
      autoHours: z.natural().min(1).max(720).default(12),
    }),
    skillInstall: z.object({
      timeoutMs: z.natural().min(1_000).max(1_800_000).default(120_000),
      maxBytes: z.natural().min(1).default(64 << 20),
      maxFiles: z.natural().min(1).default(5_000),
      maxSkills: z.natural().min(1).default(1_000),
      probeTtlMs: z.natural().min(10_000).max(86_400_000).default(1_800_000),
      defaultTarget: z.union(['user-agents', 'user-dsh'] as const).default('user-agents'),
    }),
    discover: z.object({
      enabled: z.boolean().default(true),
      skillsUrl: z.string().pattern(/^https?:\/\//).default('https://www.skills.sh'),
      registryUrl: z.string().pattern(/^https?:\/\//).default('https://registry.modelcontextprotocol.io'),
      timeoutMs: z.natural().min(1_000).max(300_000).default(60_000),
      cacheMs: z.natural().default(21_600_000),
      remoteIcons: z.boolean().default(true),
    }),
    agentFolders: z.object({
      enabled: z.boolean().default(true),
      home: z.string().min(1),
    }),
  })

  static inject = ['storageDomain']

  private domain?: Domain<typeof capabilityLibraryDomainSpec>
  private readonly pinned = new Map<Session, Promise<Pinned>>()
  /** Each Agent's MCP visibility mask, owned by this service's context. */
  private readonly masks = new Map<Agent, Scope>()
  /** Settled tail serializing layer writes. */
  private writes: Promise<unknown> = Promise.resolve()
  /** Settled tail serializing call-count writes. */
  private counts: Promise<unknown> = Promise.resolve()
  /** The Workspace of each live Agent whose Session is in one. */
  private readonly agentWorkspaces = new Map<Agent, WorkspaceId>()
  /** Pending stops of projects whose last Agent ended. */
  private readonly idleTimers = new Map<WorkspaceId, ReturnType<typeof setTimeout>>()
  /** Running project MCP servers by server name. */
  private readonly mounts = new Map<string, ProjectMount>()
  /** Settled tail serializing project MCP reconciliation. */
  private projectTail: Promise<unknown> = Promise.resolve()
  /** Trust questions already put in this process, by Workspace, server, and digest. */
  private readonly asked = new Set<string>()
  /** Cancels running git commands of Skill update checks and updates when the service stops. */
  private readonly gitAbort = new AbortController()
  /** 直接读取候选项，保留注册器按名称合并前的其他来源。 */
  private discovery: skillFilesystem.FileSystemSkillProvider | undefined
  private installer: SkillInstaller | undefined
  private readonly skillCatalogSite: SkillCatalog
  private readonly mcpCatalog: McpCatalog
  /** The running unattended update, which a second tick joins instead of repeating. */
  private upkeepRun: Promise<void> | undefined
  /** Providers of per-Session layers, in registration order. */
  private readonly sessionLayers = new Set<CapabilitySessionLayerProvider>()
  /** 登记的分组层位置。 */
  private orderSource: (() => CapabilityLayerOrder) | undefined
  /** 上次通知使用者时的内容；启动完成之前和开始停止之后没有值。 */
  private published: LayerState | undefined

  /**
   * @param ctx - the owning plugin context.
   * @param config - resolved configuration.
   */
  constructor(ctx: Context, public config: Config) {
    super(ctx, 'capabilityLibrary')
    const { skillsUrl, registryUrl, timeoutMs, cacheMs } = config.discover
    const { signal } = this.gitAbort
    const { dshHome } = config.skillDiscovery
    const cache = dshCachePath(dshHome === undefined ? {} : { dshHome }, 'capability-library')
    this.skillCatalogSite = new SkillCatalog({ url: skillsUrl, cache, cacheMs, timeoutMs, signal })
    this.mcpCatalog = new McpCatalog({ url: registryUrl, timeoutMs, signal })
  }

  /** Open the private layer, prune expired call counts, and attach Session listeners. */
  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(capabilityLibraryDomainSpec)
    this.domain = domain
    const { skillInstall, skillUpdates } = this.config
    const installer = new SkillInstaller({
      ...skillInstall, concurrency: skillUpdates.concurrency, git: { timeoutMs: skillInstall.timeoutMs, signal: this.gitAbort.signal },
    }, { installs: domain.table('skill_installs'), repositories: domain.table('skill_repositories') }, (error) => { this.ctx.logger.warn(error) })
    this.installer = installer
    this.ctx.effect(() => async () => {
      this.published = undefined
      this.gitAbort.abort()
      await installer.dispose()
      for (const timer of this.idleTimers.values()) clearTimeout(timer)
      this.idleTimers.clear()
      for (const mount of this.mounts.values()) mount.dispose?.()
      this.mounts.clear()
      for (const scope of this.masks.values()) void scope.dispose()
      this.masks.clear()
      await this.upkeepRun
      await domain.close()
    }, 'capabilityLibrary.close')
    await this.pruneUsage()
    this.ctx.effect(() => {
      const timer = setInterval(() => { void this.runUpkeep(false) }, UPKEEP_TICK_MS)
      timer.unref()
      return () => { clearInterval(timer) }
    }, 'capabilityLibrary.upkeep')

    this.ctx.on('agent/created', async ({ agent }) => {
      await this.refreshMask(agent)
      await this.trackAgent(agent)
      return undefined
    }, { global: true })
    this.ctx.on('agent/disposed', ({ agent }) => {
      const mask = this.masks.get(agent)
      this.masks.delete(agent)
      if (mask !== undefined) void mask.dispose()
      if (!this.liveAgents().some(live => live !== agent && live.session === agent.session)) this.pinned.delete(agent.session)
      this.untrackAgent(agent)
    }, { global: true })
    this.ctx.on('agent/pre-step', async ({ agent, signal }, next): Promise<PreStepDecision> => {
      const decision = await next()
      if (decision.kind === 'reject') return decision
      if (this.config.projectMcpTrustPrompt) await this.promptTrust(agent, signal)
      // A Session whose set could not be computed has no notice; the consumer that needs the set reports the failure.
      const pinned = await this.pinned.get(agent.session)?.catch(() => undefined)
      if (pinned === undefined || pinned.pending.length === 0) return decision
      const changes = pinned.pending
      pinned.pending = []
      return { ...decision, messages: [...decision.messages, renderChangeNotice(changes)] }
    })
    this.ctx.on('tools/result', (exec) => { this.countCall(exec) })
    this.watchLayers()
    if (this.config.skillDiscovery.enabled) this.mountSkillDiscovery()
    for (const agent of this.liveAgents()) {
      await this.refreshMask(agent)
      await this.trackAgent(agent)
    }
  }

  /** 各层、分组或它们的次序可能改变时重新读取。 */
  private watchLayers(): void {
    this.published = this.layerState()
    const reread = (): void => { void this.refreshLayers() }
    this.ctx.on('domain/changed', ({ domain, table }) => {
      if (domain === capabilityLibraryDomainSpec.name && LAYER_TABLES.has(table)) reread()
    })
    // 分组和 MCP 服务器的开关是各自插件的配置。
    this.ctx.on('settings/document-updated', reread)
    this.ctx.on('internal/service', (name) => { if (name === 'workspaceGroups' || name === 'mcpManager') reread() })
  }

  /**
   * The capability set one Session uses, computed from the Workspace that contains its working directory on first use
   * and fixed afterwards. Consumers that filter Skills or MCP tools for a Session read it.
   * @param session - the Session.
   * @returns the Session's set.
   * @throws RemoteError `capability-library/invalid-shared-layer` when the project's shared layer is invalid.
   */
  async effective(session: Session): Promise<EffectiveCapabilities> {
    return (await this.pin(session)).effective
  }

  /**
   * List every Skill and MCP server the library knows with its state in one project or without a project. Skills come
   * from the Skill registry as a Session in the project's directory would discover them; MCP servers come from the
   * MCP manager; an item that only stored settings name is listed with `present: false`.
   * @param request - the project, when any, and the call-count window.
   * @returns the project, its root, and the items sorted by kind and name.
   * @throws RemoteError for an unknown Workspace, an invalid day count, or an invalid shared layer.
   */
  @Remote('list')
  list(request: CapabilityListRequest): Promise<CapabilityListValue> {
    return this.listWith(request, {})
  }

  /** 与 {@link list} 相同，但先计入尚未保存的改动。 */
  private async listWith(request: CapabilityListRequest, draft: LayerDraft): Promise<CapabilityListValue> {
    const counts = this.sumCounts(request.days)
    const workspace = request.workspaceId === undefined ? undefined : this.requireWorkspace(request.workspaceId)
    const projectRoot = workspace === undefined ? undefined : await findProjectRoot(this.directoryOf(workspace))
    const layers = await this.layersFor(workspace, projectRoot, draft)
    const items = new Map<string, Omit<CapabilityItemView, 'globalEnabled' | 'overrides' | 'effective' | 'calls'>>()
    const { skills, roots } = await this.skillCatalog(workspace, projectRoot)
    const origins = await this.skillOrigins()
    const icons = this.requireDomain().table('item_icons')
    for (const { summary: skill, identity, writable } of skills.values()) {
      const traced = identity.directory === undefined ? undefined : await tracedSkillSource(identity.directory, origins)
      items.set(itemKey({ kind: 'skill', name: skill.name }), {
        kind: 'skill',
        name: skill.name,
        description: skill.description,
        source: traced?.source ?? { kind: 'provider', provider: skill.provider },
        skill: { ...identity, ...traced?.installedAt === undefined ? {} : { installedAt: traced.installedAt } },
        scope: skill.source.startsWith('project-') ? 'project' : 'global',
        bundled: skill.source === 'bundled' || skill.source === 'runtime',
        removable: writable !== undefined && await standaloneSkill(writable),
        present: true,
      })
    }
    const manager = this.ctx.get('mcpManager')
    const managed = manager?.list() ?? []
    const states = new Map(managed.map(server => [server.name, server.status.state]))
    for (const server of managed) {
      if (this.mounts.has(server.name)) continue
      const entry = manager?.entry(server.name)
      items.set(itemKey({ kind: 'mcp', name: server.name }), {
        kind: 'mcp',
        name: server.name,
        mcpStatus: server.status.state,
        source: entry === undefined ? { kind: 'unknown' } : mcpSource(entry),
        ...entry === undefined ? {} : { endpoint: endpointLine(entry) },
        scope: 'global',
        bundled: !server.configured,
        removable: false,
        present: true,
        ...server.configured ? { globalSwitch: 'mcp-manager' as const } : {},
      })
    }
    if (projectRoot !== undefined) {
      for (const [name, server] of await readProjectMcp(projectMcpPath(projectRoot))) {
        const key = itemKey({ kind: 'mcp', name })
        if (items.has(key)) continue
        const { definition } = server
        const endpoint: McpEndpoint = definition.transport === 'stdio'
          ? { transport: 'stdio', command: definition.command, args: definition.args, url: '' }
          : { transport: 'streamable-http', command: '', args: [], url: definition.url }
        items.set(key, {
          kind: 'mcp', name, source: mcpSource(endpoint), endpoint: endpointLine(endpoint), scope: 'project', bundled: false, removable: false, present: true,
          ...this.mountedStatus(name, server, workspace?.id, states),
        })
      }
    }
    for (const ref of storedRefs(layers)) {
      if (!items.has(itemKey(ref))) items.set(itemKey(ref), { ...ref, source: { kind: 'unknown' }, scope: 'global', bundled: false, removable: false, present: false })
    }
    const views = [...items.values()].map((item): CapabilityItemView => {
      const icon = icons.get(itemKey(item))
      return {
        ...item,
        ...icon === undefined ? {} : { icon: icon.image },
        globalEnabled: layers.global[mapKey(item.kind)][item.name]?.enabled ?? true,
        overrides: overridesOf(layers, item),
        effective: storedEnabled(layers, item),
        calls: counts.get(itemKey(item)) ?? 0,
      }
    }).sort((left, right) => left.kind.localeCompare(right.kind) || left.name.localeCompare(right.name))
    return {
      ...workspace === undefined ? {} : { workspaceId: workspace.id },
      ...projectRoot === undefined ? {} : { projectRoot },
      ...layers.group === undefined ? {} : { group: layers.group },
      items: views,
      installTargets: this.installFolders(roots),
      remoteIcons: this.config.discover.remoteIcons,
      autoUpdate: this.requireDomain().table('upkeep').get('skills')?.autoUpdate === true,
    }
  }

  /**
   * Set the library-wide switch of several items. New Sessions use the result; with `applyNow`, every live Session
   * whose set changes switches now and its model receives one notice before its next request.
   * @param request - items, the switch value, and whether to apply now.
   * @throws RemoteError `capability-library/invalid-name` before any write when an item name is invalid.
   */
  @Remote('setGlobalEnabled')
  async setGlobalEnabled(request: CapabilityGlobalRequest): Promise<void> {
    assertRefs(request.items)
    const configured = new Set(this.configuredServers())
    const managed = [...namesOf(request.items, 'mcp')].filter(name => configured.has(name))
    const target = managed.length === 0 ? undefined : this.requireManagerSettings(managed)
    await this.write(async () => {
      if (target !== undefined) {
        await target.settings.mutate(target.ns, managed.map(name => ({ op: 'set', path: ['servers', name, 'enabled'], value: request.enabled })))
      }
      const global = this.requireDomain().global
      const current = global.get()
      const value = request.enabled ? undefined : { enabled: false }
      const libraryMcp = new Set([...namesOf(request.items, 'mcp')].filter(name => !configured.has(name)))
      await global.set({
        skills: withValue(current.skills, namesOf(request.items, 'skill'), value),
        // A configured server's switch is its MCP manager entry, so a value an earlier version stored here is dropped.
        mcp: withValue(withValue<StoredGlobalState['mcp'][string]>(current.mcp, new Set(managed), undefined), libraryMcp, value),
      })
    })
    if (request.applyNow === true) await this.applyNow(request.items, () => true)
    if (request.items.some(item => item.kind === 'mcp')) {
      for (const id of new Set(this.agentWorkspaces.values())) await this.reconcileProject(id)
    }
  }

  /**
   * Write one override choice for several items of one project in the chosen layer; `inherit` removes the layer's
   * override. The private layer is stored in DSH home; the shared layer is `<projectRoot>/.dsh/capabilities.json`,
   * which an empty layer deletes. New Sessions of the project use the result; with `applyNow`, live Sessions of the
   * project whose set changes switch now and their models receive one notice before their next request.
   * @param request - Workspace, items, choice, layer, and whether to apply now.
   * @throws RemoteError for an unknown Workspace, an invalid item name, or an invalid existing shared layer, before any write.
   */
  @Remote('setProjectOverride')
  async setProjectOverride(request: CapabilityOverrideRequest): Promise<void> {
    assertRefs(request.items)
    const workspace = this.requireWorkspace(request.workspaceId)
    const value = request.value === 'inherit' ? undefined : request.value
    const apply = (current: StoredOverrides): StoredOverrides => ({
      skills: withValue(current.skills, namesOf(request.items, 'skill'), value),
      mcp: withValue(current.mcp, namesOf(request.items, 'mcp'), value),
    })
    await this.write(() => this.writeProjectLayer(workspace, request.layer, apply))
    if (request.applyNow === true) await this.applyNow(request.items, effective => effective.workspaceId === workspace.id)
    if (request.items.some(item => item.kind === 'mcp')) await this.reconcileProject(workspace.id)
  }

  private async writeProjectLayer(
    workspace: Workspace, layer: CapabilityOverrideRequest['layer'],
    apply: (current: StoredOverrides) => StoredOverrides | undefined,
  ): Promise<void> {
    if (layer === 'shared') {
      const path = sharedLayerPath(await findProjectRoot(this.directoryOf(workspace)))
      const next = apply(await readSharedLayer(path, validName))
      if (next === undefined) return
      await writeSharedLayer(path, next)
      this.ctx.emit('capability-library/changed')
      return
    }
    const projects = this.projects()
    const next = apply(projects.get(workspace.id) ?? NO_OVERRIDES)
    if (next === undefined) return
    if (isEmptyLayer(next)) await projects.delete(workspace.id)
    else await projects.put(workspace.id, next)
  }

  /**
   * 读取各分组和各工作区保存在本机的全部开关。已删除的分组和工作区不列出，它们保存的层也不生效。
   * @returns 不为空的层，以及保存时需要的版本。
   */
  @Remote('layers')
  layers(): Promise<CapabilityLayersValue> {
    const groups = new Set<string>(this.workspaceGroups().map(({ id }) => id))
    const registry = this.ctx.get('workspaceRegistry')
    return Promise.resolve({
      revision: this.layersRevision(),
      groups: Object.fromEntries([...this.groups().entries()].filter(([id]) => groups.has(id))),
      workspaces: Object.fromEntries([...this.projects().entries()].filter(([id]) => registry?.get(id) !== undefined)),
    })
  }

  /**
   * 一次保存多个分组和工作区的改动，要么全部写入，要么一项也不写入。新会话使用新的结果，已有的会话不变；
   * 有会话在运行的项目随即启动或停止它自己的 MCP 服务器。
   * @param request - 整层替换的改动，以及编辑所依据的版本。
   * @returns 保存之后的内容。
   * @throws RemoteError `capability-library/layers-conflict`、`capability-library/unknown-group`、
   * `capability-library/unknown-workspace` 或 `capability-library/invalid-name`，均在写入之前。
   */
  @Remote('saveLayers')
  async saveLayers(request: CapabilityLayersSaveRequest): Promise<CapabilityLayersValue> {
    const { expectedRevision, ...changes } = request
    const switched = await this.write(async () => {
      const revision = this.layersRevision()
      if (expectedRevision !== revision) {
        throw new RemoteError('capability-library/layers-conflict', 'capability-library: the layers changed since they were read', { revision })
      }
      const edits = this.layerEdits(changes)
      await this.requireDomain().batch(edits.map(({ write }) => write))
      return new Set(edits.flatMap(({ mcpProjects }) => mcpProjects))
    })
    for (const id of switched) await this.reconcileProject(id)
    return this.layers()
  }

  /**
   * 校验一批改动，并得出需要的写入。
   * @returns 内容有变化的层，以及其中改动了 MCP 服务器的层影响的项目。
   */
  private layerEdits(changes: CapabilityLayerChanges): readonly LayerEdit[] {
    const known = new Map<string, WorkspaceGroupSummary>(this.workspaceGroups().map(group => [group.id, group]))
    const edits = [
      ...Object.entries(changes.groups ?? {}).map(([id, next]) => {
        const group = known.get(id)
        if (group === undefined) {
          const groupId = brandString<WorkspaceGroupId>(id)
          throw new RemoteError('capability-library/unknown-group', `capability-library: no workspace group has id "${id}"`, { groupId })
        }
        return { table: 'groups' as const, key: group.id, next, current: this.groups().get(group.id), projects: group.workspaceIds }
      }),
      ...Object.entries(changes.workspaces ?? {}).map(([id, next]) => {
        const workspace = this.requireWorkspace(brandString<WorkspaceId>(id))
        return { table: 'projects' as const, key: workspace.id, next, current: this.projects().get(workspace.id), projects: [workspace.id] }
      }),
    ]
    return edits.flatMap(({ next, current = NO_OVERRIDES, projects, ...record }) => {
      assertRefs([...Object.keys(next.skills).map(skillRef), ...Object.keys(next.mcp).map(mcpRef)])
      if (canonicalJson(next) === canonicalJson(current)) return []
      return [{
        write: isEmptyLayer(next) ? { operation: 'delete' as const, ...record } : { operation: 'put' as const, ...record, value: next },
        mcpProjects: canonicalJson(next.mcp) === canonicalJson(current.mcp) ? [] : projects,
      }]
    })
  }

  /**
   * 按本次发现结果修改一个技能开关层，过滤已消失、同名、来源变化及无需写入的项。
   * @param request - 已预览的技能和目标层。
   * @returns 该层实际改动的名称和逐项跳过原因。
   */
  @Remote('setSkillSwitch')
  async setSkillSwitch(request: CapabilitySkillSwitchRequest): Promise<CapabilitySkillSwitchValue> {
    const names = [...new Set(request.names)]
    assertRefs(names.map(name => ({ kind: 'skill', name })))
    const { workspaceId, change } = request
    if (change.layer !== 'global' && workspaceId === undefined) {
      throw new RemoteError('capability-library/project-required', 'Choose a project to change Skill overrides', {})
    }
    const result = await this.write(async () => {
      const { skills, complete } = await this.selectedSkills(request)
      const changed: string[] = []
      const skipped: CapabilitySkillSwitchValue['skipped'][number][] = []
      const selected = new Set<string>()
      for (const name of names) {
        const skill = skills.get(name)
        if (!skill) skipped.push({ name, reason: 'missing' })
        else if (!complete || !matchesSelection(skill, request)) skipped.push({ name, reason: 'conflict' })
        else selected.add(name)
      }
      if (change.layer === 'global') {
        const global = this.requireDomain().global
        const current: StoredGlobalState = global.get()
        for (const name of selected) {
          if ((current.skills[name]?.enabled ?? true) === change.enabled) skipped.push({ name, reason: 'unchanged' })
          else changed.push(name)
        }
        if (changed.length > 0) {
          const value = change.enabled ? undefined : { enabled: false }
          await global.set({ ...current, skills: withValue(current.skills, new Set(changed), value) })
        }
      } else if (workspaceId !== undefined) {
        const value = change.value === 'inherit' ? undefined : change.value
        await this.writeProjectLayer(this.requireWorkspace(workspaceId), change.layer, (current) => {
          for (const name of selected) {
            if (current.skills[name] === value) skipped.push({ name, reason: 'unchanged' })
            else changed.push(name)
          }
          if (changed.length === 0) return undefined
          return { ...current, skills: withValue(current.skills, new Set(changed), value) }
        })
      }
      return { changed, skipped }
    })
    if (request.applyNow && result.changed.length > 0) {
      const items = result.changed.map((name): CapabilityRef => ({ kind: 'skill', name }))
      await this.applyNow(items, effective => change.layer === 'global' || effective.workspaceId === workspaceId)
    }
    return result
  }

  /**
   * 回收可独立移动的技能。写入前重新核对工作区、同名项和磁盘上的目录。
   * @param request - 技能名称、工作区和预览的来源。
   * @returns 移入回收目录的名称和逐项失败原因。
   */
  @Remote('removeSkills')
  async removeSkills(request: CapabilityRemoveSkillsRequest): Promise<CapabilityRemoveSkillsValue> {
    const names = [...new Set(request.names)]
    assertRefs(names.map(name => ({ kind: 'skill', name })))
    return await this.write(async () => {
      const { skills } = await this.selectedSkills(request)
      const removed: string[] = []
      const failures: CapabilityRemoveFailure[] = []
      for (const name of names) {
        const skill = skills.get(name)
        if (skill === undefined) {
          failures.push({ name, reason: 'missing' })
          continue
        }
        const directory = skill.writable
        if (directory === undefined || !matchesSelection(skill, request) || !await standaloneSkill(directory)) {
          failures.push({ name, reason: 'not-removable' })
          continue
        }
        try {
          await recycleSkill(name, directory)
        } catch (error) {
          failures.push({ name, reason: 'failed', message: error instanceof Error ? error.message : String(error) })
          continue
        }
        removed.push(name)
      }
      if (removed.length > 0) {
        const global = this.requireDomain().global
        const current = global.get()
        await global.set({ ...current, skills: withValue(current.skills, new Set(removed), undefined) })
      }
      return { removed, failures }
    })
  }

  /**
   * 列出当前范围可恢复的技能。
   * @param request - 用户目录及可选的项目范围。
   * @returns 按回收时间倒序排列的记录。
   */
  @Remote('listSkillTrash')
  async listSkillTrash(request: CapabilitySkillTrashRequest): Promise<CapabilitySkillTrashValue> {
    const workspace = request.workspaceId === undefined ? undefined : this.requireWorkspace(request.workspaceId)
    const root = workspace === undefined ? undefined : await findProjectRoot(this.directoryOf(workspace))
    return { skills: await listRecycledSkills(skillRoots(this.config.skillDiscovery, root)) }
  }

  /**
   * 将技能恢复到原目录。同名来源或原位置已被占用时保留回收记录。
   * @param request - 回收记录标识及工作区。
   * @returns 已恢复的名称和逐项失败原因。
   */
  @Remote('restoreSkills')
  async restoreSkills(request: CapabilityRestoreSkillsRequest): Promise<CapabilityRestoreSkillsValue> {
    return this.write(async () => {
      const { skills, roots, complete } = await this.selectedSkills(request)
      const records = new Map((await listRecycledSkills(roots)).map(skill => [skill.id, skill]))
      const restored: string[] = []
      const failures: CapabilityRestoreSkillsValue['failures'][number][] = []
      for (const id of new Set(request.ids)) {
        const skill = records.get(id)
        if (!skill) failures.push({ id, reason: 'missing' })
        else if (!complete || skills.has(skill.name) || restored.includes(skill.name)) failures.push({ id, reason: 'conflict' })
        else {
          try {
            const outcome = await restoreSkill(skill)
            if (outcome === 'restored') restored.push(skill.name)
            else failures.push({ id, reason: outcome })
          } catch (error) {
            this.ctx.logger.warn(error)
            failures.push({ id, reason: 'failed' })
          }
        }
      }
      return { restored, failures }
    })
  }

  /**
   * Check installed Skills for updates. A Skill copied from a repository, by the library or by the `skills` tool, is
   * compared with the files of its repository's branch; the repository is fetched only when its commit differs from
   * the installed one. A Skill that is itself a git checkout is compared with the branch it tracks, unless it has
   * local changes. Up to `skillUpdates.concurrency` repositories are read at once.
   * @param request - the Skill names; without them, every installed Skill.
   * @returns one state per Skill in request order, or in listing order without names, and Skills the repositories
   *   added; a requested name discovery does not report is `not-updatable` with `not-user-installed`.
   * @throws RemoteError `capability-library/invalid-name` before any git command.
   */
  @Remote('checkSkillUpdates')
  async checkSkillUpdates(request: CapabilitySkillUpdatesRequest): Promise<CapabilitySkillUpdatesValue> {
    const names = request.names === undefined ? undefined : [...new Set(request.names)]
    if (names !== undefined) assertRefs(names.map(name => ({ kind: 'skill', name })))
    const followed = await this.followedSkills(request)
    const targets = names ?? [...followed.keys()]
    const options = this.gitOptions()
    const [compared, checkouts] = await Promise.all([
      this.requireInstaller().compare(copiesOf(targets, followed)),
      mapLimited(targets, this.config.skillUpdates.concurrency, async (name): Promise<CapabilitySkillUpdate | undefined> => {
        const skill = followed.get(name)
        if (skill === undefined) return { name, state: 'not-updatable', reason: 'not-user-installed' }
        if ('reason' in skill) return { name, state: 'not-updatable', reason: skill.reason }
        return 'url' in skill ? undefined : { name, ...await checkSkillCheckout(skill.directory, options) }
      }),
    ])
    const states = new Map([...compared.states, ...checkouts.filter(state => state !== undefined)].map(state => [state.name, state]))
    return { skills: targets.flatMap(name => states.get(name) ?? []), added: compared.added }
  }

  /**
   * Update installed Skills. A copied Skill is replaced with the files of its repository, and the replaced folder goes
   * to the recycle folder; one changed since its installation is left alone without `replaceEdited`. A checkout is
   * pulled with `--ff-only` when it is clean, so local commits are never overwritten or merged. A Session that already
   * loaded a Skill keeps the text it read.
   * @param request - the Skill names.
   * @returns updated names in request order and the names left unchanged with their state.
   * @throws RemoteError `capability-library/invalid-name` before any git command.
   */
  @Remote('updateSkills')
  async updateSkills(request: CapabilityUpdateSkillsRequest): Promise<CapabilityUpdateSkillsValue> {
    const names = [...new Set(request.names)]
    assertRefs(names.map(name => ({ kind: 'skill', name })))
    return await this.write(async () => {
      const followed = await this.followedSkills(request)
      const options = this.gitOptions()
      const { concurrency } = this.config.skillUpdates
      const copied = await this.requireInstaller().update(copiesOf(names, followed), request.replaceEdited === true)
      const outcomes = await mapLimited(names, concurrency, async (name): Promise<CapabilityUpdateFailure | undefined> => {
        const skill = followed.get(name)
        if (skill === undefined) return { name, state: 'missing' }
        if ('reason' in skill) return { name, state: 'not-updatable', reason: skill.reason }
        if ('url' in skill) return copied.failures.find(failure => failure.name === name)
        const left = await updateSkillCheckout(skill.directory, options)
        if (left === undefined) return undefined
        return left.state === 'update-available' ? { name, state: 'failed', message: 'the checkout did not change' } : { name, ...left }
      })
      return {
        updated: names.filter((_, at) => outcomes[at] === undefined),
        failures: outcomes.filter(outcome => outcome !== undefined),
      }
    })
  }

  /**
   * Switch unattended updates, which run every `skillUpdates.autoHours` while the Host runs and never replace a Skill
   * changed on this computer. Switching them on starts one now without waiting for it.
   * @param request - the switch.
   */
  @Remote('setSkillAutoUpdate')
  async setSkillAutoUpdate(request: SkillAutoUpdateRequest): Promise<void> {
    await this.write(async () => {
      const table = this.requireDomain().table('upkeep')
      await table.put('skills', { ...table.get('skills'), autoUpdate: request.enabled })
    })
    if (request.enabled) void this.runUpkeep(true)
  }

  /**
   * Read the Skills of a repository or folder, so the user can choose which to install. A repository is fetched into a
   * temporary folder that is deleted `skillInstall.probeTtlMs` after its last use; nothing in it runs.
   * @param request - the address and the project whose Skills mark listed ones as present.
   * @returns the source with its Skills.
   * @throws RemoteError `capability-library/invalid-address` or `capability-library/source-unreadable`.
   */
  @Remote('probeSkills')
  async probeSkills(request: SkillProbeRequest): Promise<SkillProbeValue> {
    const { skills } = await this.selectedSkills(request)
    return await this.requireInstaller().probe(request.address, skills)
  }

  /**
   * Check the files of Skills of a read source for lines a user would want to see before installing them.
   * @param request - the source and the Skills' paths in it.
   * @returns findings by path.
   * @throws RemoteError `capability-library/probe-expired` or `capability-library/source-unreadable`.
   */
  @Remote('checkProbe')
  async checkProbe(request: SkillProbeCheckRequest): Promise<SkillProbeCheckValue> {
    return { findings: await this.requireInstaller().check(request.id, request.paths) }
  }

  /**
   * Copy Skills of a read source into an install folder. Links and other Skills nested below a Skill are not copied. A
   * folder that already holds a name is left alone, or with `replace` moved into the recycle folder.
   * @param request - the source, the Skills' paths, and the target folder.
   * @returns installed names and the others with their reason.
   * @throws RemoteError `capability-library/probe-expired`, `capability-library/source-unreadable`, or
   *   `capability-library/project-required` for a project folder without a project.
   */
  @Remote('installSkills')
  async installSkills(request: SkillInstallRequest): Promise<SkillInstallValue> {
    const root = await this.installRoot(request)
    return await this.write(() => this.requireInstaller().install(request.id, request.paths, root, request.replace === true))
  }

  /**
   * Write a new Skill folder with a `SKILL.md`.
   * @param request - the name, description, instructions, and target folder.
   * @throws RemoteError `capability-library/invalid-name`, `capability-library/skill-not-created`, or
   *   `capability-library/project-required`.
   */
  @Remote('createSkill')
  async createSkill(request: SkillCreateRequest): Promise<void> {
    assertRefs([{ kind: 'skill', name: request.name }])
    const root = await this.installRoot(request)
    await this.write(() => this.requireInstaller().create(request.name, request.description, request.instructions, root))
  }

  /**
   * Read one listed Skill: its instructions, its files, and what a check of them finds.
   * @param request - the Skill, its project, and the directory the caller listed.
   * @returns the Skill's contents.
   * @throws RemoteError `capability-library/unknown-skill` when discovery does not report it from that directory.
   */
  @Remote('skillDetail')
  async skillDetail(request: SkillDetailRequest): Promise<SkillDetailValue> {
    const { name } = request
    const workspace = request.workspaceId === undefined ? undefined : this.requireWorkspace(request.workspaceId)
    const root = workspace === undefined ? undefined : await findProjectRoot(this.directoryOf(workspace))
    const skill = (await this.skillCatalog(workspace, root)).skills.get(name)
    if (skill === undefined) throw new RemoteError('capability-library/unknown-skill', `capability-library: no Skill is named "${name}"`, { name })
    const { directory } = skill.identity
    if (directory === undefined || skill.summary.path !== join(directory, 'SKILL.md')) {
      const loaded = await this.ctx.get('skills')?.get(name, { cwd: workspace && this.directoryOf(workspace) })
      return { name, body: loaded?.content ?? '', files: [], findings: [] }
    }
    const { body } = readSkillText(await readFile(skill.summary.path, 'utf8'))
    try {
      const files = await listSkillFiles(directory, this.config.skillInstall)
      return { name, directory, body, files, findings: await checkSkillFiles(directory, files) }
    } catch (error) {
      if (!(error instanceof SkillFolderLimitError)) throw error
      return { name, directory, body, files: [], findings: [], partial: true }
    }
  }

  /**
   * Find Skills that other agents on this computer keep in their own folders and the library does not list. They
   * install like the Skills of a repository; the agent's folder stays as it is.
   * @returns a source with the Skills, each naming its agent.
   */
  @Remote('agentSkills')
  async agentSkills(): Promise<SkillAgentFoldersValue> {
    const { skills } = await this.selectedSkills({})
    const { enabled, home = homedir() } = this.config.agentFolders
    const listed = new Set(await Promise.all([...skills.values()].flatMap(({ identity }) => (
      identity.directory === undefined ? [] : [realpath(identity.directory).catch(() => identity.directory ?? '')]
    ))))
    const { locked } = await this.skillOrigins()
    const found = enabled ? await findAgentSkills({ home, listed, locked, git: this.gitOptions() }) : []
    return { probe: this.requireInstaller().offer(found, skills) }
  }

  /**
   * List the MCP servers other agents on this computer have configured, with secret-looking values masked.
   * @returns the servers and the files that could not be read.
   */
  @Remote('agentMcp')
  async agentMcp(): Promise<AgentMcpValue> {
    const { enabled, home = homedir() } = this.config.agentFolders
    if (!enabled) return { servers: [], unreadable: [] }
    const { servers, unreadable } = await findAgentMcp(home)
    const { configured, taken } = this.mcpEndpoints()
    return { servers: servers.map(server => agentMcpView(server, configured, taken)), unreadable }
  }

  /**
   * Copy other agents' MCP servers into the configured ones. Values that look like secrets are stored in the
   * credentials service, environment variables are replaced with their current values, and a taken name gets a number.
   * @param request - the servers and the revision of the configured list.
   * @returns saved names, and the others with the reason.
   */
  @Remote('importAgentMcp')
  async importAgentMcp(request: AgentMcpImportRequest): Promise<McpBatchValue> {
    const found = (await findAgentMcp(this.config.agentFolders.home ?? homedir())).servers
    return await this.mcpBatch(request.servers, request.revision, async ({ agent, name }, revision) => {
      const server = found.find(other => other.agent === agent && other.name === name)
      if (server === undefined) throw /* plain-error: reported as this item's reason. */ new Error(`${agent} no longer has this server`)
      return await this.addFoundServer(server, revision)
    })
  }

  /**
   * Read the MCP servers a pasted text defines, such as the JSON a README shows.
   * @param request - the text.
   * @returns the servers, each with the server form's draft and the values the user has to enter.
   * @throws RemoteError `capability-library/invalid-mcp-config` when the text defines none.
   */
  @Remote('readMcpConfig')
  readMcpConfig(request: McpConfigReadRequest): McpConfigValue {
    const { configured, taken } = this.mcpEndpoints()
    const servers = this.pastedServers(request.text).map((server): McpConfigServer => {
      const { agent: _agent, ...view } = agentMcpView(server, configured, taken)
      return { ...view, draft: pastedMcpDraft(server, freeServerName(server.name, taken)), needs: neededMcpValues(server, process.env) }
    })
    return { servers }
  }

  /**
   * Configure MCP servers of a pasted text. Values that look like secrets are stored in the credentials service,
   * environment variables are replaced with their current values, and a taken name gets a number.
   * @param request - the text, the servers to add, and the revision of the configured list.
   * @returns saved names, and the others with the reason.
   * @throws RemoteError `capability-library/invalid-mcp-config` when the text defines no server.
   */
  @Remote('importMcpConfig')
  async importMcpConfig(request: McpConfigImportRequest): Promise<McpBatchValue> {
    const found = this.pastedServers(request.text)
    return await this.mcpBatch(request.names.map(name => ({ name })), request.revision, async ({ name }, revision) => {
      const server = found.find(other => other.name === name)
      if (server === undefined) throw /* plain-error: reported as this item's reason. */ new Error('the text does not define this server')
      const [missing] = neededMcpValues(server, process.env)
      if (missing !== undefined) throw /* plain-error: reported as this item's reason. */ new Error(`${missing} needs a value`)
      return await this.addFoundServer(server, revision)
    })
  }

  /**
   * Delete several configured MCP servers that the user's Settings add, each as {@link removeMcpServer} does.
   * @param request - the names and the revision of the configured list.
   * @returns removed names, and the others with the reason.
   */
  @Remote('removeMcpServers')
  async removeMcpServers(request: McpBatchRemoveRequest): Promise<McpBatchValue> {
    return await this.mcpBatch(request.names.map(name => ({ name })), request.revision, async ({ name }, revision) => {
      await removeConfiguredMcp(this.ctx, { name, revision })
      return name
    })
  }

  /**
   * List the tools a connected MCP server publishes, whatever its `toolLoading`, and which of them Sessions may see.
   * @param request - the server.
   * @returns the tools by name; empty while the server is not connected, except for tools that are switched off.
   * @throws RemoteError `capability-library/invalid-name`.
   */
  @Remote('mcpTools')
  mcpTools(request: { readonly server: string }): readonly McpToolView[] {
    assertRefs([{ kind: 'mcp', name: request.server }])
    const off = new Set(this.requireDomain().table('mcp_tool_switches').get(request.server)?.off)
    const tools = new Map([...off].map(name => [name, { name, description: '', enabled: false }]))
    for (const tool of this.ctx.get('mcpManager')?.tools(request.server) ?? []) {
      const name = tool.name.slice(`mcp__${request.server}__`.length)
      tools.set(name, { name, description: tool.description, enabled: !off.has(name) })
    }
    return [...tools.values()].sort((left, right) => left.name.localeCompare(right.name))
  }

  /**
   * Switch single tools of one MCP server. New Sessions use the result; the server stays connected.
   * @param request - the server, its tools, and the switch.
   * @throws RemoteError `capability-library/invalid-name`.
   */
  @Remote('setMcpTools')
  async setMcpTools(request: McpToolSwitchRequest): Promise<void> {
    assertRefs([{ kind: 'mcp', name: request.server }])
    await this.write(async () => {
      const table = this.requireDomain().table('mcp_tool_switches')
      const off = new Set(table.get(request.server)?.off)
      for (const tool of request.tools) {
        if (request.enabled) off.delete(tool)
        else off.add(tool)
      }
      if (off.size === 0) await table.delete(request.server)
      else await table.put(request.server, { off: [...off].sort() })
    })
  }

  /**
   * Set or clear the image views show for one item.
   * @param request - the item and a PNG, JPEG, WebP, or GIF `data:` URL, or `null` for the default.
   * @throws RemoteError `capability-library/invalid-name` or `capability-library/invalid-icon`.
   */
  @Remote('setItemIcon')
  async setItemIcon(request: CapabilityIconRequest): Promise<void> {
    const { kind, name, image } = request
    assertRefs([{ kind, name }])
    if (image !== null && (image.length > MAX_ICON_BYTES || !ICON_URL.test(image))) {
      throw new RemoteError('capability-library/invalid-icon', 'capability-library: the icon is not an image the library stores', { maxBytes: MAX_ICON_BYTES })
    }
    await this.write(async () => {
      const icons = this.requireDomain().table('item_icons')
      if (image === null) await icons.delete(itemKey({ kind, name }))
      else await icons.put(itemKey({ kind, name }), { image })
    })
  }

  /**
   * Search the public Skill catalog, or list its most installed Skills.
   * @param request - the query; empty lists popular Skills.
   * @returns the Skills, with a message when the catalog could not be read and only cached ones are listed.
   * @throws RemoteError `capability-library/discover-disabled`.
   */
  @Remote('discoverSkills')
  async discoverSkills(request: SkillCatalogRequest): Promise<SkillCatalogValue> {
    this.requireDiscover()
    return await this.skillCatalogSite.search(request.query)
  }

  /**
   * Read the descriptions of catalog Skills, which the catalog's lists leave out.
   * @param request - the ids of listed Skills.
   * @returns descriptions by id.
   * @throws RemoteError `capability-library/discover-disabled`.
   */
  @Remote('skillSummaries')
  async skillSummaries(request: { readonly ids: readonly string[] }): Promise<SkillCatalogSummaries> {
    this.requireDiscover()
    return { summaries: await this.skillCatalogSite.describe(request.ids) }
  }

  /**
   * List featured and popular MCP servers, or search them and the official registry.
   * @param request - the query; empty lists shipped servers without contacting the registry.
   * @returns the servers, each naming the configured server that is already the same one.
   * @throws RemoteError `capability-library/discover-disabled`.
   */
  @Remote('discoverMcp')
  async discoverMcp(request: McpCatalogRequest): Promise<McpCatalogValue> {
    this.requireDiscover()
    const { servers, ...rest } = await this.mcpCatalog.search(request.query)
    const { configured } = this.mcpEndpoints()
    return {
      ...rest,
      servers: servers.map((server) => {
        const existing = configured.get(catalogServerKey(server.launch))
        return existing === undefined ? server : { ...server, existing }
      }),
    }
  }

  /**
   * Sum recorded calls per item over the last days, counting today as one day. A call is one execution of the
   * `skill` tool naming a Skill, or of a tool in an MCP server's `mcp__<serverName>__` namespace.
   * @param request - the day count, when not the default.
   * @returns items with at least one call, sorted by descending count and then name.
   * @throws RemoteError `capability-library/invalid-days` when the day count is outside 1 to `usageRetentionDays`.
   */
  @Remote('callCounts')
  callCounts(request: CapabilityCallCountRequest): CapabilityCallCount[] {
    return [...this.sumCounts(request.days)].map(([key, calls]) => ({ ...parseItemKey(key), calls }))
      .sort((left, right) => right.calls - left.calls || left.kind.localeCompare(right.kind) || left.name.localeCompare(right.name))
  }

  /**
   * Read recorded calls as hour and day series, from which a view sums any window and draws a trend.
   * @returns one series per item with a call, and enabled configured servers known for 30 days without one.
   */
  @Remote('usage')
  async usageHistory(): Promise<CapabilityUsageValue> {
    await this.counts
    const now = Date.now()
    const days = Math.min(USAGE_DAYS, this.config.usageRetentionDays)
    const items = usageSeries(now, days, new Map(this.usageHours().entries()), new Map(this.usage().entries()))
    const used = new Set(items.filter(item => item.kind === 'mcp').map(item => item.name))
    const manager = this.ctx.get('mcpManager')
    const seen = await this.noteServers(now)
    const unusedServers = days < USAGE_DAYS ? [] : [...seen].flatMap(([name, at]) => (
      now - at >= USAGE_DAYS * DAY_MS && !used.has(name) && manager?.entry(name)?.enabled !== false ? [name] : []
    ))
    return { days, items, unusedServers: unusedServers.sort() }
  }

  /**
   * List one project's MCP servers from its `.dsh/mcp.json` with their trust and runtime state, and the servers of its
   * `.mcp.json` that an import can add. Reading starts nothing.
   * @param request - the project.
   * @returns the project's files and servers in file order.
   * @throws RemoteError for an unknown Workspace or an invalid `.dsh/mcp.json`.
   */
  @Remote('projectMcp')
  async projectMcp(request: ProjectMcpRequest): Promise<ProjectMcpListValue> {
    const workspace = this.requireWorkspace(request.workspaceId)
    const projectRoot = await findProjectRoot(this.directoryOf(workspace))
    const path = projectMcpPath(projectRoot)
    const servers = await readProjectMcp(path)
    const grants = this.trust().get(workspace.id)?.servers ?? {}
    const states = new Map(this.ctx.get('mcpManager')?.list().map(server => [server.name, server.status.state]))
    const views = [...servers].map(([name, server]): ProjectMcpServerView => {
      const grant = grants[name]
      const mounted = this.mounts.get(name)?.workspaceId === workspace.id
      const conflict = mounted ? undefined : this.conflictOf(name, workspace.id)
      return {
        name,
        definition: server.definition,
        hash: server.hash,
        trust: grant === undefined ? 'untrusted' : grant.hash === server.hash ? 'trusted' : 'changed',
        mounted,
        ...this.mountedStatus(name, server, workspace.id, states),
        ...conflict === undefined ? {} : { conflict },
      }
    })
    const importPath = claudeMcpPath(projectRoot)
    let importable: string[] = []
    let importError: string | undefined
    try {
      importable = [...(await readClaudeMcp(importPath)).keys()].filter(name => !servers.has(name)).sort()
    } catch (error) {
      importError = error instanceof RemoteError ? error.message : String(error)
    }
    return {
      workspaceId: workspace.id, projectRoot, path, servers: views, importPath, importable,
      ...importError === undefined ? {} : { importError },
    }
  }

  /**
   * Trust the reviewed definitions of servers of one project, then start those the project's active Sessions can use.
   * A grant holds until the definition's digest changes or the grant is revoked.
   * @param request - the project and each server's reviewed digest.
   * @throws RemoteError for an unknown Workspace, an invalid `.dsh/mcp.json`, a server it does not define, or a digest
   * that no longer matches the file, before any write.
   */
  @Remote('trustProjectMcp')
  async trustProjectMcp(request: ProjectMcpTrustRequest): Promise<void> {
    const workspace = this.requireWorkspace(request.workspaceId)
    const servers = await readProjectMcp(projectMcpPath(await findProjectRoot(this.directoryOf(workspace))))
    for (const { name, hash } of request.servers) {
      const server = servers.get(name)
      if (server === undefined) throw unknownProjectServer(workspace.id, name)
      if (server.hash !== hash) {
        throw new RemoteError('capability-library/stale-project-mcp',
          `capability-library: the definition of MCP server "${name}" changed; review it again before trusting it`,
          { workspaceId: workspace.id, name, hash: server.hash })
      }
    }
    await this.writeTrust(workspace.id, current => ({
      servers: { ...current.servers, ...Object.fromEntries(request.servers.map(({ name, hash }) => [name, { hash }])) },
    }))
    await this.reconcileProject(workspace.id)
  }

  /**
   * Withdraw trust from servers of one project and stop those that run. A later step of the project's Sessions asks
   * about them again.
   * @param request - the project and server names.
   * @throws RemoteError for an unknown Workspace or an invalid server name, before any write.
   */
  @Remote('revokeProjectMcp')
  async revokeProjectMcp(request: ProjectMcpRevokeRequest): Promise<void> {
    assertRefs(request.names.map(name => ({ kind: 'mcp', name })))
    const workspace = this.requireWorkspace(request.workspaceId)
    const names = new Set(request.names)
    await this.writeTrust(workspace.id, current => ({ servers: withValue<{ hash: string }>(current.servers, names, undefined) }))
    for (const key of [...this.asked]) {
      const [id, name] = key.split('\0')
      if (id === workspace.id && name !== undefined && names.has(name)) this.asked.delete(key)
    }
    await this.reconcileProject(workspace.id)
  }

  /**
   * Copy servers from a project's Claude Code `.mcp.json` into its `.dsh/mcp.json`. Imported servers start untrusted;
   * a name `.dsh/mcp.json` already defines, an unsupported transport, and environment variable expansion are skipped
   * with their reason.
   * @param request - the project and, optionally, the servers to import.
   * @returns imported and skipped names.
   * @throws RemoteError for an unknown Workspace, an invalid file, or a requested name `.mcp.json` does not define.
   */
  @Remote('importProjectMcp')
  async importProjectMcp(request: ProjectMcpImportRequest): Promise<ProjectMcpImportValue> {
    const workspace = this.requireWorkspace(request.workspaceId)
    const projectRoot = await findProjectRoot(this.directoryOf(workspace))
    const result = await this.write(async () => {
      const path = projectMcpPath(projectRoot)
      const existing = await readProjectMcp(path)
      const conversions = await readClaudeMcp(claudeMcpPath(projectRoot))
      const names = request.names ?? [...conversions.keys()]
      const imported: string[] = []
      const skipped: { name: string; reason: string }[] = []
      const next = new Map<string, ProjectMcpServerDefinition>([...existing].map(([name, server]) => [name, server.definition]))
      for (const name of names) {
        const conversion = conversions.get(name)
        if (conversion === undefined) throw unknownProjectServer(workspace.id, name)
        if (existing.has(name)) skipped.push({ name, reason: `${path} already defines it` })
        else if (conversion.kind === 'skipped') skipped.push({ name, reason: conversion.reason })
        else {
          next.set(name, conversion.definition)
          imported.push(name)
        }
      }
      if (imported.length > 0) await writeProjectMcp(path, next)
      return { imported, skipped }
    })
    return result
  }

  /**
   * Mount a filesystem Skill provider in a registry scope of the library's own while the Skill registry is present.
   * Registrations of that scope form a layer that only reads naming the scope see, so Agents' catalogs keep the
   * providers their presets mount.
   */
  private mountSkillDiscovery(): void {
    const { customSkillDirs, bundledSkillDir, dshHome, agentsHome, watch } = this.config.skillDiscovery
    this.ctx.inject(['skills'], (inner) => {
      const scope = createScope(inner, {})
      scope.ctx.skills.registerProvider((control) => {
        const provider = new skillFilesystem.FileSystemSkillProvider(scope.ctx, control, {
          providerName: LIBRARY_SKILL_PROVIDER, customSkillDirs, watch,
          ...bundledSkillDir === undefined ? {} : { bundledSkillDir },
          ...dshHome === undefined ? {} : { dshHome },
          ...agentsHome === undefined ? {} : { agentsHome },
        })
        this.discovery = provider
        inner.effect(() => () => {
          if (this.discovery === provider) this.discovery = undefined
          return provider.dispose()
        }, 'capabilityLibrary.skillDiscovery')
        return provider
      })
    })
  }

  private mountedStatus(
    name: string, server: ProjectMcpServer, workspaceId: WorkspaceId | undefined,
    states: ReadonlyMap<string, CapabilityItemView['mcpStatus']>,
  ): Pick<CapabilityItemView, 'mcpStatus'> {
    const mount = this.mounts.get(name)
    const mcpStatus = states.get(name)
    if (!mount || mount.workspaceId !== workspaceId || mount.hash !== server.hash || mcpStatus === undefined) return {}
    return { mcpStatus }
  }

  private async skillCatalog(workspace: Workspace | undefined, projectRoot: string | undefined) {
    const options = { cwd: workspace && this.directoryOf(workspace) }
    const registered = await this.ctx.get('skills')?.snapshot(options) ?? { skills: [], complete: false }
    const found = await this.discovery?.list(options) ?? []
    const complete = registered.complete && (Array.isArray(found) || found.complete)
    const roots = skillRoots(this.config.skillDiscovery, projectRoot)
    const skills = managedSkills({ ...registered, complete }, Array.isArray(found) ? found : found.candidates, roots)
    return { skills, complete, roots }
  }

  private async selectedSkills(request: CapabilitySkillSelection) {
    const workspace = request.workspaceId === undefined ? undefined : this.requireWorkspace(request.workspaceId)
    const root = workspace === undefined ? undefined : await findProjectRoot(this.directoryOf(workspace))
    return this.skillCatalog(workspace, root)
  }

  /**
   * List the servers of the MCP manager's `servers` dictionary with their entries for the server form. Entries come
   * from the manager's Settings namespace with Settings secrets redacted and `${credential:REF}` templates unexpanded.
   * @returns the servers with the revision a save or removal names, or that this Host has no settings service or
   *   manager entry to edit them through.
   */
  @Remote('configuredMcp')
  configuredMcp(): ConfiguredMcpList {
    return listConfiguredMcp(this.ctx)
  }

  /**
   * Add or replace one configured MCP server from the server form through Settings, as one serialized write: the
   * entry, then the secret values the form entered, then the removal of secrets the entry stopped using. A new server
   * is switched on; an edit keeps its switch. The manager starts, rebuilds, or stops the server from the written entry.
   * @param request - the draft, the revision of the list it was made on, and whether it adds or edits.
   * @throws RemoteError `capability-library/mcp-conflict` for a stale revision, `capability-library/invalid-mcp-server`
   *   for a draft the form rules refuse, `capability-library/mcp-settings-unavailable`, or
   *   `capability-library/mcp-refused` for the first refused step.
   */
  @Remote('saveMcpServer')
  async saveMcpServer(request: ConfiguredMcpSaveRequest): Promise<void> {
    await this.write(() => saveConfiguredMcp(this.ctx, request))
  }

  /**
   * Delete one configured MCP server that the user's Settings add, with its OAuth grant and the secrets only it uses.
   * @param request - the server and the revision of the list the removal was made on.
   * @throws RemoteError `capability-library/mcp-conflict`, `capability-library/mcp-settings-unavailable`, or
   *   `capability-library/mcp-refused` for an inherited or absent server or the first refused step.
   */
  @Remote('removeMcpServer')
  async removeMcpServer(request: ConfiguredMcpRemoveRequest): Promise<void> {
    await this.write(() => removeConfiguredMcp(this.ctx, request))
  }

  /**
   * Start the browser sign-in of one MCP server that uses OAuth and wait until its page is known. The manager connects
   * the server once the user finishes on that page.
   * @param request - the server.
   * @param signal - ends the wait; the sign-in itself continues.
   * @returns the page to open.
   * @throws RemoteError `capability-library/mcp-refused` when sign-in cannot start or ends before it has a page.
   */
  @Remote('signInMcpServer')
  async signInMcpServer(request: { readonly name: string }, signal: AbortSignal): Promise<McpSignInValue> {
    signal.throwIfAborted()
    const { name } = request
    const refuse = (message: string): RemoteError => (
      new RemoteError('capability-library/mcp-refused', `capability-library: MCP server "${name}": ${message}`, { name })
    )
    const manager = this.ctx.get('mcpManager')
    if (manager === undefined) throw refuse('no MCP manager runs')
    const page = Promise.withResolvers<string>()
    const check = (): void => {
      const attempt = manager.list().find(server => server.name === name)?.authorization
      if (attempt?.authorizationUrl !== undefined) page.resolve(attempt.authorizationUrl)
      else if (attempt?.phase === 'failed' || attempt?.phase === 'cancelled') page.reject(refuse(attempt.lastError ?? 'the sign-in ended'))
    }
    const stop = this.ctx.on('mcp-manager/status', (changed) => { if (changed === name) check() })
    const abort = (): void => { page.reject(refuse('the request ended')) }
    signal.addEventListener('abort', abort, { once: true })
    try {
      const started = manager.startAuthorization(name).then(check, (error: unknown) => {
        throw refuse(error instanceof Error ? error.message : String(error))
      })
      const [url] = await Promise.all([page.promise, started])
      return { url }
    } finally {
      signal.removeEventListener('abort', abort)
      stop()
    }
  }

  /**
   * Add a per-Session layer above the project overrides, such as a scenario kit. A Session whose set is already fixed
   * sees a provider's layer only after {@link refreshSession}.
   * @param provider - reads one Session's layer when its set is computed.
   * @returns the disposer that removes the provider.
   */
  registerSessionLayer(provider: CapabilitySessionLayerProvider): () => void {
    this.sessionLayers.add(provider)
    return () => { this.sessionLayers.delete(provider) }
  }

  /**
   * 提供分组层的位置。没有登记时，分组层低于项目自己的两层。登记和取消登记都会立即重新读取。
   * @param read - 读取当前的位置；同步运行，不能抛出错误。它的结果改变之后，登记方调用 {@link refreshLayers}。
   * @returns 取消登记的函数。
   * @throws Error 已经有登记时。
   */
  registerLayerOrder(read: () => CapabilityLayerOrder): () => void {
    if (this.orderSource !== undefined) {
      throw /* plain-error: composition invariant; callers do not branch on a code */ new Error('capability-library: another plugin already supplies the layer order')
    }
    this.orderSource = read
    void this.refreshLayers()
    return () => {
      this.orderSource = undefined
      void this.refreshLayers()
    }
  }

  /**
   * 重新读取分组层的位置、分组和成员。有变化时发出 `capability-library/changed`，并让有会话在运行的项目启动或停止它自己的
   * MCP 服务器；已有会话的技能和 MCP 服务器不变。
   * @returns 全部项目处理完之后完成；失败只写日志。
   */
  async refreshLayers(): Promise<void> {
    if (this.published === undefined) return
    const { published } = this
    const current = this.layerState()
    if (current.placement === published.placement && current.stored === published.stored) return
    this.published = current
    this.ctx.emit('capability-library/changed')
    if (current.placement === published.placement) return
    for (const id of new Set(this.agentWorkspaces.values())) await this.reconcileProject(id)
  }

  /**
   * 列出一个假设的新会话会有的全部技能和 MCP 服务器，以及各自由哪一层决定。不读写任何会话，也不启动服务器。
   * @param request - 会话所在的工作区，代替已登记的会话层使用的各层，以及尚未保存的改动。
   * @returns 每一项的结果，与 {@link list} 的次序相同。
   * @throws RemoteError `capability-library/unknown-workspace`、`capability-library/unknown-group`、
   * `capability-library/invalid-name` 或 `capability-library/invalid-shared-layer`。
   */
  async previewSession(request: CapabilityPreviewRequest): Promise<readonly CapabilityPreviewItem[]> {
    const { workspaceId, layers, ...draft } = request
    this.layerEdits(draft.changes ?? {})
    const workspace = workspaceId === undefined ? undefined : this.requireWorkspace(workspaceId)
    const { items } = await this.listWith(workspaceId === undefined ? {} : { workspaceId }, draft)
    const effective = await this.computeWith(workspace, layers, draft)
    return items.map((item) => {
      const { enabled, decidedBy, overridden } = effective.decide(item)
      return {
        ...item, enabled, overridden,
        decidedBy: decidedBy.by === 'default' && item.scope === 'project' ? { by: 'project-file' } : decidedBy,
      }
    })
  }

  /**
   * Recompute one Session's fixed set after its Session layer changed, and replace the MCP visibility masks of its
   * Agents. A Session whose set was never computed is left alone: its first use computes the current layers. An equal
   * set changes nothing.
   * @param session - the Session.
   * @param notify - items whose change its model is told about in one notice before its next request; empty tells nothing.
   * @param stillWanted - asked once the new set is computed; `false` keeps the earlier set. Omitted, the new set always applies.
   * @throws RemoteError `capability-library/invalid-shared-layer` when the project's shared layer is invalid.
   */
  async refreshSession(session: Session, notify: readonly CapabilityRef[], stillWanted?: () => boolean): Promise<void> {
    const previous = this.pinned.get(session)
    if (previous === undefined) return
    const before = await previous.catch(() => undefined)
    const effective = await this.compute(session)
    if (stillWanted?.() === false || isDeepStrictEqual(before?.effective, effective)) return
    // 还没有告诉模型的变化，只在新的集合仍然如此时才成立。
    const pending = before?.pending.filter(change => effective.enabled(change) === change.enabled) ?? []
    const changes = before === undefined ? [] : notify
      .filter((ref, index) => notify.findIndex(other => itemKey(other) === itemKey(ref)) === index)
      .flatMap(ref => effective.enabled(ref) === before.effective.enabled(ref) ? [] : [{ ...ref, enabled: effective.enabled(ref) }])
    this.pinned.set(session, Promise.resolve({ effective, pending: [...pending, ...changes] }))
    for (const agent of this.liveAgents()) {
      if (agent.session === session) await this.refreshMask(agent)
    }
    if (effective.workspaceId !== undefined) await this.reconcileProject(effective.workspaceId)
  }

  private pin(session: Session): Promise<Pinned> {
    let pinned = this.pinned.get(session)
    if (pinned === undefined) {
      pinned = this.compute(session).then(effective => ({ effective, pending: [] }))
      this.pinned.set(session, pinned)
      // A failed computation is retried by the next caller instead of fixing the failure for the Session.
      pinned.catch(() => { if (this.pinned.get(session) === pinned) this.pinned.delete(session) })
    }
    return pinned
  }

  private async compute(session: Session): Promise<Effective> {
    const workspace = await this.workspaceOf(session)
    return this.computeWith(workspace, [...this.sessionLayers].flatMap(provider => provider(session) ?? []))
  }

  /** The set of a Session in one Workspace under the given Session layers. */
  private async computeWith(
    workspace: Workspace | undefined, sessionLayers: readonly CapabilitySessionLayer[], draft: LayerDraft = {},
  ): Promise<Effective> {
    const projectRoot = workspace === undefined ? undefined : await findProjectRoot(this.directoryOf(workspace))
    const layers = await this.layersFor(workspace, projectRoot, draft)
    if (sessionLayers.length === 0) return new Effective(layers, workspace?.id)
    return new Effective(layers, workspace?.id, await this.sessionLayersFor(sessionLayers, workspace, projectRoot))
  }

  /** Collect the project-provided items and known MCP servers that Session layers with `only` lists resolve against. */
  private async sessionLayersFor(
    layers: readonly CapabilitySessionLayer[],
    workspace: Workspace | undefined,
    projectRoot: string | undefined,
  ): Promise<SessionLayers> {
    const skills = new Set<string>()
    const mcp = new Set<string>()
    if (workspace !== undefined && layers.some(layer => layer.skills?.mode === 'only')) {
      for (const skill of await this.ctx.get('skills')?.list({ cwd: this.directoryOf(workspace) }) ?? []) {
        if (skill.source.startsWith('project-')) skills.add(skill.name)
      }
    }
    const onlyServers = layers.some(layer => layer.mcp?.mode === 'only')
    if (projectRoot !== undefined && onlyServers) {
      try {
        for (const name of (await readProjectMcp(projectMcpPath(projectRoot))).keys()) mcp.add(name)
      } catch (error) {
        // An unreadable `.dsh/mcp.json` starts no project server, so the Session has no project server to keep.
        this.ctx.logger.warn(error)
      }
    }
    const knownServers = onlyServers ? [...new Set([...this.ctx.get('mcpManager')?.list().map(server => server.name) ?? [], ...mcp])] : []
    return { layers, projectProvided: { skills, mcp }, knownServers }
  }

  /** The Workspace with the longest directory that contains the Session's working directory. */
  private async workspaceOf(session: Session): Promise<Workspace | undefined> {
    const registry = this.ctx.get('workspaceRegistry')
    const cwd = this.ctx.get('workingDirectory')?.get(session) ?? session.header.cwd
    if (registry === undefined || cwd === undefined) return undefined
    let canonical = cwd
    try {
      canonical = await realpathNormalize(cwd)
    } catch (_missing) {
      // A directory that no longer exists keeps its recorded spelling, which still matches its Workspace record.
    }
    let found: { readonly workspace: Workspace; readonly path: string } | undefined
    for (const workspace of registry.list()) {
      const path = this.directoryOf(workspace)
      const contains = canonical === path || canonical.startsWith(path.endsWith(sep) ? path : path + sep)
      if (contains && (found === undefined || path.length > found.path.length)) found = { workspace, path }
    }
    return found?.workspace
  }

  /** The main directory of a registered Workspace, whose project configuration and Skills apply to it. */
  private directoryOf(workspace: Workspace): string {
    const registry = this.ctx.get('workspaceRegistry')
    if (registry === undefined) {
      throw new RemoteError('capability-library/unknown-workspace', `capability-library: no Workspace has id "${workspace.id}"`, { workspaceId: workspace.id })
    }
    return registry.environments.mainDirectory(workspace.defaultEnvironmentId)
  }

  private async layersFor(workspace: Workspace | undefined, projectRoot: string | undefined, draft: LayerDraft = {}): Promise<Layers> {
    const global = this.globalLayer()
    const deniedTools = this.deniedTools()
    if (workspace === undefined || projectRoot === undefined) return { global, overrides: [], deniedTools }
    const { changes, order = this.layerOrder() } = draft
    const group = this.workspaceGroups().find(({ workspaceIds }) => workspaceIds.includes(workspace.id))
    const groupLayer = group === undefined ? [] : [{
      decidedBy: { by: 'group' as const, groupId: group.id }, items: changes?.groups?.[group.id] ?? this.groups().get(group.id) ?? NO_OVERRIDES,
    }]
    const own = changes?.workspaces?.[workspace.id] ?? this.projects().get(workspace.id) ?? NO_OVERRIDES
    const shared = await readSharedLayer(sharedLayerPath(projectRoot), validName)
    const project = [{ decidedBy: { by: 'shared' as const }, items: shared }, { decidedBy: { by: 'private' as const }, items: own }]
    const aboveProject = order === 'group-first'
    return {
      global, deniedTools,
      overrides: aboveProject ? [...project, ...groupLayer] : [...groupLayer, ...project],
      ...group === undefined ? {} : { group: { id: group.id, title: group.title, aboveProject } },
    }
  }

  /** Full names of the MCP tools the user switched off one by one. */
  private deniedTools(): string[] {
    return [...this.requireDomain().table('mcp_tool_switches').entries()].flatMap(([server, { off }]) => off.map(tool => `mcp__${server}__${tool}`))
  }

  private workspaceGroups(): readonly WorkspaceGroupSummary[] {
    return this.ctx.get('workspaceGroups')?.list() ?? []
  }

  private layerOrder(): CapabilityLayerOrder {
    return this.orderSource?.() ?? 'project-first'
  }

  /** 已保存的全部分组层和项目层的版本。已删除的分组和工作区也计入，因此删除它们不会使编辑过期。 */
  private layersRevision(): CapabilityLayersRevision {
    const stored = [this.groups(), this.projects()].map(table => Object.fromEntries(table.entries()))
    return brandString<CapabilityLayersRevision>(digestKey(canonicalJson(stored)))
  }

  /** 使用者需要重新读取时会改变的内容；`placement` 是其中决定各层的位置、又不由本服务保存的部分。 */
  private layerState(): LayerState {
    return {
      placement: JSON.stringify([this.layerOrder(), this.workspaceGroups()]),
      stored: canonicalJson([this.layersRevision(), this.globalLayer(), this.deniedTools()]),
    }
  }

  /** Recompute matching live Sessions, record each changed item, and replace the masks of their Agents. */
  private async applyNow(items: readonly CapabilityRef[], matches: (effective: Effective) => boolean): Promise<void> {
    for (const [session, previous] of [...this.pinned]) {
      const before = await previous.catch(() => undefined)
      if (before === undefined || !matches(before.effective)) continue
      const effective = await this.compute(session)
      const changes = items
        .filter((ref, index) => items.findIndex(other => itemKey(other) === itemKey(ref)) === index)
        .flatMap(ref => effective.enabled(ref) === before.effective.enabled(ref) ? [] : [{ ...ref, enabled: effective.enabled(ref) }])
      if (changes.length === 0) continue
      this.pinned.set(session, Promise.resolve({ effective, pending: [...before.pending, ...changes] }))
      for (const agent of this.liveAgents()) {
        if (agent.session === session) await this.refreshMask(agent)
      }
    }
  }

  /** Install the Agent's MCP visibility mask from its Session's set, replacing an earlier one. */
  private async refreshMask(agent: Agent): Promise<void> {
    const effective = (await this.pin(agent.session)).effective
    const previous = this.masks.get(agent)
    this.masks.delete(agent)
    if (previous !== undefined) await previous.dispose()
    const foreign = [...this.mounts].flatMap(([name, mount]) => mount.workspaceId === effective.workspaceId ? [] : [name])
    const denied = [...new Set([...effective.disabledServers(), ...foreign])].sort()
    const tools = this.ctx.get('tools')
    const deniedTools = effective.deniedTools()
    if (denied.length === 0 && deniedTools.length === 0 || tools === undefined) return
    const scope = createScope(this.ctx, agent)
    this.masks.set(agent, scope)
    const scoped = scope.ctx.get('tools')
    scoped?.restrict({ deny: deniedTools, denyPrefixes: denied.map(name => `mcp__${name}__`) })
    // A tool an on-demand server loaded is registered in the Agent's own scope, which restrictions do not filter.
    scoped?.guard(({ name }) => {
      if (deniedTools.includes(name)) return `The user switched off ${name}.`
      const server = denied.find(server => name.startsWith(`mcp__${server}__`))
      return server === undefined ? undefined : `MCP server ${server} is not available in this session.`
    })
  }

  /** Count an Agent toward its project's activity, cancel a pending stop, and start the project's servers. */
  private async trackAgent(agent: Agent): Promise<void> {
    const id = (await this.pin(agent.session)).effective.workspaceId
    if (id === undefined || !this.liveAgents().includes(agent)) return
    this.agentWorkspaces.set(agent, id)
    const timer = this.idleTimers.get(id)
    if (timer !== undefined) clearTimeout(timer)
    this.idleTimers.delete(id)
    await this.reconcileProject(id)
  }

  /** Release an ended Agent; the project's servers stop after the idle period once no Agent of it remains. */
  private untrackAgent(agent: Agent): void {
    const id = this.agentWorkspaces.get(agent)
    this.agentWorkspaces.delete(agent)
    if (id === undefined || [...this.agentWorkspaces.values()].includes(id)) return
    const stop = (): void => {
      this.idleTimers.delete(id)
      void this.reconcileProject(id)
    }
    if (this.config.projectMcpIdleMs === 0) {
      stop()
      return
    }
    const timer = setTimeout(stop, this.config.projectMcpIdleMs)
    timer.unref()
    this.idleTimers.set(id, timer)
  }

  /** Whether a project has a live Agent or is within its idle period. */
  private projectActive(id: WorkspaceId): boolean {
    return this.idleTimers.has(id) || [...this.agentWorkspaces.values()].includes(id)
  }

  /** Why one project cannot run a server under a name: another project runs it, or a global server holds the name. */
  private conflictOf(name: string, id: WorkspaceId): 'global' | 'project' | undefined {
    const mount = this.mounts.get(name)
    if (mount !== undefined) return mount.workspaceId === id ? undefined : 'project'
    return this.ctx.get('mcpManager')?.entry(name) === undefined ? undefined : 'global'
  }

  /**
   * Bring one project's running servers in line with its file, grants, activity, and capability sets, serialized with
   * every other reconciliation. Failures are logged; a server whose start fails stays stopped.
   */
  private reconcileProject(id: WorkspaceId): Promise<void> {
    const run = this.projectTail.then(() => this.reconcileOnce(id)).catch((error: unknown) => {
      this.ctx.logger.warn(`capability-library: the MCP servers of Workspace "${id}" were not reconciled`)
      this.ctx.logger.warn(error)
    })
    this.projectTail = run
    return run
  }

  private async reconcileOnce(id: WorkspaceId): Promise<void> {
    const manager = this.ctx.get('mcpManager')
    const workspace = this.ctx.get('workspaceRegistry')?.get(id)
    const wanted = new Map<string, { server: ProjectMcpServer; projectRoot: string }>()
    let failure: unknown
    if (manager !== undefined && workspace !== undefined && this.projectActive(id)) {
      try {
        const projectRoot = await findProjectRoot(this.directoryOf(workspace))
        const servers = await readProjectMcp(projectMcpPath(projectRoot))
        const layers = await this.layersFor(workspace, projectRoot)
        const grants = this.trust().get(id)?.servers ?? {}
        const sessions = await Promise.all([...this.agentWorkspaces]
          .filter(([, workspaceId]) => workspaceId === id)
          .map(async ([agent]) => this.pinned.get(agent.session)?.then(pinned => pinned.effective, () => undefined)))
        for (const [name, server] of servers) {
          if (grants[name]?.hash !== server.hash) continue
          const ref = { kind: 'mcp' as const, name }
          if (!storedEnabled(layers, ref) && !sessions.some(effective => effective?.enabled(ref) === true)) continue
          wanted.set(name, { server, projectRoot })
        }
      } catch (error) {
        // Stop every server of the project below, then report: an unreadable file or layer trusts nothing.
        failure = error
      }
    }
    let changed = false
    for (const [name, mount] of [...this.mounts]) {
      if (mount.workspaceId !== id || wanted.get(name)?.server.hash === mount.hash) continue
      this.mounts.delete(name)
      mount.dispose?.()
      changed = true
    }
    for (const [name, { server, projectRoot }] of wanted) {
      if (this.mounts.has(name) || manager === undefined || this.conflictOf(name, id) !== undefined) continue
      const mount: ProjectMount = { workspaceId: id, hash: server.hash }
      // Hide the name from every other project's Agents before the server can offer tools.
      this.mounts.set(name, mount)
      // This refresh also applies every earlier stop of this pass.
      await this.refreshAllMasks()
      changed = false
      try {
        mount.dispose = manager.register(name, managerEntry(server.definition, projectRoot))
      } catch (error) {
        this.mounts.delete(name)
        changed = true
        this.ctx.logger.warn(`capability-library: project MCP server "${name}" did not start`)
        this.ctx.logger.warn(error)
      }
    }
    if (changed) await this.refreshAllMasks()
    if (failure !== undefined) {
      this.ctx.logger.warn(`capability-library: the MCP servers of Workspace "${id}" were stopped because the project could not be read`)
      this.ctx.logger.warn(failure)
    }
  }

  private async refreshAllMasks(): Promise<void> {
    for (const agent of this.liveAgents()) {
      try {
        await this.refreshMask(agent)
      } catch (error) {
        this.ctx.logger.warn('capability-library: an Agent MCP visibility mask was not refreshed')
        this.ctx.logger.warn(error)
      }
    }
  }

  /** Ask the user, once per definition and process, whether to trust each untrusted server of the Agent's project. */
  private async promptTrust(agent: Agent, signal: AbortSignal): Promise<void> {
    const id = this.agentWorkspaces.get(agent)
    const approval = this.ctx.get('approval')
    const workspace = id === undefined ? undefined : this.ctx.get('workspaceRegistry')?.get(id)
    if (id === undefined || workspace === undefined || approval === undefined || (agent.session.header.delegationDepth ?? 0) > 0) return
    const path = projectMcpPath(await findProjectRoot(this.directoryOf(workspace)))
    let servers: Map<string, ProjectMcpServer>
    try {
      servers = await readProjectMcp(path)
    } catch (error) {
      this.ctx.logger.warn(error)
      return
    }
    for (const [name, server] of servers) {
      const grants = this.trust().get(id)?.servers ?? {}
      const key = [id, name, server.hash].join('\0')
      if (grants[name]?.hash === server.hash || this.asked.has(key)) continue
      this.asked.add(key)
      const runs = definitionSummary(server.definition)
      let outcome: Awaited<ReturnType<typeof approval.request>>
      try {
        outcome = await approval.request({
          agent,
          toolName: PROJECT_MCP_TRUST_TOOL,
          reason: `trust project MCP server "${name}" from ${path}: ${runs}`,
          displayReason: trustDisplayReason(name, path, runs),
          signal,
        })
      } catch (error) {
        this.asked.delete(key)
        this.ctx.logger.warn(error)
        return
      }
      if (outcome === 'cancelled') {
        this.asked.delete(key)
        return
      }
      if (outcome !== 'allowed-once') continue
      await this.writeTrust(id, current => ({ servers: { ...current.servers, [name]: { hash: server.hash } } }))
      await this.reconcileProject(id)
    }
  }

  private writeTrust(id: WorkspaceId, apply: (current: StoredProjectMcpTrust) => StoredProjectMcpTrust): Promise<void> {
    return this.write(async () => {
      const table = this.trust()
      const next = apply(table.get(id) ?? { servers: {} })
      if (Object.keys(next.servers).length === 0) await table.delete(id)
      else await table.put(id, next)
    })
  }

  /**
   * The library-wide switches: stored switches for Skills and for MCP servers that plugins or rows register, and the
   * MCP manager entry's `enabled` for each configured server, which replaces any value stored under its name.
   */
  private globalLayer(): StoredGlobalState {
    const stored = this.requireDomain().global.get()
    const manager = this.ctx.get('mcpManager')
    const configured = this.configuredServers()
    if (manager === undefined || configured.length === 0) return stored
    const mcp = withValue<StoredGlobalState['mcp'][string]>(stored.mcp, new Set(configured), undefined)
    for (const name of configured) {
      if (manager.entry(name)?.enabled === false) mcp[name] = { enabled: false }
    }
    return { ...stored, mcp }
  }

  /** Names of the MCP manager's configured `servers` entries, whose switch is the entry's `enabled`. */
  private configuredServers(): string[] {
    return (this.ctx.get('mcpManager')?.list() ?? []).filter(server => server.configured).map(server => server.name)
  }

  /**
   * The settings service and namespace that write the MCP manager's configured entries.
   * @param names - the servers a request writes, named in the failure.
   * @throws RemoteError `capability-library/mcp-settings-unavailable` without a settings service or manager entry id.
   */
  private requireManagerSettings(names: readonly string[]): { settings: NonNullable<Context['settings']>; ns: string } {
    const settings = this.ctx.get('settings')
    const ns = this.ctx.get('mcpManager')?.settingsNamespace()
    if (settings === undefined || ns === undefined) {
      throw new RemoteError('capability-library/mcp-settings-unavailable',
        'capability-library: configured MCP servers are switched through Settings, which this Host does not provide', { names })
    }
    return { settings, ns }
  }

  private liveAgents(): readonly Agent[] {
    return this.ctx.get('agents')?.list() ?? []
  }

  /** Record one call of the `skill` tool or of an MCP server's tool under today's UTC day. */
  private countCall(exec: Readonly<ToolExecution>): void {
    if (exec.definition === undefined) return
    const ref = this.calledItem(exec)
    if (ref === undefined) return
    const run = this.counts.then(async () => {
      const now = Date.now()
      const key = mapKey(ref.kind)
      for (const [table, bucket] of [[this.usage(), dayKey(now)], [this.usageHours(), hourKey(now)]] as const) {
        const current = table.get(bucket) ?? { skills: {}, mcp: {} }
        await table.put(bucket, { ...current, [key]: { ...current[key], [ref.name]: (current[key][ref.name] ?? 0) + 1 } })
      }
    })
    this.counts = run.catch((error: unknown) => {
      this.ctx.logger.warn('capability-library: a call count was not stored')
      this.ctx.logger.warn(error)
    })
  }

  private calledItem(exec: Readonly<ToolExecution>): CapabilityRef | undefined {
    if (exec.name === 'skill') {
      const args = exec.arguments
      const name = typeof args === 'object' && args !== null && 'name' in args ? args.name : undefined
      return typeof name === 'string' && isSkillName(name) ? { kind: 'skill', name } : undefined
    }
    const server = this.serverOf(exec.name)
    return server === undefined ? undefined : { kind: 'mcp', name: server }
  }

  /** The MCP server a tool belongs to. The longest server name wins: a `serverName` may itself contain `__`. */
  private serverOf(tool: string): string | undefined {
    if (!tool.startsWith('mcp__')) return undefined
    let server: string | undefined
    for (const { name } of this.ctx.get('mcpManager')?.list() ?? []) {
      if (tool.startsWith(`mcp__${name}__`) && (server === undefined || name.length > server.length)) server = name
    }
    return server
  }

  private sumCounts(days: number | undefined): Map<string, number> {
    const span = days ?? DEFAULT_COUNT_DAYS
    if (!Number.isInteger(span) || span < 1 || span > this.config.usageRetentionDays) {
      throw new RemoteError('capability-library/invalid-days',
        `capability-library: days must be an integer from 1 to ${String(this.config.usageRetentionDays)}`,
        { days: span, max: this.config.usageRetentionDays })
    }
    const first = dayKey(Date.now() - (span - 1) * DAY_MS)
    const sums = new Map<string, number>()
    for (const [day, record] of this.usage().entries()) {
      if (day < first) continue
      for (const kind of ['skill', 'mcp'] as const) {
        for (const [name, calls] of Object.entries(record[mapKey(kind)])) {
          const key = itemKey({ kind, name })
          sums.set(key, (sums.get(key) ?? 0) + calls)
        }
      }
    }
    return sums
  }

  private async pruneUsage(): Promise<void> {
    const first = dayKey(Date.now() - (this.config.usageRetentionDays - 1) * DAY_MS)
    const expired = [...this.usage().keys()].filter(day => day < first)
    if (expired.length > 0) await this.usage().deleteMany(expired)
    const firstHour = hourKey(Date.now() - (USAGE_HOURS - 1) * HOUR_MS)
    const expiredHours = [...this.usageHours().keys()].filter(hour => hour < firstHour)
    if (expiredHours.length > 0) await this.usageHours().deleteMany(expiredHours)
  }

  /** When the library first saw each configured MCP server; a new one is seen now and a removed one is forgotten. */
  private noteServers(now: number): Promise<ReadonlyMap<string, number>> {
    return this.write(async () => {
      const table = this.requireDomain().table('mcp_servers_seen')
      const names = new Set(this.configuredServers())
      const gone = [...table.keys()].filter(name => !names.has(name))
      if (gone.length > 0) await table.deleteMany(gone)
      for (const name of names) {
        if (table.get(name) === undefined) await table.put(name, { at: now })
      }
      return new Map([...table.entries()].map(([name, { at }]) => [name, at]))
    })
  }

  /** Update installed Skills when the user switched unattended updates on and the last one is old enough. */
  private runUpkeep(force: boolean): Promise<void> {
    this.upkeepRun ??= this.updateUnattended(force).catch((error: unknown) => {
      this.ctx.logger.warn('capability-library: an unattended Skill update failed')
      this.ctx.logger.warn(error)
    }).finally(() => { this.upkeepRun = undefined })
    return this.upkeepRun
  }

  private async updateUnattended(force: boolean): Promise<void> {
    await this.pruneUsage()
    const table = this.requireDomain().table('upkeep')
    const upkeep = table.get('skills')
    if (upkeep?.autoUpdate !== true) return
    const now = Date.now()
    if (!force && now - (upkeep.checkedAt ?? 0) < this.config.skillUpdates.autoHours * HOUR_MS) return
    await this.write(() => table.put('skills', { ...upkeep, checkedAt: now }))
    const names = [...await this.followedSkills({})].flatMap(([name, skill]) => 'reason' in skill ? [] : [name])
    const { updated, failures } = await this.updateSkills({ names })
    if (updated.length > 0) this.ctx.logger.info(`capability-library: updated Skills ${updated.join(', ')}`)
    for (const failure of failures) {
      if (failure.state === 'failed') this.ctx.logger.warn(`capability-library: Skill "${failure.name}" was not updated: ${failure.message}`)
    }
  }

  /**
   * The listed Skills an update may address, by name: a copy with the repository it came from, a checkout's directory,
   * or why the Skill follows no repository. Skills of a project take part when the library installed them; the
   * project's own repository manages the others.
   */
  private async followedSkills(request: CapabilitySkillSelection): Promise<Map<string, FollowedSkill>> {
    const followed = new Map<string, FollowedSkill>()
    const [{ skills }, origins] = await Promise.all([this.selectedSkills(request), this.skillOrigins()])
    for (const [name, skill] of skills) {
      const directory = skill.writable
      const record = directory === undefined ? undefined : origins.installs.get(installKey(directory))
      if (!USER_SKILL_SOURCES.has(skill.summary.source) && record === undefined) continue
      if (!matchesSelection(skill, request) || directory === undefined || !await standaloneSkill(directory)) {
        followed.set(name, { reason: 'not-user-installed' })
        continue
      }
      if (record?.origin.kind === 'git') {
        const { url, ref, path } = record.origin
        followed.set(name, { name, directory, url, path, record, ...ref === undefined ? {} : { ref } })
        continue
      }
      const locked = dirname(directory) === origins.lockedRoot ? origins.locked.get(basename(directory)) : undefined
      const source = await skillDirectorySource(directory)
      if (source.kind === 'git' && source.root === directory) followed.set(name, { directory })
      else if (locked?.kind === 'git') {
        const { url, ref, path } = locked
        followed.set(name, { name, directory, url, ...ref === undefined ? {} : { ref }, ...path === undefined ? {} : { path } })
      } else followed.set(name, { reason: 'not-checkout' })
    }
    return followed
  }

  /** The records of copied Skills, read anew because the `skills` tool can change its file at any time. */
  private async skillOrigins(): Promise<SkillOrigins> {
    const agentsHome = resolveAgentsHome(this.config.skillDiscovery.agentsHome)
    return {
      installs: this.requireDomain().table('skill_installs'),
      locked: await readSkillLock(agentsHome, process.env.XDG_STATE_HOME),
      lockedRoot: join(agentsHome, 'skills'),
    }
  }

  private installFolders(roots: ReadonlyMap<string, string>): SkillInstallFolder[] {
    const { defaultTarget } = this.config.skillInstall
    return [defaultTarget, ...INSTALL_TARGETS.filter(target => target !== defaultTarget)].flatMap((target) => {
      const directory = roots.get(target)
      return directory === undefined ? [] : [{ target, directory }]
    })
  }

  private async installRoot(request: { readonly target: SkillInstallTarget; readonly workspaceId?: WorkspaceId }): Promise<string> {
    const workspace = request.workspaceId === undefined ? undefined : this.requireWorkspace(request.workspaceId)
    const projectRoot = workspace === undefined ? undefined : await findProjectRoot(this.directoryOf(workspace))
    const root = skillRoots(this.config.skillDiscovery, projectRoot).get(request.target)
    if (root === undefined) throw new RemoteError('capability-library/project-required', 'capability-library: choose a project to install into its folder', {})
    return root
  }

  /** Every configured or registered MCP server by what it runs or reaches, and all names in use. */
  private mcpEndpoints(): { readonly configured: ReadonlyMap<string, string>; readonly taken: ReadonlySet<string> } {
    const manager = this.ctx.get('mcpManager')
    const names = manager?.list().map(server => server.name) ?? []
    return {
      taken: new Set(names),
      configured: new Map(names.flatMap((name) => {
        const entry = manager?.entry(name)
        return entry === undefined ? [] : [[serverKey(entry), name] as const]
      })),
    }
  }

  /**
   * Run several writes of the configured MCP servers one after another, each on the revision the one before it left.
   * The first runs on the caller's revision, so a list that changed since is refused whole.
   */
  private async mcpBatch<T extends { readonly name: string }>(
    items: readonly T[], revision: number, run: (item: T, revision: number) => Promise<string>,
  ): Promise<McpBatchValue> {
    return await this.write(async () => {
      const listed = listConfiguredMcp(this.ctx)
      if (!listed.available) this.requireManagerSettings(items.map(item => item.name))
      else if (listed.revision !== revision) {
        throw new RemoteError('capability-library/mcp-conflict', 'capability-library: the configured MCP servers changed; read them again', { name: items[0]?.name ?? '' })
      }
      const changed: string[] = []
      const failures: McpBatchValue['failures'][number][] = []
      for (const item of items) {
        const current = listConfiguredMcp(this.ctx)
        try {
          changed.push(await run(item, current.available ? current.revision : revision))
        } catch (error) {
          failures.push({ name: item.name, message: error instanceof Error ? error.message : String(error) })
        }
      }
      return { changed, failures }
    })
  }

  private pastedServers(text: string): readonly FoundMcpServer[] {
    try {
      return readMcpConfigText(text)
    } catch (error) {
      if (!(error instanceof McpConfigTextError)) throw error
      throw new RemoteError('capability-library/invalid-mcp-config', `capability-library: ${error.message}`, {})
    }
  }

  private async addFoundServer(server: FoundMcpServer, revision: number): Promise<string> {
    if (server.unsupported) {
      throw /* plain-error: reported as this item's reason. */ new Error(
        'it uses server-sent events, which the MCP manager does not support',
      )
    }
    const free = freeServerName(server.name, this.mcpEndpoints().taken)
    await saveConfiguredMcp(this.ctx, { draft: agentMcpDraft(server, free, process.env), revision, mode: 'add' })
    return free
  }

  private requireDiscover(): void {
    if (!this.config.discover.enabled) {
      throw new RemoteError('capability-library/discover-disabled', 'capability-library: `discover.enabled` turns the public catalogs off', {})
    }
  }

  private requireInstaller(): SkillInstaller {
    if (this.installer === undefined) throw /* plain-error: internal order invariant. */ new Error('capability-library: the private layer is not open')
    return this.installer
  }

  private gitOptions(): SkillGitOptions {
    return { timeoutMs: this.config.skillUpdates.timeoutMs, signal: this.gitAbort.signal }
  }

  private requireWorkspace(id: WorkspaceId): Workspace {
    const workspace = this.ctx.get('workspaceRegistry')?.get(id)
    if (workspace === undefined) {
      throw new RemoteError('capability-library/unknown-workspace', `capability-library: no Workspace has id "${id}"`, { workspaceId: id })
    }
    return workspace
  }

  private write<T>(op: () => Promise<T>): Promise<T> {
    const run = this.writes.then(op)
    this.writes = run.catch(() => undefined)
    return run
  }

  private requireDomain(): Domain<typeof capabilityLibraryDomainSpec> {
    if (this.domain === undefined) throw /* plain-error: internal order invariant. */ new Error('capability-library: the private layer is not open')
    return this.domain
  }

  private projects(): KvTable<WorkspaceId, StoredOverrides> {
    return this.requireDomain().table('projects')
  }

  private groups(): KvTable<WorkspaceGroupId, StoredOverrides> {
    return this.requireDomain().table('groups')
  }

  private usage(): KvTable<string, StoredUsageDay> {
    return this.requireDomain().table('usage')
  }

  private usageHours(): KvTable<string, StoredUsageDay> {
    return this.requireDomain().table('usage_hours')
  }

  private trust(): KvTable<WorkspaceId, StoredProjectMcpTrust> {
    return this.requireDomain().table('project_mcp_trust')
  }
}

/** Whether one name is acceptable for its kind: a skill name, or an MCP `serverName`. */
function validName(kind: CapabilityKind, name: string): boolean {
  return kind === 'skill' ? isSkillName(name) : SERVER_NAME_PATTERN.test(name)
}

function skillRef(name: string): CapabilityRef {
  return { kind: 'skill', name }
}

function mcpRef(name: string): CapabilityRef {
  return { kind: 'mcp', name }
}

function isEmptyLayer({ skills, mcp }: StoredOverrides): boolean {
  return Object.keys(skills).length === 0 && Object.keys(mcp).length === 0
}

function assertRefs(items: readonly CapabilityRef[]): void {
  for (const { kind, name } of items) {
    if (!validName(kind, name)) {
      throw new RemoteError('capability-library/invalid-name',
        `capability-library: "${name}" is not a valid ${kind === 'skill' ? 'skill name' : 'MCP server name'}`, { kind, name })
    }
  }
}

function unknownProjectServer(workspaceId: WorkspaceId, name: string): RemoteError {
  return new RemoteError('capability-library/unknown-project-mcp',
    `capability-library: the project does not define MCP server "${name}"`, { workspaceId, name })
}

function namesOf(items: readonly CapabilityRef[], kind: CapabilityKind): ReadonlySet<string> {
  return new Set(items.filter(item => item.kind === kind).map(item => item.name))
}

/** A copy of one name map with the given names set to `value`, or removed when `value` is undefined. */
function withValue<V>(record: Readonly<Record<string, V>>, names: ReadonlySet<string>, value: NoInfer<V> | undefined): Record<string, V> {
  const kept = Object.entries(record).filter(([name]) => !names.has(name))
  return Object.fromEntries(value === undefined ? kept : [...kept, ...[...names].map(name => [name, value] as const)])
}

function itemKey(ref: CapabilityRef): string {
  return `${ref.kind}:${ref.name}`
}

function parseItemKey(key: string): CapabilityRef {
  const colon = key.indexOf(':')
  return { kind: key.slice(0, colon) === 'skill' ? 'skill' : 'mcp', name: key.slice(colon + 1) }
}

function describeRef(ref: CapabilityRef): string {
  return ref.kind === 'skill' ? `skill \`${ref.name}\`` : `MCP server \`${ref.name}\``
}

/**
 * The notice that tells a model which items a write switched in its Session.
 * @param changes - changed items in request order.
 * @returns the durable user-role notice.
 */
function renderChangeNotice(changes: readonly CapabilityChange[]): ReturnType<typeof createUserMessage> {
  const added = changes.filter(change => change.enabled)
  const removed = changes.filter(change => !change.enabled)
  const source: CapabilityChangeSource = { kind: 'capability-change', form: 'notice', changes }
  return createUserMessage({
    content: [{
      type: 'text',
      text: [
        '<system-reminder>',
        'The user changed which skills and MCP servers this session can use.',
        ...added.length === 0 ? [] : [`Now available: ${added.map(describeRef).join(', ')}.`],
        ...removed.length === 0 ? [] : [`No longer available: ${removed.map(describeRef).join(', ')}.`],
        'Tools of an MCP server that is no longer available cannot be called. Use only skills in the latest skill catalog.',
        '</system-reminder>',
      ].join('\n'),
    }],
    source,
  })
}

/** The copies among followed Skills, in the order of the names. */
function copiesOf(names: readonly string[], followed: ReadonlyMap<string, FollowedSkill>): SkillCopy[] {
  return names.flatMap((name) => {
    const skill = followed.get(name)
    return skill !== undefined && 'url' in skill ? [skill] : []
  })
}
