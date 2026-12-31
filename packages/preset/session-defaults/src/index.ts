/**
 * 新会话的分层默认值（`ctx.sessionDefaults`）。
 *
 * 设置保存在本插件的配置里。服务在会话的 Agent 装配之前选出会话模式，在 Agent 发布时写入权限、模型和推理强度，
 * 并在会话开始第一轮之前让它继续跟随设置。会话模式、权限和模型仍由各自的服务负责校验和写入。
 * @see [Use this package](../README.md#use-this-package)
 * @module @deepseek-ai/dsh-session-defaults
 */
import { isAbsolute, relative, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { Context, Service } from '@deepseek-ai/cordis'
import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import { errorMessage } from '@deepseek-ai/dsh-error'
import type { LlmModelReasoningInfo } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { SettingsConflictError } from '@deepseek-ai/dsh-settings'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { realpathNormalize, type Workspace } from '@deepseek-ai/dsh-workspace'
// Type-only: the Loader's Fiber.entry and `loader/volatile-update` merges.
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { BoundedReads } from './bounded-reads.ts'
import { DEFAULT_ORDER, hasDefaults, orderProblem, planLayers, resolveDefaults, sameRoute, tidySettings } from './resolve.ts'
import type { PlannedLayers } from './resolve.ts'
import { ProviderDefaultsSchema, SessionDefaultsSchema } from './schema.ts'
import { sessionDefaultsProjectionDefinition, type BlankSessionState } from './session.ts'
import {
  followChoice, followModel, isGiven, ownRoute, unchanged, unchangedModel, type FollowedChoice, type FollowedModel, type ModelState,
} from './settle.ts'
import type {
  AppliedDefaults,
  DefaultsBaseline,
  DefaultsContext,
  ModelRoute,
  ProviderDefaults,
  ResolvedDefaults,
  ResolvedField,
  SessionDefaults,
  SessionDefaultsSaveRequest,
  SessionDefaultsSettings,
  SessionDefaultsView,
} from './types.ts'

export type * from './types.ts'
export { sessionDefaultsProjectionDefinition } from './session.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    sessionDefaults: SessionDefaultsService
  }
}

/** 保存在配置里的全部层，每一项都可以在运行中更新。 */
export interface Config {
  /** 层的次序，从最低到最高；六个层各出现一次。 */
  readonly order: Volatile<SessionDefaultsSettings['order']>
  /** 全部会话的值。 */
  readonly user: Volatile<SessionDefaults>
  /** 各工作区分组的值，以分组 id 为键。 */
  readonly groups: Volatile<Readonly<Record<string, SessionDefaults>>>
  /** 各工作区的值，以工作区 id 为键。 */
  readonly workspaces: Volatile<Readonly<Record<string, SessionDefaults>>>
  /** 各供应商和模型的值，以供应商 id 为键。 */
  readonly providers: Volatile<Readonly<Record<string, ProviderDefaults>>>
  /** 创建会话时等待模型目录的上限，单位毫秒；超过时先创建会话，模型稍后再应用。 */
  readonly catalogWaitMs: Volatile<number>
}

const NAMESPACE = 'session-defaults'

/** 配置编辑器拒绝写入时的说明；更高的配置层固定了这些值时没有专门的错误类型。 */
const OVERRIDDEN = /is overridden by a home patch or command-line overlay/

/** 一次解析共用的输入。 */
interface Situation {
  readonly settings: SessionDefaultsSettings
  readonly baseline: DefaultsBaseline
  readonly place: DefaultsContext
}

/** 一个模型的推理强度；`answered` 为 false 表示供应商还没有回答。 */
interface KnownReasoning {
  readonly answered: boolean
  readonly reasoning?: LlmModelReasoningInfo | undefined
}

/** 判断模式或权限是否仍是各层给出的值所需的内容。 */
interface LastChoice {
  readonly applied: AppliedDefaults
  /** 没有记录时视为未改动的值。 */
  readonly initial: string | null | undefined
}

/** 保存分层默认值，并把它们应用到还没有开始第一轮的顶层会话。 */
export default class SessionDefaultsService extends TypertRemoteService {
  static inject = ['agentDefaultModel', 'agentPresets', 'agents', 'llm', 'permissionPresets', 'sessionProjections', 'workspaceRegistry']

