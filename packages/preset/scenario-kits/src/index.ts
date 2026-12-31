/**
 * Scenario kits (`ctx.scenarioKits`): named bundles of an Agent preset, ordered prompt templates, and Skill and MCP
 * server lists that a Session starts with, chosen per Session and defaulted per project.
 *
 * A kit owns no capability of its own. Applying one records the kit and its expansion in the Session log, then hands
 * each part to the service that owns it: the Agent preset to `ctx.agentPresets` (blank Sessions only), the prompt
 * templates to `ctx.promptPresets` as Session toggles, and the Skill and MCP server lists to `ctx.capabilityLibrary`
 * as a Session layer above the project overrides.
 * @see [Use this package](../README.md#use-this-package)
 * @module @deepseek-ai/dsh-scenario-kits
 */

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { SettingsConflictError } from '@deepseek-ai/dsh-settings'
import type { SettingsDescriptor, SettingsPathOp } from '@deepseek-ai/dsh-settings'
import { findProjectRoot, type CapabilityItemView, type CapabilityRef, type CapabilitySessionLayer, type CapabilitySessionList } from '@deepseek-ai/dsh-capability-library'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
// Type-only: declaration-merges the optional services this package reads through `ctx.get`.
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-prompt-presets'
import type {} from '@deepseek-ai/dsh-mcp-manager'
import type {} from '@deepseek-ai/dsh-skill'
import type { Workspace } from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-cmdline'
// Type-only: the Loader's Fiber.entry and `loader/volatile-update` merges.
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { expandKit, parentsOf } from './expand.ts'
import { documentViolation, kitsViolation, ScenarioKitSchema, type KitLimits } from './schema.ts'
import { scenarioKitProjectionDefinition } from './session.ts'
import { exportKits, parseKits } from './yaml.ts'
import type {
  ScenarioKit,
  ScenarioKitAgentPresetOutcome,
  ScenarioKitApplyResult,
  ScenarioKitExpansion,
  ScenarioKitImportReport,
  ScenarioKitImportRequest,
  ScenarioKitList,
  ScenarioKitListRequest,
  ScenarioKitPreview,
  ScenarioKitProjectDefault,
  ScenarioKitProjectDefaultRequest,
  ScenarioKitRecord,
  ScenarioKitReferent,
  ScenarioKitRoster,
  ScenarioKitRow,
  ScenarioKitSessionState,
} from './types.ts'

export type * from './types.ts'
export { expandKit } from './expand.ts'
export { KIT_ID, SCENARIO_KIT_ICONS, ScenarioKitSchema, kitsViolation } from './schema.ts'
export { scenarioKitProjectionDefinition } from './session.ts'
export { exportKits, parseKits } from './yaml.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    scenarioKits: ScenarioKitStore
  }
}

/**
 * The profile entry id this package is composed under in the shipped bundles. Stored kits are this entry's own
 * Config; the running instance reads its real id from its Loader entry and uses this one only without a Loader.
 */
export const SETTINGS_NAMESPACE = 'scenario-kits'

/** A project's shared default-kit file, relative to its project root. */
export const SHARED_DEFAULT_PATH = ['.dsh', 'scenario-kit.json'] as const

/** Format version of the shared default-kit file. */
export const SHARED_DEFAULT_VERSION = 1

/** The config editor's refusal when a home patch or overlay outranks the profile. */
const OVERRIDDEN = /is overridden by a home patch or command-line overlay/

/** Items an `only` list keeps although unlisted. */
export interface AlwaysOn {
  /** Skill names. */
  skills: string[]
  /** MCP `serverName`s. */
  mcp: string[]
}

/**
 * Deployment configuration of the scenario-kit store. Every field is defaulted by {@link ScenarioKitStore.Config}.
 */
export interface Config {
  /** Every stored kit, keyed by id. Volatile: an edit from the settings page reaches the store without a remount. */
  kits: Volatile<Record<string, ScenarioKit>>
  /** Each project's private default kit, keyed by Workspace id. Volatile, as above. */
  projectDefaults: Volatile<Record<string, string>>
  /** Items an `only` list never excludes. */
  alwaysOn: AlwaysOn
  /** Most kits one deployment stores. */
  maxKits: number
  /** Most entries one kit list or template list holds. */
  maxItems: number
}

const sharedDefaultFile = z.object({
  version: z.const(SHARED_DEFAULT_VERSION).required(),
  default: z.string().required(),
})

/**
 * Store of the user's scenario kits and the service that applies them to Sessions.
 *
 * Writes go through the settings forms into the active profile's patch, the way prompt presets are stored. Applying a
 * kit is serialized per Session.
 */
