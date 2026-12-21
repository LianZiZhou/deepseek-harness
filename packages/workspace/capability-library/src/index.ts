/**
 * The capability library (`ctx.capabilityLibrary`): library-wide switches and per-project overrides for Skills and
 * MCP servers, the capability set each Session uses, per-Agent MCP tool visibility, and daily call counts.
 * @see [Understand the implementation](../README.md#understand-the-implementation)
 * @module @deepseek-ai/dsh-capability-library
 */

import { sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { createScope, type Scope } from '@deepseek-ai/dsh-scope'
import { isSkillName } from '@deepseek-ai/dsh-skill'
import * as skillFilesystem from '@deepseek-ai/dsh-skill-filesystem'
import { SERVER_NAME_PATTERN } from '@deepseek-ai/dsh-mcp-client'
import type { Session } from '@deepseek-ai/dsh-session'
import type { Domain, KvTable } from '@deepseek-ai/dsh-storage-domain'
import { realpathNormalize, type Workspace, type WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { capabilityLibraryDomainSpec, type StoredGlobalState, type StoredOverrides, type StoredProjectMcpTrust, type StoredUsageDay } from './spec.ts'
import { findProjectRoot, readSharedLayer, sharedLayerPath, writeSharedLayer } from './shared-layer.ts'
import {
  claudeMcpPath, definitionSummary, managerEntry, projectMcpPath, readClaudeMcp, readProjectMcp, writeProjectMcp,
  type ProjectMcpServer,
} from './project-mcp.ts'
import { trustDisplayReason } from './locales.ts'
import { listConfiguredMcp, removeConfiguredMcp, saveConfiguredMcp } from './configured-mcp.ts'
import { mcpSource, skillDirectorySource } from './sources.ts'
import { managedSkills, matchesSelection, skillRoots, standaloneSkill } from './skill-management.ts'
import { listRecycledSkills, recycleSkill, restoreSkill } from './skill-trash.ts'
import { checkSkillCheckout, updateSkillCheckout, type SkillGitOptions } from './skill-updates.ts'
import type {
  CapabilityCallCount,
  CapabilityCallCountRequest,
  CapabilityGlobalRequest,
  CapabilityItemView,
  CapabilityKind,
  CapabilityListRequest,
  CapabilityListValue,
  CapabilityOverrideRequest,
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
  CapabilitySessionList,
  CapabilityUpdateFailure,
  CapabilityUpdateSkillsRequest,
  CapabilityUpdateSkillsValue,
  ConfiguredMcpList,
  ConfiguredMcpRemoveRequest,
  ConfiguredMcpSaveRequest,
  EffectiveCapabilities,
  ProjectMcpImportRequest,
  ProjectMcpImportValue,
  ProjectMcpListValue,
  ProjectMcpRequest,
  ProjectMcpRevokeRequest,
  ProjectMcpServerDefinition,
  ProjectMcpServerView,
  ProjectMcpTrustRequest,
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
const DAY_MS = 86_400_000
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
  /** Skills checked or updated at once. */
  concurrency: number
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
  /** Update checks and updates of user-installed Skills cloned from git. */
  skillUpdates: SkillUpdatesConfig
}

/**
 * Reads the Session layer of one Session when the library computes its set; `undefined` adds no layer. Layers of
 * several providers apply in registration order. It runs synchronously and must not throw.
 */
export type CapabilitySessionLayerProvider = (session: Session) => CapabilitySessionLayer | undefined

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

declare module '@deepseek-ai/dsh-llm' {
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

/** The stored layers that decide one Session's set. */
interface Layers {
  readonly global: StoredGlobalState
  readonly private?: StoredOverrides
  readonly shared?: StoredOverrides
}

/** One Session's fixed set and any changes its model has not been told about. */
interface Pinned {
  readonly effective: Effective
  pending: CapabilityChange[]
}

/** The Session layers of one Session with the item names their `only` lists need. */
interface SessionLayers {
  readonly layers: readonly CapabilitySessionLayer[]
  /** Items the project's own files provide, which `only` keeps. */
  readonly projectProvided: { readonly skills: ReadonlySet<string>; readonly mcp: ReadonlySet<string> }
  /** Every MCP server name the manager or the project knows, which an `only` list can exclude. */
  readonly knownServers: readonly string[]
}

/** A fixed capability set computed from copied layers. */
class Effective implements EffectiveCapabilities {
  readonly workspaceId?: WorkspaceId

  /**
   * @param layers - copied layers; later writes do not reach this set.
   * @param workspaceId - the Workspace whose overrides apply.
   * @param session - the Session layers above the project overrides, when any provider supplies one.
   */
  constructor(private readonly layers: Layers, workspaceId: WorkspaceId | undefined, private readonly session?: SessionLayers) {
    if (workspaceId !== undefined) this.workspaceId = workspaceId
  }

  enabled(ref: CapabilityRef): boolean {
    let enabled = resolveEnabled(this.layers, ref)
    const key = mapKey(ref.kind)
    for (const layer of this.session?.layers ?? []) {
      const list = layer[key]
      if (list !== undefined) enabled = applySessionList(list, ref.name, enabled, this.session?.projectProvided[key].has(ref.name) === true)
    }
    return enabled
  }

  /** MCP server names this set excludes, from every name a layer stores and, under a Session layer, every known server. */
  disabledServers(): string[] {
    const names = new Set([
      ...Object.keys(this.layers.global.mcp),
      ...Object.keys(this.layers.private?.mcp ?? {}),
      ...Object.keys(this.layers.shared?.mcp ?? {}),
      ...this.session?.knownServers ?? [],
    ])
    return [...names].filter(name => !this.enabled({ kind: 'mcp', name })).sort()
  }
}

/** Apply one Session list to the lower layers' result for one item. */
function applySessionList(list: CapabilitySessionList, name: string, below: boolean, projectProvided: boolean): boolean {
  if (list.items.includes(name)) return true
  switch (list.mode) {
    case 'add':
      return below
    case 'only':
      return (projectProvided || list.keep?.includes(name) === true) && below
  }
}

/** Resolve one item: a private override, else a shared override, else the library-wide switch, else enabled. */
function resolveEnabled(layers: Layers, ref: CapabilityRef): boolean {
  const key = mapKey(ref.kind)
  const override = layers.private?.[key][ref.name] ?? layers.shared?.[key][ref.name]
  if (override !== undefined) return override === 'on'
  return layers.global[key][ref.name]?.enabled ?? true
}

function mapKey(kind: CapabilityKind): 'skills' | 'mcp' {
  return kind === 'skill' ? 'skills' : 'mcp'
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
  /** Providers of per-Session layers, in registration order. */
  private readonly sessionLayers = new Set<CapabilitySessionLayerProvider>()

  /**
   * @param ctx - the owning plugin context.
   * @param config - resolved configuration.
   */
  constructor(ctx: Context, public config: Config) {
    super(ctx, 'capabilityLibrary')
  }

  /** Open the private layer, prune expired call counts, and attach Session listeners. */
  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(capabilityLibraryDomainSpec)
    this.domain = domain
    this.ctx.effect(() => () => {
      this.gitAbort.abort()
      for (const timer of this.idleTimers.values()) clearTimeout(timer)
      this.idleTimers.clear()
      for (const mount of this.mounts.values()) mount.dispose?.()
      this.mounts.clear()
      for (const scope of this.masks.values()) void scope.dispose()
      this.masks.clear()
      return domain.close()
    }, 'capabilityLibrary.close')
    await this.pruneUsage()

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
    if (this.config.skillDiscovery.enabled) this.mountSkillDiscovery()
    for (const agent of this.liveAgents()) {
      await this.refreshMask(agent)
      await this.trackAgent(agent)
    }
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
  async list(request: CapabilityListRequest): Promise<CapabilityListValue> {
    const counts = this.sumCounts(request.days)
    const workspace = request.workspaceId === undefined ? undefined : this.requireWorkspace(request.workspaceId)
    const projectRoot = workspace === undefined ? undefined : await findProjectRoot(workspace.path)
    const layers = await this.layersFor(workspace, projectRoot)
    const items = new Map<string, Omit<CapabilityItemView, 'globalEnabled' | 'overrides' | 'effective' | 'calls'>>()
    const { skills } = await this.skillCatalog(workspace, projectRoot)
    for (const { summary: skill, identity, writable } of skills.values()) {
      items.set(itemKey({ kind: 'skill', name: skill.name }), {
        kind: 'skill',
        name: skill.name,
        description: skill.description,
        source: identity.directory === undefined
          ? { kind: 'provider', provider: skill.provider }
          : await skillDirectorySource(identity.directory),
        skill: identity,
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
        const source = mcpSource(definition.transport === 'stdio'
          ? { transport: 'stdio', command: definition.command, args: definition.args, url: '' }
          : { transport: 'streamable-http', command: '', args: [], url: definition.url })
        items.set(key, {
          kind: 'mcp', name, source, scope: 'project', bundled: false, removable: false, present: true,
          ...this.mountedStatus(name, server, workspace?.id, states),
        })
      }
    }
    for (const ref of storedRefs(layers)) {
      if (!items.has(itemKey(ref))) items.set(itemKey(ref), { ...ref, source: { kind: 'unknown' }, scope: 'global', bundled: false, removable: false, present: false })
    }
    const views = [...items.values()].map((item): CapabilityItemView => {
      const key = mapKey(item.kind)
      const privateOverride = layers.private?.[key][item.name]
      const sharedOverride = layers.shared?.[key][item.name]
      return {
        ...item,
        globalEnabled: layers.global[key][item.name]?.enabled ?? true,
        overrides: {
          ...privateOverride === undefined ? {} : { private: privateOverride },
          ...sharedOverride === undefined ? {} : { shared: sharedOverride },
        },
        effective: resolveEnabled(layers, item),
        calls: counts.get(itemKey(item)) ?? 0,
      }
    }).sort((left, right) => left.kind.localeCompare(right.kind) || left.name.localeCompare(right.name))
    return {
      ...workspace === undefined ? {} : { workspaceId: workspace.id },
      ...projectRoot === undefined ? {} : { projectRoot },
      items: views,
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
      const path = sharedLayerPath(await findProjectRoot(workspace.path))
      const next = apply(await readSharedLayer(path, validName))
      if (next !== undefined) await writeSharedLayer(path, next)
      return
    }
    const projects = this.projects()
    const next = apply(projects.get(workspace.id) ?? { skills: {}, mcp: {} })
    if (next === undefined) return
    if (Object.keys(next.skills).length === 0 && Object.keys(next.mcp).length === 0) await projects.delete(workspace.id)
    else await projects.put(workspace.id, next)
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
    const root = workspace === undefined ? undefined : await findProjectRoot(workspace.path)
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
   * Check user-installed Skills cloned from git for updates. A Skill qualifies when it is a removable Skill in
   * `~/.dsh/skills` or `~/.agents/skills` whose directory is the top level of a git checkout on a branch that tracks a
   * remote branch; for each clean one, `git ls-remote` asks the remote for that branch's commit. Up to
   * `skillUpdates.concurrency` Skills are checked at once, and each git command gets `skillUpdates.timeoutMs`.
   * @param request - the Skill names; without them, every user-installed Skill.
   * @returns one state per Skill in request order, or in listing order without names; a requested name discovery does
   *   not report is `not-updatable` with `not-user-installed`.
   * @throws RemoteError `capability-library/invalid-name` before any git command.
   */
  @Remote('checkSkillUpdates')
  async checkSkillUpdates(request: CapabilitySkillUpdatesRequest): Promise<CapabilitySkillUpdatesValue> {
    const names = request.names === undefined ? undefined : [...new Set(request.names)]
    if (names !== undefined) assertRefs(names.map(name => ({ kind: 'skill', name })))
    const checkouts = await this.userCheckouts(request)
    const targets = names ?? [...checkouts.keys()]
    const options = this.gitOptions()
    const skills = await mapLimited(targets, this.config.skillUpdates.concurrency, async (name): Promise<CapabilitySkillUpdate> => {
      const checkout = checkouts.get(name)
      if (checkout === undefined) return { name, state: 'not-updatable', reason: 'not-user-installed' }
      if ('reason' in checkout) return { name, state: 'not-updatable', reason: checkout.reason }
      return { name, ...await checkSkillCheckout(checkout.directory, options) }
    })
    return { skills }
  }

  /**
   * Fast-forward user-installed Skills to their upstream branch. Each Skill is checked again first, and only a clean
   * checkout with an update available is pulled with `--ff-only`, so local changes and local commits are never
   * overwritten or merged. A Session that already loaded a Skill keeps the text it read.
   * @param request - the Skill names.
   * @returns updated names in request order and the names left unchanged with their state.
   * @throws RemoteError `capability-library/invalid-name` before any git command.
   */
  @Remote('updateSkills')
  async updateSkills(request: CapabilityUpdateSkillsRequest): Promise<CapabilityUpdateSkillsValue> {
    const names = [...new Set(request.names)]
    assertRefs(names.map(name => ({ kind: 'skill', name })))
    return await this.write(async () => {
      const checkouts = await this.userCheckouts(request)
      const options = this.gitOptions()
      const { concurrency } = this.config.skillUpdates
      const outcomes = await mapLimited(names, concurrency, async (name): Promise<CapabilityUpdateFailure | undefined> => {
        const checkout = checkouts.get(name)
        if (checkout === undefined) return { name, state: 'missing' }
        if ('reason' in checkout) return { name, state: 'not-updatable', reason: checkout.reason }
        const left = await updateSkillCheckout(checkout.directory, options)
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
   * List one project's MCP servers from its `.dsh/mcp.json` with their trust and runtime state, and the servers of its
   * `.mcp.json` that an import can add. Reading starts nothing.
   * @param request - the project.
   * @returns the project's files and servers in file order.
   * @throws RemoteError for an unknown Workspace or an invalid `.dsh/mcp.json`.
   */
  @Remote('projectMcp')
  async projectMcp(request: ProjectMcpRequest): Promise<ProjectMcpListValue> {
    const workspace = this.requireWorkspace(request.workspaceId)
    const projectRoot = await findProjectRoot(workspace.path)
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
    const servers = await readProjectMcp(projectMcpPath(await findProjectRoot(workspace.path)))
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
    const projectRoot = await findProjectRoot(workspace.path)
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
    const options = { cwd: workspace?.path }
    const registered = await this.ctx.get('skills')?.snapshot(options) ?? { skills: [], complete: false }
    const found = await this.discovery?.list(options) ?? []
    const complete = registered.complete && (Array.isArray(found) || found.complete)
    const roots = skillRoots(this.config.skillDiscovery, projectRoot)
    const skills = managedSkills({ ...registered, complete }, Array.isArray(found) ? found : found.candidates, roots)
    return { skills, complete, roots }
  }

  private async selectedSkills(request: CapabilitySkillSelection) {
    const workspace = request.workspaceId === undefined ? undefined : this.requireWorkspace(request.workspaceId)
    const root = workspace === undefined ? undefined : await findProjectRoot(workspace.path)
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
   * Recompute one Session's fixed set after its Session layer changed, and replace the MCP visibility masks of its
   * Agents. A Session whose set was never computed is left alone: its first use computes the current layers.
   * @param session - the Session.
   * @param notify - items whose change its model is told about in one notice before its next request; empty tells nothing.
   * @throws RemoteError `capability-library/invalid-shared-layer` when the project's shared layer is invalid.
   */
  async refreshSession(session: Session, notify: readonly CapabilityRef[]): Promise<void> {
    const previous = this.pinned.get(session)
    if (previous === undefined) return
    const before = await previous.catch(() => undefined)
    const effective = await this.compute(session)
    const changes = before === undefined ? [] : notify
      .filter((ref, index) => notify.findIndex(other => itemKey(other) === itemKey(ref)) === index)
      .flatMap(ref => effective.enabled(ref) === before.effective.enabled(ref) ? [] : [{ ...ref, enabled: effective.enabled(ref) }])
    this.pinned.set(session, Promise.resolve({ effective, pending: [...before?.pending ?? [], ...changes] }))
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
    const projectRoot = workspace === undefined ? undefined : await findProjectRoot(workspace.path)
    const layers = await this.layersFor(workspace, projectRoot)
    const sessionLayers = [...this.sessionLayers].flatMap(provider => provider(session) ?? [])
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
      for (const skill of await this.ctx.get('skills')?.list({ cwd: workspace.path }) ?? []) {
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
    let found: Workspace | undefined
    for (const workspace of registry.list()) {
      const prefix = workspace.path.endsWith(sep) ? workspace.path : workspace.path + sep
      const contains = canonical === workspace.path || canonical.startsWith(prefix)
      if (contains && (found === undefined || workspace.path.length > found.path.length)) found = workspace
    }
    return found
  }

  private async layersFor(workspace: Workspace | undefined, projectRoot: string | undefined): Promise<Layers> {
    const global = this.globalLayer()
    if (workspace === undefined || projectRoot === undefined) return { global }
    const stored = this.projects().get(workspace.id)
    const shared = await readSharedLayer(sharedLayerPath(projectRoot), validName)
    return { global, ...stored === undefined ? {} : { private: stored }, shared }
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
    if (denied.length === 0 || tools === undefined) return
    const scope = createScope(this.ctx, agent)
    this.masks.set(agent, scope)
    scope.ctx.get('tools')?.restrict({ denyPrefixes: denied.map(name => `mcp__${name}__`) })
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
        const projectRoot = await findProjectRoot(workspace.path)
        const servers = await readProjectMcp(projectMcpPath(projectRoot))
        const layers = await this.layersFor(workspace, projectRoot)
        const grants = this.trust().get(id)?.servers ?? {}
        const sessions = await Promise.all([...this.agentWorkspaces]
          .filter(([, workspaceId]) => workspaceId === id)
          .map(async ([agent]) => this.pinned.get(agent.session)?.then(pinned => pinned.effective, () => undefined)))
        for (const [name, server] of servers) {
          if (grants[name]?.hash !== server.hash) continue
          const ref = { kind: 'mcp' as const, name }
          if (!resolveEnabled(layers, ref) && !sessions.some(effective => effective?.enabled(ref) === true)) continue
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
    const path = projectMcpPath(await findProjectRoot(workspace.path))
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
      const usage = this.usage()
      const day = dayKey(Date.now())
      const current = usage.get(day) ?? { skills: {}, mcp: {} }
      const key = mapKey(ref.kind)
      await usage.put(day, { ...current, [key]: { ...current[key], [ref.name]: (current[key][ref.name] ?? 0) + 1 } })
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
    if (!exec.name.startsWith('mcp__')) return undefined
    // The longest server name owns the call: a `serverName` may itself contain `__`.
    let server: string | undefined
    for (const { name } of this.ctx.get('mcpManager')?.list() ?? []) {
      if (exec.name.startsWith(`mcp__${name}__`) && (server === undefined || name.length > server.length)) server = name
    }
    return server === undefined ? undefined : { kind: 'mcp', name: server }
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
  }

  /**
   * The listed Skills an update may address, by name: each user-installed Skill's directory when that directory is
   * the top level of its repository, or why it is not.
   */
  private async userCheckouts(request: CapabilitySkillSelection) {
    const checkouts = new Map<string, { readonly directory: string } | { readonly reason: 'not-checkout' | 'not-user-installed' }>()
    const { skills } = await this.selectedSkills(request)
    for (const [name, skill] of skills) {
      if (!USER_SKILL_SOURCES.has(skill.summary.source)) continue
      const directory = skill.writable
      if (!matchesSelection(skill, request) || directory === undefined || !await standaloneSkill(directory)) {
        checkouts.set(name, { reason: 'not-user-installed' })
        continue
      }
      const source = await skillDirectorySource(directory)
      checkouts.set(name, source.kind === 'git' && source.root === directory ? { directory } : { reason: 'not-checkout' })
    }
    return checkouts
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
    if (this.domain === undefined) throw new Error('capability-library: the private layer is not open')
    return this.domain
  }

  private projects(): KvTable<WorkspaceId, StoredOverrides> {
    return this.requireDomain().table('projects')
  }

  private usage(): KvTable<string, StoredUsageDay> {
    return this.requireDomain().table('usage')
  }

  private trust(): KvTable<WorkspaceId, StoredProjectMcpTrust> {
    return this.requireDomain().table('project_mcp_trust')
  }
}

/** Whether one name is acceptable for its kind: a skill name, or an MCP `serverName`. */
function validName(kind: CapabilityKind, name: string): boolean {
  return kind === 'skill' ? isSkillName(name) : SERVER_NAME_PATTERN.test(name)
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

function storedRefs(layers: Layers): CapabilityRef[] {
  const refs: CapabilityRef[] = []
  for (const kind of ['skill', 'mcp'] as const) {
    const key = mapKey(kind)
    for (const record of [layers.global[key], layers.private?.[key] ?? {}, layers.shared?.[key] ?? {}]) {
      for (const name of Object.keys(record)) refs.push({ kind, name })
    }
  }
  return refs
}

/** The UTC calendar day of an instant in `YYYY-MM-DD` form. */
function dayKey(instant: number): string {
  return new Date(instant).toISOString().slice(0, 10)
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

/** Map items with at most `limit` calls of `run` pending at once, keeping the results in item order. */
async function mapLimited<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = Array.from({ length: items.length })
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const at = next++
      results[at] = await run(items[at] as T)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}