  // Inline schema call: the config catalog walks `static Config` statically.
  static Config = z.object({
    order: z.array(z.union(DEFAULT_ORDER.map(kind => z.const(kind)))).default([...DEFAULT_ORDER]).volatile(),
    user: SessionDefaultsSchema.default({}).volatile(),
    groups: z.dict(SessionDefaultsSchema).default({}).volatile(),
    workspaces: z.dict(SessionDefaultsSchema).default({}).volatile(),
    providers: z.dict(ProviderDefaultsSchema).default({}).volatile(),
    catalogWaitMs: z.number().step(1).min(0).max(60_000).default(100).volatile(),
  })

  /** 设置所属的 Loader 条目，也是写入时使用的名字。 */
  private readonly entryId: string
  /** 服务自己的上下文，不随调用者改变。 */
  private readonly selfCtx: Context
  /** 每个会话一个队列，写入按先后进行。 */
  private readonly queues = new Map<SessionId, Promise<void>>()
  /** 已经写进日志的说明；设置变化后清空，避免每次重新应用都重复。 */
  private readonly reported = new Set<string>()
  /** 模型是否在供应商的目录里。 */
  private readonly listed: BoundedReads<boolean>
  /** 模型可选的推理强度；模型没有时为 undefined。 */
  private readonly reasoning: BoundedReads<LlmModelReasoningInfo | undefined>
  private settings: SessionDefaultsSettings
  private projection!: ProjectionHandle<BlankSessionState | null>
  private refreshing = false
  private published = ''