export default class ScenarioKitStore extends TypertRemoteService {
  static inject = ['sessionProjections', 'sessions']

  // Inline schema call: the config catalog walks `static Config` statically.
  static Config = z.object({
    kits: z.dict(ScenarioKitSchema).default({}).volatile(),
    projectDefaults: z.dict(z.string()).default({}).volatile(),
    alwaysOn: z.object({
      skills: z.array(z.string()).default([]),
      mcp: z.array(z.string()).default([]),
    }).default({ skills: [], mcp: [] }),
    maxKits: z.natural().default(64),
    maxItems: z.natural().default(128),
  })

  private readonly limits: KitLimits
  /** The Loader entry this instance's Config belongs to, and that writes name. */
  private readonly entryId: string
  /** The service's own untraced context, for reads that must resolve through this fiber. */
  private readonly selfCtx: Context
  /** One queue of kit changes per Session. */
  private readonly switches = new Map<string, Promise<unknown>>()
  /** Reads each Session's recorded kit; assigned before the service starts. */
  private projection!: ProjectionHandle<ScenarioKitRecord>

  /**
   * @param ctx - the owning plugin context.
   * @param config - resolved configuration.
   * @throws Error when a stored kit is unusable or a project default names an absent kit.
   */
  constructor(ctx: Context, public config: Config) {
    super(ctx, 'scenarioKits')
    this.selfCtx = ctx
    this.limits = { maxKits: config.maxKits, maxItems: config.maxItems }
    this.entryId = ctx.fiber.entry?.options.id ?? SETTINGS_NAMESPACE
    const problem = this.storedViolation()
    if (problem !== undefined) throw new Error(`scenario-kits: ${problem}`)
    // This package renders its own editor, so the settings page must not also generate a raw form.
    ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
    ctx.on('loader/volatile-update', () => {
      // A hand-edited patch is committed before this listener runs; report it as loudly as a running store can.
      const violation = this.storedViolation()
      if (violation !== undefined) ctx.logger.error(`scenario-kits: the stored kits are unusable: ${violation}`)
      ctx.emit('scenario-kit/changed')
    })
    // Referents live in other services, so they are checked once the composition has started.
    const ready = ctx.get('appReady')
    if (ready !== undefined) ctx.effect(() => ready.onReady(() => { void this.auditReferents() }), 'scenario-kits: referent audit')
    ctx.on('agent/created', ({ agent }) => {
      this.enqueue(agent.session, () => this.stampDefault(agent)).catch((error: unknown) => {
        ctx.logger.warn(`scenario-kits: the project default kit was not applied: ${errorText(error)}`)
      })
    })
    ctx.on('session/event', (session, event) => {
      if (event.type === 'scenario-kit/applied') ctx.emit('scenario-kit/applied', session.id, event.data.kit)
    })
  }

  protected async [Service.init](): Promise<void> {
    this.projection = await this.selfCtx.sessionProjections.register(scenarioKitProjectionDefinition)
    this.selfCtx.inject(['capabilityLibrary'], (child) => {
      child.effect(() => child.capabilityLibrary.registerSessionLayer(session => this.capabilityLayer(session)))
    })
  }

  /**
   * Every stored kit with its expansion and missing referents, and a project's default kit.
   * @param request - the project, when any.
   * @returns the roster.
   * @throws RemoteError `scenario-kit/unknown-workspace` or `scenario-kit/invalid-shared-default`.
   */
  @Remote('list')
  async list(request: ScenarioKitListRequest): Promise<ScenarioKitRoster> {
    const workspaceId = request.workspaceId
    if (workspaceId !== undefined) this.requireWorkspace(workspaceId)
    const kits = this.config.kits.get()
    const deployment = this.deploymentIds()
    const revision = this.revision()
    const resources = await this.libraryItems(kits, workspaceId)
    const rows = await Promise.all(Object.keys(kits).map(kit => this.rowFor(kit, deployment, workspaceId, resources)))
    const projectDefault = workspaceId === undefined ? undefined : await this.projectDefaultOf(workspaceId)
    return {
      kits: rows
        .sort((left, right) => left.document.name.localeCompare(right.document.name) || left.kit.localeCompare(right.kit)),
      ...workspaceId === undefined ? {} : { workspaceId },
      ...projectDefault === undefined ? {} : { projectDefault },
      revision,
      writable: this.selfCtx.get('settings') !== undefined,
      maxKits: this.limits.maxKits,
    }
  }

