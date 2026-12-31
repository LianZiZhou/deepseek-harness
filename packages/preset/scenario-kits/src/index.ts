/**
 * Scenario kits (`ctx.scenarioKits`): named bundles of an Agent preset, ordered prompt templates, and Skill and MCP
 * server lists that a Session starts with, chosen per Session and defaulted per project.
 *
 * A kit owns no capability of its own. Applying one records the kit and its expansion in the Session log, then hands
 * each part to the service that owns it: the Agent preset to `ctx.agentPresets` and the permission and model to theirs
 * (blank Sessions only), the prompt templates to `ctx.promptPresets` as additions to the matched ones, and the Skill and
 * MCP server lists to `ctx.capabilityLibrary` as a Session layer above the project overrides.
 *
 * 新会话的默认套件可以交给另一个插件决定，见 {@link ScenarioKitStore.driveDefaults}。
 * @see [Use this package](../README.md#use-this-package)
 * @module @deepseek-ai/dsh-scenario-kits
 */

import { isDeepStrictEqual } from 'node:util'
import { Context, Service } from '@deepseek-ai/cordis'
import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type { CapabilityItemView, CapabilityRef, CapabilitySessionLayer, CapabilitySessionList } from '@deepseek-ai/dsh-capability-library'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
// Type-only: declaration-merges the optional services this package reads through `ctx.get`.
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type { PromptTemplateDefaults } from '@deepseek-ai/dsh-prompt-presets'
import type {} from '@deepseek-ai/dsh-mcp-manager'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-cmdline'
// Type-only: the Loader's Fiber.entry and `loader/volatile-update` merges.
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type { DefaultKitDriver, DrivenKits } from './driver.ts'
import { errorText } from './errors.ts'
import { expandKit } from './expand.ts'
import { planImport } from './importing.ts'
import { readSharedDefault, workspaceDirectory, writeSharedDefault } from './project-default.ts'
import { KitReferents } from './referents.ts'
import { ScenarioKitSchema, type KitLimits } from './schema.ts'
import { writeFields } from './session-fields.ts'
import { scenarioKitProjectionDefinition } from './session.ts'
import { StoredKits } from './stored-kits.ts'
import { exportKits, parseKits, type ParsedKit } from './yaml.ts'
import type {
  ScenarioKit,
  ScenarioKitApplyResult,
  ScenarioKitExpansion,
  ScenarioKitImportReport,
  ScenarioKitImportRequest,
  ScenarioKitList,
  ScenarioKitListRequest,
  ScenarioKitPreview,
  ScenarioKitProjectDefault,
  ScenarioKitProjectDefaultRequest,
  ScenarioKitRoster,
  ScenarioKitRow,
  ScenarioKitSessionState,
  ScenarioKitState,
} from './types.ts'

