/**
 * 新会话的分层默认值（`ctx.sessionDefaults`）。
 *
 * 设置保存在本插件的配置里。服务在会话的 Agent 装配之前选出会话模式，在 Agent 发布时写入权限、模型和推理强度，
 * 记录默认的场景套件，并在会话开始第一轮之前让它继续跟随设置。会话模式、权限、模型和套件仍由各自的服务负责校验和写入。
 * 提示词预设由 prompt-presets 随时向本服务读取，因此在会话开始之后仍然跟随模型和设置。
 * @see [Use this package](../README.md#use-this-package)
 * @module @deepseek-ai/dsh-session-defaults
 */
import { isDeepStrictEqual } from 'node:util'
import { Context, Service } from '@deepseek-ai/cordis'
import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-capability-library'
import { errorMessage } from '@deepseek-ai/dsh-error'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type {} from '@deepseek-ai/dsh-prompt-presets'
import type { DefaultKitDriver, ScenarioKitApplyResult } from '@deepseek-ai/dsh-scenario-kits'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-settings'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-workspace'
// Type-only: the Loader's Fiber.entry and `loader/volatile-update` merges.
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { KitLink, type KitDraft } from './kit-link.ts'
import { placeIn, placeOf } from './place.ts'
import { planPromptPresets } from './prompt-preset-plan.ts'
import { DefaultsPlanner, type Situation } from './planner.ts'
import { previewSession } from './preview.ts'
import {
  capabilityOrder, DEFAULT_ORDER, layersUsing, orderProblem, resolveDefaults, valuesAt, withoutTarget, withValuesAt, type DefaultsTarget,
} from './resolve.ts'
import { ProviderDefaultsSchema, SessionDefaultsSchema } from './schema.ts'
import { followMode, followPermission } from './session-values.ts'
import { sessionDefaultsProjectionDefinition, type BlankSessionState } from './session.ts'
import { isGiven, ownRoute } from './settle.ts'
import { StoredSettings } from './stored-settings.ts'
import { templatesOf, TemplateSource } from './template-source.ts'
import type {
  AppliedDefaults,
  ChosenKit,
  DefaultsBaseline,
  DefaultsContext,
  EditableScope,
  KitDefaults,
  ProviderDefaults,
  SessionDefaults,
  SessionDefaultsPreview,
  SessionDefaultsPreviewRequest,
  SessionDefaultsSaveRequest,
  SessionDefaultsSettings,
  SessionDefaultsView,
  SkippedDefault,
} from './types.ts'