  /**
   * One stored kit.
   * @param kit - the kit id.
   * @param workspaceId - the project whose Skills and MCP servers count as present, when any.
   * @returns the row.
   * @throws RemoteError `scenario-kit/not-found`.
   */
  @Remote('get')
  async get(kit: string, workspaceId?: WorkspaceId): Promise<ScenarioKitRow> {
    this.requireKit(kit)
    return this.rowFor(kit, this.deploymentIds(), workspaceId)
  }

  /**
   * 按保存时的规则校验草稿，返回应用时的资源顺序，不改动配置或会话。
   * @param kit - 套件标识符。
   * @param document - 暂存的完整套件。
   * @param request - 与套件列表相同的项目范围。
   * @returns 展开结果和缺失资源。
   * @throws RemoteError `scenario-kit/invalid` 或 `scenario-kit/unknown-workspace`。
   */
  @Remote('preview')
  async preview(kit: string, document: ScenarioKit, request: ScenarioKitListRequest): Promise<ScenarioKitPreview> {
    const { workspaceId } = request
    if (workspaceId !== undefined) this.requireWorkspace(workspaceId)
    const parsed = this.parseDocument(kit, document)
    const expansion = requireExpansion({ ...this.config.kits.get(), [kit]: parsed }, kit)
    return this.inspectExpansion(expansion, workspaceId)
  }

  /**
   * Create a kit or replace a stored one wholesale.
   * @param kit - the kit id, matching `KIT_ID`.
   * @param document - the kit document.
   * @param expectedRevision - the roster `revision` the caller read, when fencing.
   * @returns the stored row.
   * @throws RemoteError `scenario-kit/invalid`, `scenario-kit/read-only`, or `scenario-kit/conflict`.
   */
  @Remote('save')
  async save(kit: string, document: ScenarioKit, expectedRevision?: number): Promise<ScenarioKitRow> {
    const parsed = this.parseDocument(kit, document)
    await this.write(kit, [{ op: 'set', path: ['kits', kit], value: parsed }], expectedRevision)
    return this.rowFor(kit, this.deploymentIds(), undefined)
  }

  /**
   * Delete one user kit and clear every private project default that names it.
   * @param kit - the kit id.
   * @throws RemoteError `scenario-kit/not-found`, `scenario-kit/read-only`, `scenario-kit/in-use`, or `scenario-kit/conflict`.
   */
  @Remote('deleteKit')
  async deleteKit(kit: string): Promise<void> {
    this.requireKit(kit)
    if (this.deploymentIds().has(kit)) throw readOnly(kit, `scenario kit "${kit}" comes from this deployment's composition`)
    const children = Object.entries(this.config.kits.get()).flatMap(([id, document]) => parentsOf(document).includes(kit) ? [id] : [])
    if (children.length > 0) {
      throw new RemoteError('scenario-kit/in-use', `scenario kit "${kit}" is referenced by ${children.join(', ')}`, { kit, children })
    }
    const defaults = Object.entries(this.config.projectDefaults.get()).flatMap(([id, value]) => value === kit ? [id] : [])
    await this.write(kit, [
      { op: 'unset', path: ['kits', kit] },
      ...defaults.map(id => ({ op: 'unset' as const, path: ['projectDefaults', id] })),
    ], undefined)
  }

  /**
   * Set or clear a project's default kit in one layer. A new top-level Session of the project starts with the default.
   * @param request - Workspace, kit or `null`, and layer.
   * @throws RemoteError `scenario-kit/unknown-workspace`, `scenario-kit/not-found`, or `scenario-kit/read-only`.
   */
  @Remote('setProjectDefault')
  async setProjectDefault(request: ScenarioKitProjectDefaultRequest): Promise<void> {
    const workspace = this.requireWorkspace(request.workspaceId)
    if (request.kit !== null) this.requireKit(request.kit)
    if (request.layer === 'shared') {
      const path = join(await findProjectRoot(workspace.path), ...SHARED_DEFAULT_PATH)
      if (request.kit === null) await rm(path, { force: true })
      else await writeSharedDefault(path, request.kit)
      this.selfCtx.emit('scenario-kit/changed')
      return
    }
    const key = String(request.workspaceId)
    await this.write(request.kit ?? key, request.kit === null
      ? [{ op: 'unset', path: ['projectDefaults', key] }]
      : [{ op: 'set', path: ['projectDefaults', key], value: request.kit }], undefined)
  }

  /**
   * Render kits as a YAML exchange document; each kit's ancestors are included so the document imports on its own.
   * @param kits - the kits to export; empty exports every kit.
   * @returns the YAML text.
   * @throws RemoteError `scenario-kit/not-found`.
   */
  @Remote('exportYaml')
  exportYaml(kits: readonly string[]): string {
    const stored = this.config.kits.get()
    const wanted = kits.length === 0 ? Object.keys(stored) : kits
    const out: Record<string, ScenarioKit> = {}
    for (const kit of wanted) {
      this.requireKit(kit)
      for (const id of requireExpansion(stored, kit).chain) out[id] = this.requireKit(id)
    }
    return exportKits(out)
  }