export type * from './driver.ts'
export type * from './types.ts'
export { expandKit } from './expand.ts'
export { SHARED_DEFAULT_PATH, SHARED_DEFAULT_VERSION } from './project-default.ts'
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
  /** Most characters a kit's start text holds. */
  maxStartTextLength: number
  /** Longest wait for a provider's model catalog when a kit's model is checked, in milliseconds. */
  catalogWaitMs: number
}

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
    maxStartTextLength: z.natural().default(16_384),
    catalogWaitMs: z.number().step(1).min(0).max(60_000).default(100),
  })

  private readonly limits: KitLimits
  private readonly kits: StoredKits
  private readonly referents: KitReferents
  /** The service's own untraced context, for reads that must resolve through this fiber. */
  private readonly selfCtx: Context
  /** One queue of kit changes per Session. */
  private readonly switches = new Map<string, Promise<unknown>>()
  /** Reads each Session's recorded kit; assigned before the service starts. */
  private projection!: ProjectionHandle<ScenarioKitState>
  /** 决定默认套件的插件；没有时本包为新会话应用项目的默认套件。 */
  private driver: DefaultKitDriver | undefined

  /**
   * @param ctx - the owning plugin context.
   * @param config - resolved configuration.
   * @throws Error when a stored kit is unusable or a project default names an absent kit.
   */
  constructor(ctx: Context, public config: Config) {
    super(ctx, 'scenarioKits')
    this.selfCtx = ctx
    this.limits = { maxKits: config.maxKits, maxItems: config.maxItems, maxStartTextLength: config.maxStartTextLength }
    this.kits = new StoredKits(ctx, config, ctx.fiber.entry?.options.id ?? SETTINGS_NAMESPACE, this.limits)
    this.referents = new KitReferents(ctx, config.catalogWaitMs)
    const problem = this.kits.violation()
    if (problem !== undefined) {
      throw /* plain-error: plugin startup configuration invariant; callers do not branch on a code */ new Error(`scenario-kits: ${problem}`)
    }
    // This package renders its own editor, so the settings page must not also generate a raw form.
    ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
    ctx.on('loader/volatile-update', () => {
      // A hand-edited patch is committed before this listener runs; report it as loudly as a running store can.
      const violation = this.kits.violation()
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
    this.selfCtx.inject(['promptPresets'], (child) => {
      child.effect(() => child.promptPresets.registerDefaultsSource(session => this.templatesOf(session)))
    })
  }

  /**
   * 由另一个插件决定新会话的默认套件。登记期间本包不再为新会话应用项目的默认套件，也不向会话提供模板；
   * 会话的模式、权限、模型和模板都由驱动方写入。各工作区在本机的默认套件改由驱动方保存。
   * @param driver - 驱动方提供的操作。
   * @returns 驱动方使用的操作；调用其中的 `dispose` 收回控制。
   * @throws Error 已经有驱动方时。
   */
  driveDefaults(driver: DefaultKitDriver): DrivenKits {
    if (this.driver !== undefined) {
      throw /* plain-error: composition invariant; callers do not branch on a code */ new Error('scenario-kits: another plugin already drives the default kits')
    }
    this.driver = driver
    return {
      dispose: () => { if (this.driver === driver) this.driver = undefined },
      expansions: draft => this.kits.expandAll(draft),
      inspect: (expansion, workspaceId, resources) => this.referents.inspect(expansion, workspaceId, resources),
      blocking: (expansion, workspaceId) => this.referents.blocking(expansion, workspaceId),
      recordOf: (session) => {
        const { kit, expansion, chosen, templateToggles } = this.projection.stateOf(session)
        return { kit, chosen, expansion: templateToggles && expansion !== null ? { ...expansion, promptTemplates: [] } : expansion }
      },
      recordDefault: (agent, kit, options) => this.enqueue(agent.session, () => this.recordDefault(agent, kit, options.withoutPermission)),
      sharedDefault: async (workspaceId) => {
        const directory = workspaceDirectory(this.selfCtx, workspaceId)
        return directory === undefined ? undefined : readSharedDefault(directory)
      },
      privateDefaults: () => this.kits.projectDefaults,
      suppliedDefaults: () => this.kits.suppliedDefaults(),
      clearPrivateDefaults: () => this.kits.clearProjectDefaults(),
      capabilityLayer: expansion => this.layerOf(expansion),
    }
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
    const kits = this.kits.all
    const deployment = this.kits.deploymentIds()
    const { revision } = this.kits
    const resources = await this.referents.libraryItems(Object.values(kits), workspaceId)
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
    return this.rowFor(kit, this.kits.deploymentIds(), workspaceId)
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
    return this.referents.inspect(this.kits.expandDraft(kit, document), workspaceId)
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
    await this.kits.save(kit, document, expectedRevision)
    return this.rowFor(kit, this.kits.deploymentIds(), undefined)
  }

  /**
   * Delete one user kit and clear every private default that names it, including those a defaults driver stores.
   * @param kit - the kit id.
   * @throws RemoteError `scenario-kit/not-found`, `scenario-kit/read-only`, `scenario-kit/in-use`, or `scenario-kit/conflict`.
   */
  @Remote('deleteKit')
  async deleteKit(kit: string): Promise<void> {
    await this.kits.delete(kit)
    await this.driver?.forgetKit(kit)
  }

  /**
   * Set or clear a project's default kit in one layer. A new top-level Session of the project starts with the default.
   * @param request - Workspace, kit or `null`, and layer.
   * @throws RemoteError `scenario-kit/unknown-workspace`, `scenario-kit/not-found`, or `scenario-kit/read-only`.
   */
  @Remote('setProjectDefault')
  async setProjectDefault(request: ScenarioKitProjectDefaultRequest): Promise<void> {
    const { workspaceId, kit, layer } = request
    const directory = this.requireWorkspace(workspaceId)
    if (kit !== null) this.kits.require(kit)
    if (layer === 'shared') {
      await writeSharedDefault(directory, kit)
      this.selfCtx.emit('scenario-kit/changed')
      return
    }
    if (this.driver === undefined) await this.kits.setProjectDefault(String(workspaceId), kit)
    else await this.driver.setWorkspaceKit(workspaceId, kit)
  }

  /**
   * Render kits as a YAML exchange document; each kit's ancestors are included so the document imports on its own.
   * @param kits - the kits to export; empty exports every kit.
   * @returns the YAML text.
   * @throws RemoteError `scenario-kit/not-found`.
   */
  @Remote('exportYaml')
  exportYaml(kits: readonly string[]): string {
    const wanted = kits.length === 0 ? Object.keys(this.kits.all) : kits
    const out: Record<string, ScenarioKit> = {}
    for (const kit of wanted) {
      for (const id of this.kits.expand(kit).chain) out[id] = this.kits.require(id)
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
    let entries: readonly ParsedKit[]
    try {
      entries = parseKits(request.yaml)
    } catch (error) {
      throw new RemoteError('scenario-kit/invalid-import', `scenario-kits: the import is unusable: ${errorText(error)}`,
        { reason: errorText(error) }, { cause: error })
    }
    const { accepted, skipped } = planImport(entries, {
      stored: this.kits.all, deployment: this.kits.deploymentIds(), limits: this.limits, replace: request.replace === true,
    })
    await this.kits.saveAll(accepted)
    const imported = [...accepted.keys()]
    const resources = await this.referents.libraryItems(Object.values(this.kits.all), request.workspaceId)
    const missing = (await Promise.all(imported.map(async (kit) => {
      const expansion = expandKit(this.kits.all, kit)
      const referents = expansion === undefined ? [] : (await this.referents.inspect(expansion, request.workspaceId, resources)).missing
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
      chosen: record.chosen,
      ...workspaceId === undefined ? {} : { workspaceId },
      ...projectDefault === undefined ? {} : { projectDefault },
    }
  }

  /**
   * Apply a kit to one Session, or clear it with `null`. The Session records the kit and its expansion; a blank
   * Session is composed under the kit's Agent preset and takes its permission, model, and reasoning effort; the kit's
   * prompt templates replace the previous kit's beside the matched ones; the Skill and MCP server lists replace the
   * previous kit's Session layer. A Session that has started keeps its Agent
   * preset, permission, model, and effort, and its model is told which listed items changed. A model or effort the
   * provider does not offer is skipped and reported in the result.
   * @param agent - the Session's live Agent, resolved from the wire identity.
   * @param kit - the kit id, or `null`.
   * @returns what was applied.
   * @throws RemoteError `scenario-kit/not-found`, or `scenario-kit/missing-referent` before anything is recorded.
   */
  @Remote('apply')
  apply(agent: Agent, kit: string | null): Promise<ScenarioKitApplyResult> {
    const work = (): Promise<ScenarioKitApplyResult> =>
      this.enqueue(agent.session, () => this.applyNow(agent, kit, kit === null ? null : this.kits.expand(kit), 'user'))
    return this.driver === undefined ? work() : this.driver.change(agent, work)
  }

  private async applyNow(
    agent: Agent, kit: string | null, expansion: ScenarioKitExpansion | null, origin: 'user' | 'default',
  ): Promise<ScenarioKitApplyResult> {
    const session = agent.session
    if (kit !== null && expansion !== null) {
      const missing = await this.referents.blocking(expansion, await this.workspaceOf(session))
      if (missing.length > 0) {
        throw new RemoteError('scenario-kit/missing-referent',
          `scenario kit "${kit}" names ${missing.map(ref => `${ref.kind} "${ref.name}"`).join(', ')}, which this deployment does not supply`,
          { kit, missing })
      }
    }
    const previous = this.projection.stateOf(session)
    const blank = this.isBlank(session)
    session.append('scenario-kit/applied', { kit, expansion, origin })
    const writer = { ctx: this.selfCtx, referents: this.referents, isBlank: (target: Agent) => this.isBlank(target.session) }
    const fields = await writeFields(writer, agent, expansion)
    await this.dropTemplateToggles(agent, previous)
    // 有驱动方时，它在这次操作之后按各层重新解析模板。
    if (this.driver === undefined) await this.selfCtx.get('promptPresets')?.refreshSession(session)
    const notify = blank ? [] : listedRefs(previous.expansion, expansion)
    await this.selfCtx.get('capabilityLibrary')?.refreshSession(session, notify)
    return { kit, expansion, ...fields }
  }

  /** 较早的版本把套件的模板记录为手动打开的模板；换套件时移除上一个套件留下的这些开关。 */
  private async dropTemplateToggles(agent: Agent, { templateToggles, expansion }: ScenarioKitState): Promise<void> {
    const store = this.selfCtx.get('promptPresets')
    if (!templateToggles || expansion === null || store === undefined) return
    const stored = new Set(store.list().presets.map(row => row.promptPreset))
    for (const id of expansion.promptTemplates) if (stored.has(id)) await store.toggle(agent, id, 'auto')
  }

  /** 会话记录的套件添加的模板。模板由驱动方提供，或者已经由较早的版本记录为手动打开的模板时，没有需要添加的。 */
  private templatesOf(session: Session): PromptTemplateDefaults | undefined {
    const { expansion, templateToggles } = this.projection.stateOf(session)
    if (this.driver !== undefined || expansion === null || templateToggles) return undefined
    return { mode: 'append', templates: expansion.promptTemplates }
  }

  /** Apply the project default kit to a new blank top-level Session that recorded no kit. */
  private async stampDefault(agent: Agent): Promise<void> {
    const session = agent.session
    if (this.driver !== undefined || session.header.origin === 'subagent' || (session.header.delegationDepth ?? 0) > 0) return
    const { kit: recorded, chosen } = this.projection.stateOf(session)
    if (recorded !== null || chosen || !this.isBlank(session)) return
    const workspaceId = await this.workspaceOf(session)
    if (workspaceId === undefined) return
    const projectDefault = await this.projectDefaultOf(workspaceId)
    if (projectDefault === undefined) return
    const { kit, layer } = projectDefault
    if (!this.kits.has(kit)) {
      this.selfCtx.logger.warn(`scenario-kits: the ${layer} default kit "${kit}" of Workspace "${workspaceId}" is not stored`)
      return
    }
    const expansion = this.kits.expand(kit)
    await this.applyNow(agent, kit, layer === 'shared' ? withoutPermission(expansion) : expansion, 'default')
  }

  /** 为空白会话记录驱动方选出的默认套件；用户已经选过、会话已经开始或记录没有变化时不写入，返回 false。 */
  private async recordDefault(agent: Agent, kit: string | null, dropPermission: boolean): Promise<boolean> {
    const { session } = agent
    const previous = this.projection.stateOf(session)
    if (previous.chosen || !this.isBlank(session)) return false
    const stored = kit === null ? null : this.kits.expand(kit)
    const expansion = stored !== null && dropPermission ? withoutPermission(stored) : stored
    if (previous.kit === kit && isDeepStrictEqual(previous.expansion, expansion)) return false
    session.append('scenario-kit/applied', { kit, expansion, origin: 'default' })
    await this.selfCtx.get('capabilityLibrary')?.refreshSession(session, [])
    return true
  }

  /** The capability-library layer of one Session: its own recorded kit, else its delegating parent's. */
  private capabilityLayer(session: Session): CapabilitySessionLayer | undefined {
    let expansion = this.projection.stateOf(session).expansion
    const parent = session.header.origin === 'subagent' && session.header.parentSession !== undefined
      ? this.selfCtx.sessions.get(session.header.parentSession)
      : undefined
    if (expansion === null && parent !== undefined) expansion = this.projection.stateOf(parent).expansion
    return expansion === null ? undefined : this.layerOf(expansion)
  }

  private layerOf({ skills, mcp }: ScenarioKitExpansion): CapabilitySessionLayer {
    const { alwaysOn } = this.config
    return {
      ...skills === undefined ? {} : { skills: sessionList(skills, alwaysOn.skills) },
      ...mcp === undefined ? {} : { mcp: sessionList(mcp, alwaysOn.mcp) },
    }
  }

  private async rowFor(
    kit: string, deployment: ReadonlySet<string>, workspaceId: WorkspaceId | undefined, resources?: readonly CapabilityItemView[],
  ): Promise<ScenarioKitRow> {
    const document = this.kits.require(kit)
    const expansion = expandKit(this.kits.all, kit)
    return {
      kit,
      document,
      ...expansion === undefined
        ? { expansion: { chain: [kit], promptTemplates: [] }, missing: [] }
        : await this.referents.inspect(expansion, workspaceId, resources),
      source: deployment.has(kit) ? 'deployment' : 'user',
    }
  }

  /** Log every stored kit that names a referent this deployment does not supply, once the composition is ready. */
  private async auditReferents(): Promise<void> {
    const kits = this.kits.all
    const resources = await this.referents.libraryItems(Object.values(kits), undefined)
    for (const kit of Object.keys(kits)) {
      const expansion = expandKit(kits, kit)
      if (expansion === undefined) continue
      try {
        const { missing } = await this.referents.inspect(expansion, undefined, resources)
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
    const own = this.driver === undefined ? this.kits.projectDefaults[String(workspaceId)] : this.driver.workspaceKit(workspaceId)
    if (own === '') return undefined
    if (own !== undefined) return { kit: own, layer: 'private' }
    const directory = workspaceDirectory(this.selfCtx, workspaceId)
    const shared = directory === undefined ? undefined : await readSharedDefault(directory)
    return shared === undefined ? undefined : { kit: shared, layer: 'shared' }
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

  /** The main directory of a registered Workspace. */
  private requireWorkspace(workspaceId: WorkspaceId): string {
    const directory = workspaceDirectory(this.selfCtx, workspaceId)
    if (directory === undefined) {
      throw new RemoteError('scenario-kit/unknown-workspace', `scenario-kits: no Workspace "${workspaceId}" is registered`, { workspaceId })
    }
    return directory
  }
}

/** One kit list as a capability-library Session list. */
function sessionList(list: ScenarioKitList, keep: readonly string[]): CapabilitySessionList {
  return { mode: list.mode, items: list.items, keep }
}

/** The listed items of two expansions, for the model notice of a started Session. */
function listedRefs(previous: ScenarioKitExpansion | null, next: ScenarioKitExpansion | null): CapabilityRef[] {
  return [previous, next].flatMap(expansion => [
    ...(expansion?.skills?.items ?? []).map(name => ({ kind: 'skill' as const, name })),
    ...(expansion?.mcp?.items ?? []).map(name => ({ kind: 'mcp' as const, name })),
  ])
}

/** 仓库里的文件不能放宽权限，所以只由项目文件选中的套件不提供权限。 */
function withoutPermission({ permission: _permission, ...expansion }: ScenarioKitExpansion): ScenarioKitExpansion {
  return expansion
}