  /**
   * @param ctx - 所属插件的上下文。
   * @param config - 解析后的配置。
   * @throws Error 层的次序不可用时。
   */
  constructor(ctx: Context, public config: Config) {
    super(ctx, 'sessionDefaults')
    this.selfCtx = ctx
    this.entryId = ctx.fiber.entry?.options.id ?? NAMESPACE
    this.settings = this.stored()
    const waitMs = (): number => config.catalogWaitMs.get()
    const arrived = (): void => { this.refresh() }
    this.listed = new BoundedReads(({ provider, model }) => ctx.llm.isModelInCatalog(provider, model), waitMs, arrived)
    this.reasoning = new BoundedReads(async ({ provider, model }) => {
      const { reasoning } = await ctx.llm.resolveModelInfo(provider, model)
      return reasoning
    }, waitMs, arrived)
    const problem = orderProblem(this.settings.order)
    if (problem !== undefined) {
      throw /* plain-error: plugin startup configuration invariant; callers do not branch on a code */ new Error(`session-defaults: ${problem}`)
    }
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.selfCtx
    this.projection = await ctx.sessionProjections.register(sessionDefaultsProjectionDefinition)
    // 各层由专门的界面编辑，不生成通用表单。
    ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
    ctx.on('loader/volatile-update', () => { this.reload() })
    const refresh = (): void => { this.refresh() }
    ctx.on('settings/document-updated', refresh)
    ctx.on('permission-presets/catalog-changed', refresh)
    const reread = (): void => {
      this.listed.invalidate()
      this.reasoning.invalidate()
      this.refresh()
    }
    ctx.on('llm/adapters-updated', reread)
    ctx.on('llm/models-updated', reread)
    ctx.effect(() => () => {
      this.listed.close()
      this.reasoning.close()
    })
    ctx.on('agent-preset/new-session', async ({ cwd, sessionId }, next) => await this.modeFor(cwd, sessionId) ?? next())
    // 创建流程等待监听者完成，因此第一轮不会早于默认值开始；只有迟迟不回答的模型目录例外，见 BoundedReads。
    ctx.on('agent/created', async ({ agent, source }) => {
      await this.follow(agent, source === 'startup')
      return undefined
    })
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'model/selection') return
      const agent = ctx.agents.get(session.id)
      if (agent !== undefined) void this.follow(agent)
    })
    this.published = this.fingerprint()
    for (const agent of ctx.agents.list()) void this.follow(agent)
  }

  /**
   * 读取设置页需要的全部 Host 数据。
   * @returns 当前设置、版本、基线值和分组。
   */
  @Remote('read')
  read(): Promise<SessionDefaultsView> {
    return Promise.resolve(this.view())
  }

  /**
   * 用编辑后的内容替换全部层。
   * @param request - 新的设置，以及编辑所依据的版本。
   * @returns 保存之后的内容。
   * @throws RemoteError `session-defaults/invalid`、`session-defaults/conflict` 或 `session-defaults/read-only`。
   */
  @Remote('save')
  async save(request: SessionDefaultsSaveRequest): Promise<SessionDefaultsView> {
    const reason = orderProblem(request.settings.order)
    if (reason !== undefined) throw new RemoteError('session-defaults/invalid', `session-defaults: ${reason}`, { reason })
    const service = this.selfCtx.get('settings')
    if (service === undefined) throw readOnly('this deployment composes no settings service')
    const next = tidySettings(request.settings)
    try {
      await service.mutate(this.entryId, [
        { op: 'set', path: ['order'], value: next.order },
        { op: 'set', path: ['user'], value: next.user },
        { op: 'set', path: ['groups'], value: next.groups },
        { op: 'set', path: ['workspaces'], value: next.workspaces },
        { op: 'set', path: ['providers'], value: next.providers },
      ], request.expectedRevision)
    } catch (error) {
      if (error instanceof SettingsConflictError) {
        throw new RemoteError('session-defaults/conflict', 'session-defaults: the settings changed since they were read',
          { revision: this.revision() }, { cause: error })
      }
      if (error instanceof Error && OVERRIDDEN.test(error.message)) {
        throw readOnly('the settings are set in the home patch ($DSH_HOME/cordis.patch.yml) or a --patch overlay; edit them there', error)
      }
      throw error
    }
    return this.view()
  }

  private view(): SessionDefaultsView {
    return {
      settings: this.settings,
      revision: this.revision(),
      writable: this.selfCtx.get('settings') !== undefined,
      baseline: this.baseline(),
      groups: this.selfCtx.get('workspaceGroups')?.list() ?? [],
    }
  }

  private revision(): number {
    return this.selfCtx.get('settings')?.describe().find(entry => entry.ns === this.entryId)?.revision ?? 0
  }

  private stored(): SessionDefaultsSettings {
    const { order, user, groups, workspaces, providers } = this.config
    return { order: order.get(), user: user.get(), groups: groups.get(), workspaces: workspaces.get(), providers: providers.get() }
  }

  /** 换用配置里的新内容；手工编辑写坏了次序时继续使用之前的设置。 */
  private reload(): void {
    const next = this.stored()
    const problem = orderProblem(next.order)
    if (problem !== undefined) {
      this.selfCtx.logger.error(`session-defaults: the stored settings are unusable, keeping the previous ones: ${problem}`)
      return
    }
    this.settings = next
    this.reported.clear()
    this.refresh()
  }

  /** 部署和现有设置给出的值。 */
  private baseline(): DefaultsBaseline {
    const { agentDefaultModel, agentPresets, permissionPresets } = this.selfCtx
    const { provider, model, reasoningEffort } = agentDefaultModel.currentSelection()
    const agentPreset = agentPresets.defaultId
    return {
      ...agentPreset === undefined ? {} : { agentPreset },
      permission: permissionPresets.defaultPreset,
      model: { provider, model },
      ...reasoningEffort === undefined ? {} : { reasoningEffort },
    }
  }

  /** 用来判断设置页的内容有没有变化。 */
  private fingerprint(): string {
    return JSON.stringify([this.settings, this.baseline(), this.selfCtx.get('workspaceGroups')?.list()])
  }

  /**
   * 设置、基线值或分组可能变了，稍后重新应用到空白会话。
   * 触发它的事件可能来自正在读取设置的调用，所以推迟到当前调用之后，并合并同一批通知。
   */
  private refresh(): void {
    if (this.refreshing) return
    this.refreshing = true
    queueMicrotask(() => {
      this.refreshing = false
      const ctx = this.selfCtx
      if (!ctx.fiber.isReady) return
      for (const agent of ctx.agents.list()) void this.follow(agent)
      const next = this.fingerprint()
      if (next === this.published) return
      this.published = next
      ctx.emit('session-defaults/changed')
    })
  }

  /**
   * 排队让一个会话跟随各层。失败只写日志，不影响会话的创建。
   * @param agent - 会话的 Agent。
   * @param fresh - 会话刚刚创建；这时与各层不同的模式来自创建请求。
   */
  private follow(agent: Agent, fresh = false): Promise<void> {
    const id = agent.session.id
    const turn = (this.queues.get(id) ?? Promise.resolve())
      .then(() => this.settle(agent, fresh))
      .catch((error: unknown) => { this.report(`could not apply the defaults to session ${id}: ${errorMessage(error)}`) })
      .then(() => { if (this.queues.get(id) === turn) this.queues.delete(id) })
    this.queues.set(id, turn)
    return turn
  }

  private async settle(agent: Agent, fresh: boolean): Promise<void> {
    const { session } = agent
    const state = this.blankState(agent)
    if (state === undefined) return
    const settings = this.settings
    if (state.applied === null && !hasDefaults(settings)) return
    const situation: Situation = { settings, baseline: this.baseline(), place: await this.placeOf(session.header.cwd, session.id) }
    const applied = state.applied ?? {}
    const current = agent.model.current()
    const { baseline } = situation
    const { model, resolved } = await this.modelFor(situation, { current, recorded: state.modelRecorded, applied, baseline })
    const mode = await this.followMode(agent, resolved.agentPreset, { applied, initial: fresh ? undefined : baseline.agentPreset })

    // 上面的等待期间会话可能已经开始第一轮，或者用户换了模型；后者会再次触发应用。
    const latest = this.blankState(agent)
    if (latest === undefined || !isDeepStrictEqual(agent.model.current(), current)) return
    const permission = this.followPermission(agent, resolved.permission, { applied, initial: latest.initialPermission })
    if (model.write !== undefined) agent.model.select(model.write)
    const startText = resolved.startText?.value
    const next: AppliedDefaults = {
      ...mode.applied === undefined ? {} : { agentPreset: mode.applied },
      ...permission.applied === undefined ? {} : { permission: permission.applied },
      ...model.applied,
      ...startText === undefined || startText === '' ? {} : { startText },
    }
    if (!isDeepStrictEqual(next, applied)) session.append('session-defaults/applied', next)
  }

  /** 会话还能应用默认值时返回它的状态：顶层会话，仍在运行，并且没有开始第一轮。 */
  private blankState(agent: Agent): BlankSessionState | undefined {
    const { session } = agent
    if (session.header.origin === 'subagent' || agent.status !== 'idle' || this.selfCtx.agents.get(session.id) !== agent) return undefined
    return this.projection.stateOf(session) ?? undefined
  }

  /** 会话所在的工作区和它的分组。刚创建的会话还没有登记到工作区，按目录查找。 */
  private async placeOf(cwd: string | undefined, sessionId?: SessionId): Promise<DefaultsContext> {
    const registry = this.selfCtx.workspaceRegistry
    const workspace = (sessionId === undefined ? undefined : registry.resolveBySession(sessionId)) ?? await this.workspaceAt(cwd)
    if (workspace === undefined) return {}
    const group = this.selfCtx.get('workspaceGroups')?.list().find(({ workspaceIds }) => workspaceIds.includes(workspace.id))
    return { workspaceId: workspace.id, ...group === undefined ? {} : { groupId: group.id } }
  }

  /** 主目录包含该目录的工作区；有多个时取最深的一个。 */
  private async workspaceAt(cwd: string | undefined): Promise<Workspace | undefined> {
    if (cwd === undefined) return undefined
    // 目录可能还没有创建，这时按请求中的写法比较。
    const directory = await realpathNormalize(cwd).catch(() => cwd)
    const { workspaceRegistry } = this.selfCtx
    return workspaceRegistry.list()
      .map(workspace => ({ workspace, path: workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId) }))
      .filter(({ path }) => contains(path, directory))
      .sort((left, right) => right.path.length - left.path.length)[0]?.workspace
  }

  /** 为没有指定模式的新会话选出模式；各层没有给出时为 undefined。 */
  private async modeFor(cwd: string, sessionId: SessionId | undefined): Promise<string | undefined> {
    const settings = this.settings
    if (!hasDefaults(settings)) return undefined
    const baseline = this.baseline()
    const agent = sessionId === undefined ? undefined : this.selfCtx.agents.get(sessionId)
    const state = agent === undefined ? undefined : this.blankState(agent)
    const route = agent === undefined || state === undefined
      ? undefined
      : ownRoute({ current: agent.model.current(), recorded: state.modelRecorded, applied: state.applied ?? {}, baseline })
    const place = await this.placeOf(cwd, sessionId)
    const { layers } = await this.plan({ settings, baseline, place }, route, undefined)
    const { agentPreset } = resolveDefaults(layers)
    return isGiven(agentPreset) ? agentPreset?.value : undefined
  }

  /**
   * 排出会话的层；各层给出的模型不可用时，按会话当前的模型重新排。
   * `answered` 为 false 表示目录还没有回答，这个模型是否可用尚不清楚。
   */
  private async plan(
    { settings, baseline, place }: Situation, own: ModelRoute | undefined, current: ModelRoute | undefined,
  ): Promise<Required<PlannedLayers> & { readonly answered: boolean }> {
    const fallback = own ?? current ?? baseline.model
    const planned = planLayers(settings, baseline, own === undefined ? place : { ...place, route: own })
    if (sameRoute(planned.route, fallback)) return { ...planned, answered: true }
    const listed = await this.modelListed(planned.route)
    if (listed === true) return { ...planned, answered: true }
    return { ...planLayers(settings, baseline, { ...place, route: fallback }), answered: listed !== undefined }
  }

  /** 模型是否可用；目录还没有回答时为 undefined。 */
  private async modelListed(route: ModelRoute): Promise<boolean | undefined> {
    const { provider, model } = route
    const reading = await this.listed.read(route)
    if (reading === undefined) {
      this.reportWaiting(provider)
      return undefined
    }
    if ('error' in reading) {
      this.report(`the models of provider "${provider}" could not be read: ${errorMessage(reading.error)}`)
      return false
    }
    if (!reading.value) this.report(`model "${model}" of provider "${provider}" is not available`)
    return reading.value
  }

  private async modelFor(
    situation: Situation, state: ModelState,
  ): Promise<{ readonly model: FollowedModel; readonly resolved: ResolvedDefaults }> {
    const { layers, route, answered } = await this.plan(situation, ownRoute(state), state.current)
    const resolved = resolveDefaults(layers)
    const { model, reasoningEffort } = resolved
    const effortGiven = isGiven(reasoningEffort)
    const known: KnownReasoning = answered && (effortGiven || state.recorded) ? await this.reasoningOf(route) : { answered }
    // 目录回答之后会再次应用；在那之前，模型和推理强度保持原样。
    if (!known.answered) return { resolved, model: unchangedModel(state.applied) }
    const { reasoning } = known
    const effort = reasoningEffort?.value
    const supported = !effortGiven || (reasoning?.efforts.some(({ id }) => id === effort) ?? false)
    if (!supported) this.report(`model "${route.model}" of provider "${route.provider}" does not offer reasoning effort "${String(effort)}"`)
    return {
      resolved,
      model: followModel(state, {
        route,
        routeGiven: isGiven(model) && model !== undefined && sameRoute(model.value, route),
        effort: supported ? effort : undefined,
        effortGiven: effortGiven && supported,
        defaultEffort: reasoning?.defaultEffort,
      }),
    }
  }

  private async reasoningOf(route: ModelRoute): Promise<KnownReasoning> {
    const reading = await this.reasoning.read(route)
    if (reading === undefined) {
      this.reportWaiting(route.provider)
      return { answered: false }
    }
    if ('value' in reading) return { answered: true, reasoning: reading.value }
    this.report(`the reasoning efforts of model "${route.model}" could not be read: ${errorMessage(reading.error)}`)
    return { answered: true }
  }

  private reportWaiting(provider: string): void {
    this.report(`the models of provider "${provider}" are still being read; sessions keep their model until they arrive`)
  }

  private async followMode(agent: Agent, field: ResolvedField<string> | undefined, last: LastChoice): Promise<FollowedChoice> {
    const { agentPresets } = this.selfCtx
    const previous = last.applied.agentPreset
    const given = isGiven(field)
    if (field === undefined || (!given && previous === undefined)) return unchanged(previous)
    try {
      const { id, broken } = await agentPresets.resolve(field.value)
      if (broken !== undefined) throw /* plain-error: caught below and logged; callers do not branch on a code */ new Error(broken)
      const current = agentPresets.presetForSession(agent.session)
      const followed = followChoice({ target: id, given, current, previous, initial: last.initial })
      if (followed.write !== undefined && this.blankState(agent) !== undefined) await agentPresets.select(agent, followed.write)
      return followed
    } catch (error) {
      this.report(`session mode "${field.value}" is not available: ${errorMessage(error)}`)
      return unchanged(previous)
    }
  }

  private followPermission(agent: Agent, field: ResolvedField<string> | undefined, last: LastChoice): FollowedChoice {
    const { permissionPresets } = this.selfCtx
    const previous = last.applied.permission
    const followed = followChoice({
      target: field?.value, given: isGiven(field), current: permissionPresets.current(agent.session), previous, initial: last.initial,
    })
    if (followed.write === undefined) return followed
    try {
      permissionPresets.set(agent.session, followed.write)
      return followed
    } catch (error) {
      this.report(`permission "${followed.write}" is not available: ${errorMessage(error)}`)
      return unchanged(previous)
    }
  }

  /** 写一条警告；设置没有变化时同样的内容只写一次。 */
  private report(message: string): void {
    if (this.reported.has(message)) return
    this.reported.add(message)
    this.selfCtx.logger.warn(`session-defaults: ${message}`)
  }
}

function readOnly(reason: string, cause?: unknown): RemoteError<'session-defaults/read-only'> {
  return new RemoteError('session-defaults/read-only', `session-defaults: ${reason}`, { reason }, { cause })
}

function contains(root: string, path: string): boolean {
  const between = relative(root, path)
  return !isAbsolute(between) && between.split(sep)[0] !== '..'
}