  /**
   * Store the kits of a YAML exchange document. A kit is skipped when its fields are invalid, its id belongs to a
   * deployment kit, it is already stored and `replace` is off, or its references cannot resolve. Imported kits
   * may name referents this deployment does not supply; the report lists them and such kits cannot be applied.
   * @param request - the document and the replace choice.
   * @returns the report.
   * @throws RemoteError `scenario-kit/invalid-import`, `scenario-kit/read-only`, or `scenario-kit/conflict`.
   */
  @Remote('importYaml')
  async importYaml(request: ScenarioKitImportRequest): Promise<ScenarioKitImportReport> {
    if (request.workspaceId !== undefined) this.requireWorkspace(request.workspaceId)
    let entries
    try {
      entries = parseKits(request.yaml)
    } catch (error) {
      throw new RemoteError('scenario-kit/invalid-import', `scenario-kits: the import is unusable: ${errorText(error)}`,
        { reason: errorText(error) }, { cause: error })
    }
    const stored = this.config.kits.get()
    const deployment = this.deploymentIds()
    const skipped: { kit: string; reason: string }[] = []
    const candidates = new Map<string, ScenarioKit>()
    for (const entry of entries) {
      if (!entry.ok) skipped.push({ kit: entry.kit, reason: entry.reason })
      else if (deployment.has(entry.kit)) skipped.push({ kit: entry.kit, reason: 'a deployment kit has this id' })
      else if (Object.hasOwn(stored, entry.kit) && request.replace !== true) skipped.push({ kit: entry.kit, reason: 'a kit with this id is stored' })
      else {
        const reason = documentViolation(entry.kit, entry.document, this.limits)
        if (reason === undefined) candidates.set(entry.kit, entry.document)
        else skipped.push({ kit: entry.kit, reason })
      }
    }
    // Drop the kit each violation names until the merged set is usable; a dropped parent drops its children next.
    while (candidates.size > 0) {
      const violation = kitsViolation({ ...stored, ...Object.fromEntries(candidates) }, this.limits)
      if (violation === undefined) break
      if (candidates.delete(violation.kit)) {
        skipped.push(violation)
        continue
      }
      // A stored kit broke, because a candidate replaced one of its ancestors: import nothing.
      for (const kit of candidates.keys()) skipped.push({ kit, reason: `stored kit "${violation.kit}" would become unusable: ${violation.reason}` })
      candidates.clear()
    }
    // 部分导入允许新增独立套件，但一次替换不能只写回部分原有套件。
    if (request.replace === true && skipped.some(entry => !deployment.has(entry.kit))
      && [...candidates.keys()].some(kit => Object.hasOwn(stored, kit))) {
      for (const kit of candidates.keys()) skipped.push({ kit, reason: 'another entry failed validation; no kits were replaced' })
      candidates.clear()
    }
    const imported = [...candidates.keys()]
    const [first] = imported
    if (first !== undefined) {
      await this.write(first, imported.map(kit => ({ op: 'set' as const, path: ['kits', kit], value: candidates.get(kit) })), undefined)
    }
    const resources = await this.libraryItems(this.config.kits.get(), request.workspaceId)
    const missing = (await Promise.all(imported.map(async (kit) => {
      const expansion = expandKit(this.config.kits.get(), kit)
      const referents = expansion === undefined ? [] : (await this.inspectExpansion(expansion, request.workspaceId, resources)).missing
      return referents.length === 0 ? [] : [{ kit, referents }]
    }))).flat()
    return { imported, skipped, missing }
  }

  /**
   * The kit one Session runs and the project default of its Workspace.
   * @param agent - the Session's live Agent, resolved from the wire identity.
   * @returns the state.
   */
  @Remote('sessionState')
  async sessionState(agent: Agent): Promise<ScenarioKitSessionState> {
    const record = this.projection.stateOf(agent.session)
    const workspaceId = await this.workspaceOf(agent.session)
    const projectDefault = workspaceId === undefined ? undefined : await this.projectDefaultOf(workspaceId)
    return {
      kit: record.kit,
      expansion: record.expansion,
      ...workspaceId === undefined ? {} : { workspaceId },
      ...projectDefault === undefined ? {} : { projectDefault },
    }
  }