export type * from './types.ts'
export type {} from './session.ts'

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

  private readonly stored: StoredSettings
  /** 服务自己的上下文，不随调用者改变。 */
  private readonly selfCtx: Context
  /** 每个会话一个队列，写入按先后进行。 */
  private readonly queues = new Map<SessionId, Promise<void>>()
  /** 已经写进日志的说明；设置变化后清空，避免每次重新应用都重复。 */
  private readonly reported = new Set<string>()
  /** 技能和 MCP 服务器的开关在会话算出自己的集合之后又变过的会话。 */
  private readonly staleCapabilities = new WeakSet<Session>()
  private readonly kits = new KitLink((message) => { this.report(message) })
  private readonly planner: DefaultsPlanner
  private readonly templates: TemplateSource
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
    this.stored = new StoredSettings(ctx, config, ctx.fiber.entry?.options.id ?? NAMESPACE)
    this.planner = new DefaultsPlanner(ctx, this.kits, () => config.catalogWaitMs.get(), () => { this.refreshPreview() })
    this.templates = new TemplateSource(
      session => this.kits.recordOf(session),
      session => this.projection.stateOf(session) !== null,
      async (session) => { await ctx.get('promptPresets')?.refreshSession(session) },
    )
    const problem = orderProblem(this.stored.current.order)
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
    ctx.on('settings/document-updated', () => { this.refresh() })
    ctx.on('permission-presets/catalog-changed', () => { this.refreshPreview() })
    ctx.on('prompt-preset/changed', () => { this.refreshPreview() })
    ctx.on('capability-library/changed', () => { this.refreshCapabilities() })
    ctx.on('scenario-kit/changed', () => { this.refreshKits() })
    const reread = (): void => {
      this.planner.invalidate()
      this.refreshPreview()
    }
    ctx.on('llm/adapters-updated', reread)
    ctx.on('llm/models-updated', reread)
    ctx.effect(() => () => { this.planner.close() })
    ctx.inject(['scenarioKits'], (child) => {
      child.effect(() => this.kits.connect(child.scenarioKits.driveDefaults(this.kitDriver())))
      this.refreshKits()
    })
    ctx.inject(['promptPresets'], (child) => {
      child.effect(() => child.promptPresets.registerDefaultsSource(this.templates.read))
      this.refresh()
    })
    ctx.inject(['capabilityLibrary'], (child) => {
      child.effect(() => child.capabilityLibrary.registerLayerOrder(() => capabilityOrder(this.stored.current.order)))
      this.refreshCapabilities()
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
   * @returns 当前设置、版本、基线值、套件和分组。
   */
  @Remote('read')
  read(): Promise<SessionDefaultsView> {
    return this.view()
  }

  /**
   * 用编辑后的内容替换全部层。scenario-kits 保存的各工作区的本机默认套件随之移入这里。
   * @param request - 新的设置，以及编辑所依据的版本。
   * @returns 保存之后的内容。
   * @throws RemoteError `session-defaults/invalid`、`session-defaults/conflict` 或 `session-defaults/read-only`。
   */
  @Remote('save')
  async save(request: SessionDefaultsSaveRequest): Promise<SessionDefaultsView> {
    checkOrder(request.settings)
    await this.write(request.settings, request.expectedRevision)
    return this.view()
  }

  /**
   * 得出一个新会话的完整结果，不写入任何会话或设置。请求中的草稿代替已保存的内容，按保存时的规则校验。
   * 供应商没有及时回答时，结果中的模型暂时保持原样；得到回答后会发出 `session-defaults/changed`。
   * @param request - 新会话的位置、用户自己选的模型和套件，以及草稿，包括技能和 MCP 服务器的开关。
   * @returns 会话得到的值和每个值的来源、冲突、生效的套件、提示词预设，以及全部技能和 MCP 服务器。
   * @throws RemoteError `session-defaults/invalid`、`session-defaults/unknown-workspace`、`scenario-kit/invalid`、
   *   `capability-library/invalid-shared-layer`、`capability-library/unknown-group`、`capability-library/unknown-workspace`
   *   或 `capability-library/invalid-name`。
   */
  @Remote('preview')
  async preview(request: SessionDefaultsPreviewRequest): Promise<SessionDefaultsPreview> {
    const { selfCtx: ctx, planner, kits } = this
    const { workspaceId, kit, settings, draftKit, draftPromptPreset } = request
    if (settings !== undefined) checkOrder(settings)
    if (workspaceId !== undefined && ctx.workspaceRegistry.get(workspaceId) === undefined) {
      throw new RemoteError('session-defaults/unknown-workspace', `session-defaults: no Workspace has id "${workspaceId}"`, { workspaceId })
    }
    const { data, place } = await this.situationAt(workspaceId === undefined ? {} : placeIn(ctx, workspaceId), {
      settings: settings && kits.asSaved(settings), kit: draftKit,
    })
    return previewSession({ ctx, planner, kits }, {
      data,
      place: kit === undefined ? place : { ...place, kit: kit ?? '' },
      draftPromptPreset: draftPromptPreset?.id,
    }, request)
  }

  private async write(settings: SessionDefaultsSettings, expectedRevision = this.stored.revision): Promise<void> {
    await this.stored.write(settings, expectedRevision)
    await this.kits.releasePrivateDefaults()
  }

  private async view(): Promise<SessionDefaultsView> {
    const { selfCtx: ctx } = this
    const shared = await Promise.all(ctx.workspaceRegistry.list().map(async ({ id }) => [id, await this.kits.sharedDefault(id)] as const))
    return {
      settings: this.layers(),
      revision: this.stored.revision,
      writable: this.stored.writable,
      baseline: this.baseline(),
      kits: this.kitDefaults(),
      sharedKits: Object.fromEntries(shared.flatMap(([id, kit]) => kit === undefined ? [] : [[id, kit]])),
      groups: ctx.get('workspaceGroups')?.list() ?? [],
    }
  }

  /** 每个已保存套件给新会话的值。 */
  private kitDefaults(): Readonly<Record<string, KitDefaults>> {
    return Object.fromEntries(Object.entries(this.kits.expansions())
      .map(([id, { chain: _chain, skills: _skills, mcp: _mcp, ...values }]) => [id, values]))
  }

  /** 全部层，包括 scenario-kits 仍然保存着的本机默认套件。 */
  private layers(): SessionDefaultsSettings {
    return this.kits.withPrivateDefaults(this.stored.current)
  }

  /** 换用配置里的新内容；手工编辑写坏了次序时继续使用之前的设置。 */
  private reload(): void {
    const problem = this.stored.reload()
    if (problem !== undefined) {
      this.selfCtx.logger.error(`session-defaults: the stored settings are unusable, keeping the previous ones: ${problem}`)
      return
    }
    this.reported.clear()
    this.refresh()
    void this.selfCtx.get('capabilityLibrary')?.refreshLayers()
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
    return JSON.stringify([this.layers(), this.baseline(), this.kitDefaults(), this.selfCtx.get('workspaceGroups')?.list()])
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

  /** 变化的内容只影响预览，不在 {@link fingerprint} 里，所以总是通知使用者。 */
  private refreshPreview(): void {
    this.published = ''
    this.refresh()
  }

  /** 技能和 MCP 服务器的开关、分组或它们的次序变了，空白会话重新计算自己的集合。 */
  private refreshCapabilities(): void {
    for (const { session } of this.selfCtx.agents.list()) this.staleCapabilities.add(session)
    this.refreshPreview()
  }

  /** 套件或项目文件变了。 */
  private refreshKits(): void {
    this.reported.clear()
    this.refreshPreview()
  }

  /** 接手默认套件：工作区的本机默认套件保存在这里，用户在会话里换套件之后让会话跟上。 */
  private kitDriver(): DefaultKitDriver {
    return {
      change: (agent, work) => this.changeKit(agent, work),
      workspaceKit: workspaceId => this.layers().workspaces[workspaceId]?.kit,
      setWorkspaceKit: async (workspaceId, kit) => {
        const settings = this.layers()
        const scope: EditableScope = { kind: 'workspace', workspaceId }
        const { kit: _previous, ...values } = valuesAt(settings, scope)
        await this.write(withValuesAt(settings, scope, { ...values, ...kit === null ? {} : { kit } }))
      },
      forgetKit: kit => this.forgetKit(kit),
    }
  }

  /** 套件已经删除；清除失败时，指向它的层在解析时跳过，所以只写日志。 */
  private async forgetKit(kit: string): Promise<void> {
    const settings = this.layers()
    const target: DefaultsTarget = { kind: 'kit', id: kit }
    const uses = layersUsing(settings, target)
    if (uses.length === 0) return
    try {
      await this.write(uses.reduce((next, { scope }) => withoutTarget(next, scope, target), settings))
    } catch (error) {
      this.report(`the defaults that name the deleted kit "${kit}" could not be cleared: ${errorMessage(error)}`)
    }
  }

  private changeKit(agent: Agent, work: () => Promise<ScenarioKitApplyResult>): Promise<ScenarioKitApplyResult> {
    return this.enqueue(agent.session.id, async () => {
      try {
        const result = await work()
        this.adoptKitValues(agent, result)
        return result
      } finally {
        await this.settle(agent, false)
      }
    })
  }

  /** 记下用户选择的套件写入的值，使会话在取消或更换套件之后回到各层给出的值。 */
  private adoptKitValues(agent: Agent, result: ScenarioKitApplyResult): void {
    const { session } = agent
    const state = this.blankState(agent)
    if (state === undefined) return
    const { agentPresets, permissionPresets } = this.selfCtx
    const agentPreset = fromKit(result.agentPreset) ? agentPresets.presetForSession(session) : null
    const selection = agent.model.current()
    const applied = state.applied ?? {}
    const next: AppliedDefaults = {
      ...applied,
      ...agentPreset === null ? {} : { agentPreset },
      ...fromKit(result.permission) ? { permission: permissionPresets.current(session) } : {},
      ...selection === undefined ? {} : appliedModel(selection, result),
    }
    if (!isDeepStrictEqual(next, applied)) session.append('session-defaults/applied', next)
  }

  /**
   * 排队让一个会话跟随各层。
   * @param agent - 会话的 Agent。
   * @param fresh - 会话刚刚创建；这时与各层不同的模式来自创建请求。
   */
  private follow(agent: Agent, fresh = false): Promise<void> {
    return this.enqueue(agent.session.id, () => this.settle(agent, fresh))
  }

  /** 在同一会话之前的工作全部结束之后运行。 */
  private enqueue<T>(id: SessionId, work: () => Promise<T>): Promise<T> {
    const turn = (this.queues.get(id) ?? Promise.resolve()).then(work)
    const guard = turn.then(() => undefined, () => undefined)
    this.queues.set(id, guard)
    void guard.then(() => { if (this.queues.get(id) === guard) this.queues.delete(id) })
    return turn
  }

  /** 让会话跟随各层。失败只写日志，不影响会话的创建。 */
  private async settle(agent: Agent, fresh: boolean): Promise<void> {
    const { session } = agent
    try {
      if (this.blankState(agent) === undefined) await this.followStarted(agent)
      else await this.followBlank(agent, fresh)
    } catch (error) {
      this.report(`could not apply the defaults to session ${session.id}: ${errorMessage(error)}`)
      await this.templates.giveUp(session)
    }
  }

  /** 已经开始的会话只有提示词预设继续跟随各层。 */
  private async followStarted(agent: Agent): Promise<void> {
    const { session } = agent
    if (session.header.origin === 'subagent' || this.selfCtx.agents.get(session.id) !== agent) return
    const situation = await this.situationOf(session)
    const { unusableKits } = await this.planner.usable(situation, agent.model.current())
    await this.templates.place(agent, { situation, unusableKits })
  }

  private async followBlank(agent: Agent, fresh: boolean): Promise<void> {
    const { selfCtx: ctx } = this
    const { session } = agent
    const situation = await this.situationOf(session)
    const { baseline } = situation.data
    const state = this.blankState(agent)
    const applied = state?.applied ?? {}
    const current = agent.model.current()
    const plan = await this.planner.model(situation, { current, recorded: state?.modelRecorded ?? false, applied, baseline })
    const { model, resolved, route, kit, unusableKits } = plan
    const last = { applied, initial: fresh ? undefined : baseline.agentPreset }
    const mode = await followMode(ctx, agent, resolved.agentPreset, last, () => this.blankState(agent) !== undefined)
    this.reportSkipped([...plan.skipped, mode.skipped])

    // 上面的等待期间会话可能已经开始第一轮，或者用户换了模型；后者会再次触发应用。
    const latest = this.blankState(agent)
    if (latest === undefined) return this.followStarted(agent)
    if (!isDeepStrictEqual(agent.model.current(), current)) return
    const permission = followPermission(ctx, agent, resolved.permission, { applied, initial: latest.initialPermission })
    this.reportSkipped([permission.skipped])
    if (model.write !== undefined) agent.model.select(model.write)
    const startText = resolved.startText?.value
    const next: AppliedDefaults = {
      ...mode.applied === undefined ? {} : { agentPreset: mode.applied },
      ...permission.applied === undefined ? {} : { permission: permission.applied },
      ...model.applied,
      ...startText === undefined || startText === '' ? {} : { startText },
    }
    if (!isDeepStrictEqual(next, applied)) session.append('session-defaults/applied', next)
    this.reportSkipped(planPromptPresets(ctx, resolved, route)?.skipped ?? [])
    await this.templates.place(agent, { situation, unusableKits, blank: { route, templates: templatesOf(resolved) } })
    await this.followCapabilities(agent, kit)
  }

  /** 记录各层选出的套件，并让空白会话的技能和 MCP 服务器跟随各层；会话在计算期间开始了第一轮时保持原来的集合。 */
  private async followCapabilities(agent: Agent, kit: ChosenKit | undefined): Promise<void> {
    const { session } = agent
    // 先取走标记：在这之后的变化会重新标记，并再次排队。
    const stale = this.staleCapabilities.delete(session)
    try {
      if (await this.kits.recordDefault(agent, kit) || !stale) return
      await this.selfCtx.get('capabilityLibrary')?.refreshSession(session, [], () => this.blankState(agent) !== undefined)
    } catch (error) {
      if (stale) this.staleCapabilities.add(session)
      throw error
    }
  }

  /** 会话的位置，以及用户在会话里自己选的套件；该套件使用应用时的内容。 */
  private async situationOf(session: Session, cwd = session.header.cwd): Promise<Situation> {
    const { kit, expansion, chosen } = this.kits.recordOf(session)
    const situation = await this.situationAt(await placeOf(this.selfCtx, cwd, session.id))
    if (!chosen) return situation
    const { data, place } = situation
    if (kit === null || expansion === null) return { data, place: { ...place, kit: '' } }
    return { data: { ...data, kits: { ...data.kits, [kit]: expansion } }, place: { ...place, kit }, appliedKit: kit }
  }

  private async situationAt(
    place: DefaultsContext, drafts: { readonly settings?: SessionDefaultsSettings | undefined; readonly kit?: KitDraft | undefined } = {},
  ): Promise<Situation> {
    const { workspaceId } = place
    const shared = workspaceId === undefined ? undefined : await this.kits.sharedDefault(workspaceId)
    return {
      place,
      data: {
        settings: drafts.settings ?? this.layers(),
        baseline: this.baseline(),
        kits: this.kits.expansions(drafts.kit),
        sharedKits: workspaceId === undefined || shared === undefined ? {} : { [workspaceId]: shared },
      },
    }
  }

  /** 会话还能应用默认值时返回它的状态：顶层会话，仍在运行，并且没有开始第一轮。 */
  private blankState(agent: Agent): BlankSessionState | undefined {
    const { session } = agent
    if (session.header.origin === 'subagent' || agent.status !== 'idle' || this.selfCtx.agents.get(session.id) !== agent) return undefined
    return this.projection.stateOf(session) ?? undefined
  }

  /** 为没有指定模式的新会话选出模式；各层没有给出时为 undefined。 */
  private async modeFor(cwd: string, sessionId: SessionId | undefined): Promise<string | undefined> {
    const agent = sessionId === undefined ? undefined : this.selfCtx.agents.get(sessionId)
    const situation = agent === undefined
      ? await this.situationAt(await placeOf(this.selfCtx, cwd, sessionId))
      : await this.situationOf(agent.session, cwd)
    const state = agent === undefined ? undefined : this.blankState(agent)
    const route = agent === undefined || state === undefined ? undefined : ownRoute({
      current: agent.model.current(), recorded: state.modelRecorded, applied: state.applied ?? {}, baseline: situation.data.baseline,
    })
    const { layers, skipped } = await this.planner.plan(situation, route, undefined)
    this.reportSkipped(skipped)
    const { agentPreset } = resolveDefaults(layers)
    return isGiven(agentPreset) ? agentPreset?.value : undefined
  }

  private reportSkipped(skipped: readonly (SkippedDefault | undefined)[]): void {
    for (const entry of skipped) if (entry !== undefined) this.report(entry.message)
  }

  /** 写一条警告；设置没有变化时同样的内容只写一次。 */
  private report(message: string): void {
    if (this.reported.has(message)) return
    this.reported.add(message)
    this.selfCtx.logger.warn(`session-defaults: ${message}`)
  }
}

function checkOrder({ order }: SessionDefaultsSettings): void {
  const reason = orderProblem(order)
  if (reason !== undefined) throw new RemoteError('session-defaults/invalid', `session-defaults: ${reason}`, { reason })
}

/** 套件的一项值现在就是会话的值。 */
function fromKit(outcome: ScenarioKitApplyResult['agentPreset' | 'permission' | 'model' | 'reasoningEffort']): boolean {
  return outcome === 'applied' || outcome === 'unchanged'
}

function appliedModel(
  { provider, model, reasoningEffort }: Readonly<ModelSelection>, result: ScenarioKitApplyResult,
): Pick<AppliedDefaults, 'model' | 'reasoningEffort'> {
  return {
    ...fromKit(result.model) ? { model: { provider, model } } : {},
    ...fromKit(result.reasoningEffort) && reasoningEffort !== undefined
      ? { reasoningEffort: { provider, model, effort: reasoningEffort } }
      : {},
  }
}