  /**
   * Apply a kit to one Session, or clear it with `null`. The Session records the kit and its expansion; a blank
   * Session is composed under the kit's Agent preset; the kit's prompt templates are turned on in the Session and the
   * previous kit's templates are handed back to model matching; the Skill and MCP server lists replace the previous
   * kit's Session layer. A Session that has started keeps its Agent preset and its model is told which listed items
   * changed.
   * @param agent - the Session's live Agent, resolved from the wire identity.
   * @param kit - the kit id, or `null`.
   * @returns what was applied.
   * @throws RemoteError `scenario-kit/not-found`, or `scenario-kit/missing-referent` before anything is recorded.
   */
  @Remote('apply')
  apply(agent: Agent, kit: string | null): Promise<ScenarioKitApplyResult> {
    return this.enqueue(agent.session, () => this.applyNow(agent, kit))
  }

  private async applyNow(agent: Agent, kit: string | null): Promise<ScenarioKitApplyResult> {
    let expansion: ScenarioKitExpansion | null = null
    if (kit !== null) {
      this.requireKit(kit)
      expansion = requireExpansion(this.config.kits.get(), kit)
      const { missing } = await this.inspectExpansion(expansion, await this.workspaceOf(agent.session))
      if (missing.length > 0) {
        throw new RemoteError('scenario-kit/missing-referent',
          `scenario kit "${kit}" names ${missing.map(ref => `${ref.kind} "${ref.name}"`).join(', ')}, which this deployment does not supply`,
          { kit, missing })
      }
    }
    const session = agent.session
    const previous = this.projection.stateOf(session)
    const blank = this.isBlank(session)
    session.append('scenario-kit/applied', { kit, expansion })
    const agentPreset = await this.applyAgentPreset(agent, expansion)
    await this.applyTemplates(agent, previous.expansion, expansion)
    const notify = blank ? [] : listedRefs(previous.expansion, expansion)
    await this.selfCtx.get('capabilityLibrary')?.refreshSession(session, notify)
    return { kit, expansion, agentPreset }
  }

  private async applyAgentPreset(agent: Agent, expansion: ScenarioKitExpansion | null): Promise<ScenarioKitAgentPresetOutcome> {
    const id = expansion?.agentPreset
    const registry = this.selfCtx.get('agentPresets')
    if (id === undefined || registry === undefined) return 'none'
    if (registry.presetForSession(agent.session) === await this.suppliedPreset(id)) return 'unchanged'
    try {
      await registry.select(agent, id)
      return 'applied'
    } catch (error) {
      if (error instanceof RemoteError && error.code === 'agent-preset/locked') return 'locked'
      throw error
    }
  }

  /** The declared preset that `id` selects; without a `cordis` declaration the registry runs that id as `standard`. */
  private async suppliedPreset(id: string): Promise<string | undefined> {
    const declared = new Set((await this.selfCtx.get('agentPresets')?.list() ?? []).map(preset => preset.id))
    if (declared.has(id)) return id
    return id === 'cordis' && declared.has('standard') ? 'standard' : undefined
  }

  private async applyTemplates(agent: Agent, previous: ScenarioKitExpansion | null, next: ScenarioKitExpansion | null): Promise<void> {
    const store = this.selfCtx.get('promptPresets')
    if (store === undefined) return
    const stored = new Set(store.list().presets.map(row => row.promptPreset))
    const wanted = next?.promptTemplates ?? []
    for (const id of previous?.promptTemplates ?? []) {
      if (!wanted.includes(id) && stored.has(id)) await store.toggle(agent, id, 'auto')
    }
    for (const id of wanted) await store.toggle(agent, id, 'on')
  }

  /** Apply the project default kit to a new blank top-level Session that recorded no kit choice. */
  private async stampDefault(agent: Agent): Promise<void> {
    const session = agent.session
    if (session.header.origin === 'subagent' || (session.header.delegationDepth ?? 0) > 0) return
    if (this.projection.stateOf(session).chosen || !this.isBlank(session)) return
    const workspaceId = await this.workspaceOf(session)
    if (workspaceId === undefined) return
    const projectDefault = await this.projectDefaultOf(workspaceId)
    if (projectDefault === undefined) return
    if (!Object.hasOwn(this.config.kits.get(), projectDefault.kit)) {
      this.selfCtx.logger.warn(`scenario-kits: the ${projectDefault.layer} default kit "${projectDefault.kit}" of Workspace "${workspaceId}" is not stored`)
      return
    }
    await this.applyNow(agent, projectDefault.kit)
  }

  /** The capability-library layer of one Session: its own recorded kit, else its delegating parent's. */
  private capabilityLayer(session: Session): CapabilitySessionLayer | undefined {
    let expansion = this.projection.stateOf(session).expansion
    const parent = session.header.origin === 'subagent' && session.header.parentSession !== undefined
      ? this.selfCtx.sessions.get(session.header.parentSession)
      : undefined
    if (expansion === null && parent !== undefined) expansion = this.projection.stateOf(parent).expansion
    if (expansion === null) return undefined
    const { skills, mcp } = expansion
    const { alwaysOn } = this.config
    return {
      ...skills === undefined ? {} : { skills: sessionList(skills, alwaysOn.skills) },
      ...mcp === undefined ? {} : { mcp: sessionList(mcp, alwaysOn.mcp) },
    }
  }

  private async rowFor(
    kit: string, deployment: ReadonlySet<string>, workspaceId: WorkspaceId | undefined, resources?: readonly CapabilityItemView[],
  ): Promise<ScenarioKitRow> {
    const document = this.requireKit(kit)
    const expansion = expandKit(this.config.kits.get(), kit)
    return {
      kit,
      document,
      ...expansion === undefined
        ? { expansion: { chain: [kit], promptTemplates: [] }, missing: [] }
        : await this.inspectExpansion(expansion, workspaceId, resources),
      source: deployment.has(kit) ? 'deployment' : 'user',
    }
  }

  /**
   * The names an expansion refers to that this deployment does not supply. Skills and MCP servers of the project's own
   * files count as supplied when a Workspace is named; a service the deployment does not compose supplies nothing.
   */
  private async inspectExpansion(
    expansion: ScenarioKitExpansion, workspaceId: WorkspaceId | undefined, resources?: readonly CapabilityItemView[],
  ): Promise<ScenarioKitPreview> {
    const items = resources ?? await this.libraryItems([expansion], workspaceId)
    const missing: ScenarioKitReferent[] = []
    const untrusted: string[] = []
    const workspace = workspaceId === undefined ? undefined : this.selfCtx.get('workspaceRegistry')?.get(workspaceId)
    if (expansion.agentPreset !== undefined) {
      if (await this.suppliedPreset(expansion.agentPreset) === undefined) missing.push({ kind: 'agent-preset', name: expansion.agentPreset })
    }
    if (expansion.promptTemplates.length > 0) {
      const templates = new Set(this.selfCtx.get('promptPresets')?.list().presets.map(row => row.promptPreset) ?? [])
      for (const name of expansion.promptTemplates) if (!templates.has(name)) missing.push({ kind: 'prompt-template', name })
    }
    if (expansion.skills !== undefined) {
      const skills = new Set((await this.selfCtx.get('skills')?.list(workspace === undefined ? {} : { cwd: this.directoryOf(workspace) }) ?? []).map(skill => skill.name))
      // 项目文件技能可能只在预设的私有注册表中，管理视图另有按工作区的发现结果。
      for (const item of items) if (item.kind === 'skill') skills.add(item.name)
      for (const name of expansion.skills.items) if (!skills.has(name)) missing.push({ kind: 'skill', name })
    }
    if (expansion.mcp !== undefined) {
      const servers = new Set(this.selfCtx.get('mcpManager')?.list().map(server => server.name) ?? [])
      const library = this.selfCtx.get('capabilityLibrary')
      if (workspaceId !== undefined && library !== undefined) {
        try {
          for (const server of (await library.projectMcp({ workspaceId })).servers) {
            servers.add(server.name)
            if (server.trust !== 'trusted' && expansion.mcp.items.includes(server.name)) untrusted.push(server.name)
          }
        } catch (error) {
          // An unreadable `.dsh/mcp.json` supplies no server; the library reports the file itself.
          this.selfCtx.logger.debug(error)
        }
      }
      for (const name of expansion.mcp.items) if (!servers.has(name)) missing.push({ kind: 'mcp', name })
    }
    const disabled = items.filter((item) => {
      const list = item.kind === 'skill' ? expansion.skills : expansion.mcp
      return list?.items.includes(item.name) && (!item.effective || (item.globalSwitch === 'mcp-manager' && !item.globalEnabled))
    }).map(({ kind, name }) => ({ kind, name }))
    return { expansion, missing, ...untrusted.length ? { untrusted } : {}, ...disabled.length ? { disabled } : {} }
  }

  /** 一次列表、导入或审计操作共用一份可用资源快照。已关闭和不存在是两种不同的状态。 */
  private async libraryItems(
    kits: Readonly<Record<string, ScenarioKit>> | readonly ScenarioKitExpansion[], workspaceId: WorkspaceId | undefined,
  ): Promise<readonly CapabilityItemView[]> {
    const library = this.selfCtx.get('capabilityLibrary')
    if (!library) return []
    const values: readonly (ScenarioKit | ScenarioKitExpansion)[] = Object.values<ScenarioKit | ScenarioKitExpansion>(kits)
    if (!values.some(kit => kit.skills !== undefined || kit.mcp !== undefined)) return []
    try {
      const { items } = await library.list(workspaceId === undefined ? {} : { workspaceId })
      return items.filter(item => item.present)
    } catch (error) {
      this.selfCtx.logger.warn(`scenario-kits: could not read capability switches: ${errorText(error)}`)
      return []
    }
  }

  /** Log every stored kit that names a referent this deployment does not supply, once the composition is ready. */
  private async auditReferents(): Promise<void> {
    const kits = this.config.kits.get()
    const resources = await this.libraryItems(kits, undefined)
    for (const kit of Object.keys(kits)) {
      const expansion = expandKit(kits, kit)
      if (expansion === undefined) continue
      try {
        const { missing } = await this.inspectExpansion(expansion, undefined, resources)
        if (missing.length === 0) continue
        this.selfCtx.logger.warn(`scenario-kits: kit "${kit}" names ${missing.map(ref => `${ref.kind} "${ref.name}"`).join(', ')}, `
          + 'which this deployment does not supply; it cannot be applied until they exist')
      } catch (error) {
        this.selfCtx.logger.warn(`scenario-kits: the referents of kit "${kit}" were not checked: ${errorText(error)}`)
      }
    }
  }

  /** A project's default kit: the private layer, else the shared file. */
  private async projectDefaultOf(workspaceId: WorkspaceId): Promise<ScenarioKitProjectDefault | undefined> {
    const own = this.config.projectDefaults.get()[String(workspaceId)]
    if (own !== undefined) return { kit: own, layer: 'private' }
    const workspace = this.selfCtx.get('workspaceRegistry')?.get(workspaceId)
    if (workspace === undefined) return undefined
    const path = join(await findProjectRoot(this.directoryOf(workspace)), ...SHARED_DEFAULT_PATH)
    let text: string
    try {
      text = await readFile(path, 'utf8')
    } catch (error) {
      if (codeOf(error) === 'ENOENT') return undefined
      throw sharedDefaultError(path, errorText(error), error)
    }
    try {
      const value: unknown = JSON.parse(text)
      // The schema call validates the value; its parameter type names the accepted input.
      const parsed = sharedDefaultFile(value as { version: 1; default: string })
      return { kit: parsed.default, layer: 'shared' }
    } catch (error) {
      throw sharedDefaultError(path, errorText(error), error)
    }
  }

  /** The Workspace that contains a Session's working directory, as the capability library resolves it. */
  private async workspaceOf(session: Session): Promise<WorkspaceId | undefined> {
    return (await this.selfCtx.get('capabilityLibrary')?.effective(session))?.workspaceId
  }

  private isBlank(session: Session): boolean {
    const boundary = this.selfCtx.get('agents')?.turnBoundaryOf(session)
    return boundary === undefined || (boundary.openTurnStartSeq === null && boundary.lastTurn === 0)
  }

  /**
   * Run one kit change after every earlier one for the same Session.
   * @returns the work's settlement.
   */
  private enqueue<T>(session: Session, work: () => Promise<T>): Promise<T> {
    const key = String(session.id)
    const turn = (this.switches.get(key) ?? Promise.resolve()).then(work)
    const guard = turn.then(() => undefined, () => undefined)
    this.switches.set(key, guard)
    void guard.then(() => { if (this.switches.get(key) === guard) this.switches.delete(key) })
    return turn
  }

  /** Why the stored kits or private defaults are unusable, or undefined. */
  private storedViolation(): string | undefined {
    const kits = this.config.kits.get()
    const violation = kitsViolation(kits, this.limits)
    if (violation !== undefined) return `kit "${violation.kit}": ${violation.reason}`
    for (const [workspaceId, kit] of Object.entries(this.config.projectDefaults.get())) {
      if (!Object.hasOwn(kits, kit)) return `the default kit "${kit}" of Workspace "${workspaceId}" is not stored`
    }
    return undefined
  }

  private parseDocument(kit: string, document: ScenarioKit): ScenarioKit {
    let parsed: ScenarioKit
    try {
      parsed = ScenarioKitSchema(document)
    } catch (error) {
      throw invalid(kit, errorText(error))
    }
    const violation = kitsViolation({ ...this.config.kits.get(), [kit]: parsed }, this.limits)
    if (violation !== undefined) throw invalid(violation.kit === '' ? kit : violation.kit, violation.reason)
    return parsed
  }

  private requireKit(kit: string): ScenarioKit {
    const kits = this.config.kits.get()
    const document = kits[kit]
    if (document === undefined || !Object.hasOwn(kits, kit)) {
      throw new RemoteError('scenario-kit/not-found', `scenario kit "${kit}" is not stored`, { kit, available: Object.keys(this.config.kits.get()) })
    }
    return document
  }

  private requireWorkspace(workspaceId: WorkspaceId): { readonly path: string } {
    const workspace = this.selfCtx.get('workspaceRegistry')?.get(workspaceId)
    if (workspace === undefined) {
      throw new RemoteError('scenario-kit/unknown-workspace', `scenario-kits: no Workspace "${workspaceId}" is registered`, { workspaceId })
    }
    return { path: this.directoryOf(workspace) }
  }

  /** The main directory of a registered Workspace. */
  private directoryOf(workspace: Workspace): string {
    const registry = this.selfCtx.get('workspaceRegistry')
    if (registry === undefined) {
      throw new RemoteError('scenario-kit/unknown-workspace', `scenario-kits: no Workspace "${workspace.id}" is registered`, { workspaceId: workspace.id })
    }
    return registry.environments.mainDirectory(workspace.defaultEnvironmentId)
  }

  private descriptor(): SettingsDescriptor | undefined {
    return this.selfCtx.get('settings')?.describe().find(entry => entry.ns === this.entryId)
  }

  private revision(): number {
    return this.descriptor()?.revision ?? 0
  }

  /** Ids the bundles supply, read from the inherited layer because a write pins the whole map into the profile. */
  private deploymentIds(): ReadonlySet<string> {
    const base = this.descriptor()?.base as { kits?: Record<string, unknown> } | undefined
    return new Set(Object.keys(base?.kits ?? {}))
  }

  /** Persist one edit, classifying a stale-revision refusal and an outranking layer. */
  private async write(kit: string, ops: readonly SettingsPathOp[], expectedRevision: number | undefined): Promise<void> {
    const settings = this.selfCtx.get('settings')
    if (settings === undefined) throw readOnly(kit, 'this deployment composes no settings service, so scenario kits cannot be edited here')
    try {
      // 设置服务在写入队列内核对版本，避免并发删除使已校验的引用失效。
      await settings.mutate(this.entryId, ops, expectedRevision ?? this.revision())
    } catch (error) {
      if (error instanceof SettingsConflictError) {
        throw new RemoteError('scenario-kit/conflict', `scenario kit "${kit}" changed since it was read`,
          { kit, revision: this.revision() }, { cause: error })
      }
      // The editor refuses with a plain Error when a later layer sets this entry; the message is the only signal.
      if (error instanceof Error && OVERRIDDEN.test(error.message)) {
        throw readOnly(kit, 'scenario kits are set in the home patch ($DSH_HOME/cordis.patch.yml) or a --patch overlay; edit them there', error)
      }
      throw error
    }
  }
}

/** One kit list as a capability-library Session list. */
function sessionList(list: ScenarioKitList, keep: readonly string[]): CapabilitySessionList {
  return { mode: list.mode, items: list.items, keep }
}

/** Write the shared default-kit file through a temporary sibling and a rename, creating `.dsh/`. */
async function writeSharedDefault(path: string, kit: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${String(process.pid)}.${String(Date.now())}.tmp`
  await writeFile(temporary, `${JSON.stringify({ version: SHARED_DEFAULT_VERSION, default: kit }, null, 2)}\n`)
  try {
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}

/** The listed items of two expansions, for the model notice of a started Session. */
function listedRefs(previous: ScenarioKitExpansion | null, next: ScenarioKitExpansion | null): CapabilityRef[] {
  return [previous, next].flatMap(expansion => [
    ...(expansion?.skills?.items ?? []).map(name => ({ kind: 'skill' as const, name })),
    ...(expansion?.mcp?.items ?? []).map(name => ({ kind: 'mcp' as const, name })),
  ])
}

function requireExpansion(kits: Readonly<Record<string, ScenarioKit>>, kit: string): ScenarioKitExpansion {
  const expansion = expandKit(kits, kit)
  if (expansion === undefined) throw invalid(kit, 'its references or list modes cannot be resolved')
  return expansion
}

function invalid(kit: string, reason: string): RemoteError {
  return new RemoteError('scenario-kit/invalid', `scenario kit "${kit}" is unusable: ${reason}`, { kit, reason })
}

function readOnly(kit: string, message: string, cause?: unknown): RemoteError {
  return new RemoteError('scenario-kit/read-only', message, { kit }, cause === undefined ? undefined : { cause })
}

function sharedDefaultError(path: string, reason: string, cause: unknown): RemoteError {
  return new RemoteError('scenario-kit/invalid-shared-default', `scenario-kits: ${path} is invalid: ${reason}`, { path, reason }, { cause })
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function codeOf(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}
