/**
 * Prompt presets, also called prompt templates: the user's own ordered
 * transforms over the system prompt a session assembles. Several templates can
 * apply to one session at once, chosen by the session's model and by hand, and
 * the choice can change at any point in the session.
 *
 * The transform is registered as the prompt registry's single final override
 * ({@link SystemPrompt.finalize}), which runs after the assembly waterfall,
 * after a `complete: true` section has been restored, and after runtime-context
 * suppression. That is what makes a user's choice decisive rather than
 * dependent on which plugin registered a listener last: nothing the registry
 * admits can change the prompt after this package has.
 *
 * Which templates a session runs is read from its durable `promptTemplates`
 * projection on every assembly, never from a cached per-agent value, so a
 * resumed or forked session rebuilds the same override with no seeding code.
 * @module @deepseek-ai/dsh-prompt-presets
 */

import { createHash } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import type { Volatile } from '@deepseek-ai/cordis'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import z from '@deepseek-ai/schemastery'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { assembleContextFor, type Agent } from '@deepseek-ai/dsh-agent'
import type { SystemMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import { renderPrompt, renderPromptSection } from '@deepseek-ai/dsh-system-prompt'
import type { AssembleContext, AssembledSection, PromptAssembly, PromptDraft, PromptVariableSpan } from '@deepseek-ai/dsh-system-prompt'
import { SettingsConflictError } from '@deepseek-ai/dsh-settings'
import type { SettingsDescriptor, SettingsPathOp } from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-session-projection'
import { brandString } from '@deepseek-ai/dsh-brand'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { CommandDefinitionId, CommandResult } from '@deepseek-ai/dsh-commands/types'
// Type-only: declaration-merges the optional `ctx.commands` child.
import type {} from '@deepseek-ai/dsh-commands'
// Type-only: the Loader's Fiber.entry and `loader/volatile-update` merges.
import type {} from '@deepseek-ai/cordis-plugin-loader'
// Type-only: declaration-merges the optional `ctx.modelCatalog` service and its update event.
import type {} from '@deepseek-ai/dsh-model-catalog-models-dev'
import { applyTemplates, errorText } from './rules.ts'
import type { ActiveTemplate, StackObserver } from './rules.ts'
import {
  explainTemplateStack,
  resolveTemplateStack,
  selectorNeedsCatalog,
  templateSelectors,
  type AutoSelectModelRoute,
  type TemplateModelFacts,
} from './auto-select.ts'
import { DefaultsSources, type PromptTemplateDefaultsSource } from './defaults-sources.ts'
import type {
  PromptPreset,
  PromptPresetScope,
  PromptRule,
  PromptTemplateDefaults,
  PromptTemplateStack,
  PromptTemplateStackExplanation,
  PromptTemplateToggleState,
  PromptTemplateToggles,
} from './types.ts'
import {
  PRESET_ID,
  PromptPresetSchema,
  presetViolation,
  validatePresetSettings,
} from './schema.ts'
import type { PresetLimits, PromptPresetSettings } from './schema.ts'
import { promptPresetProjectionDefinition, promptTemplatesProjectionDefinition } from './session.ts'
import {
  COMMAND_DESCRIPTION,
  COMMAND_DESCRIPTIONS,
  COMMAND_NAME,
  TERMINAL_COMMAND_TREES,
  completions,
  type TerminalCommandTrees,
} from './completion.ts'
import type {
  PromptPresetInput,
  PromptPresetLimits,
  PromptPresetPreview,
  PromptPresetPreviewSection,
  PromptPresetRoster,
  PromptPresetRow,
  PromptPresetStackItem,
  PromptPresetWarning,
} from './types.ts'

export * from './rules.ts'
export * from './auto-select.ts'
export * from './types.ts'
export type { PromptTemplateDefaultsSource } from './defaults-sources.ts'
export { PRESET_ID, PromptPresetSchema } from './schema.ts'
export { promptPresetProjectionDefinition, promptTemplatesProjectionDefinition } from './session.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    promptPresets: PromptPresetStore
  }
}

/**
 * A short, stable digest of one rendered prompt.
 * @param text - the prompt text.
 * @returns its digest, so a session retains no prompt text between steps.
 */
function digest(text: string): string {
  return createHash('sha256').update(text).digest('base64')
}

/**
 * The profile entry id this package is composed under in the shipped bundles.
 *
 * Stored presets are this entry's own Config, and a form write names the entry
 * it edits; the running instance reads its real id from its Loader entry and
 * falls back to this one only when it was mounted without a Loader.
 */
export const SETTINGS_NAMESPACE = 'prompt-presets'

/** The config editor's refusal when a home patch or overlay outranks the profile. */
const OVERRIDDEN = /is overridden by a home patch or command-line overlay/

/** Sections that state a rule the executor enforces, not prose a user may drop. */
const PROTECTED_SECTIONS = ['tools:ptc-only', 'tool:structured_output']

/**
 * Deployment configuration for the prompt-preset roster.
 *
 * Every field is required and defaulted by {@link PromptPresetStore.Config}, so
 * the resolved entry is the one place a default is decided and no read below
 * restates one.
 */
export interface Config {
  /**
   * Every stored preset, keyed by id. Volatile: an edit from the settings page
   * lands in the profile patch and reaches this reference without a remount,
   * so a session's next step renders under it.
   */
  presets: Volatile<Record<string, PromptPreset>>
  /** Preset stamped into blank sessions; `''` means none. Volatile, as above. */
  default: Volatile<string>
  /** Sections a `replace` keeps and a `remove` or `rewrite` may not target. */
  protectedSections: string[]
  /** Most presets one deployment stores. */
  maxPresets: number
  /** Most rules one preset carries. */
  maxRules: number
  /** Longest accepted regular-expression source. */
  maxPatternLength: number
  /** Largest accepted rule text, in UTF-8 bytes. */
  maxTextBytes: number
}

/** {@link PromptPresetStore.explainNewSession} 的输入。 */
export interface NewSessionTemplatesRequest {
  /** 会话的模型。 */
  readonly route: AutoSelectModelRoute | undefined
  /** 新会话默认值添加的模板。 */
  readonly defaults?: PromptTemplateDefaults | undefined
  /** 代替或补充已保存模板的草稿，以 id 为键。 */
  readonly drafts?: Readonly<Record<string, PromptPresetInput>> | undefined
}

/** Toggles of a session that turned nothing on or off by hand. */
const AUTOMATIC: PromptTemplateToggles = { on: [], off: [], only: false }

/**
 * Store of the user's prompt presets, and the prompt registry's final override.
 *
 * It owns one data set with create, read, update, delete, and selection; it
 * neither arbitrates providers nor executes work, so `Store` is the honest
 * role. The override it installs is global and unscoped: per-session behavior
 * comes from reading each assembly's own session, which covers agents created
 * before this plugin loaded and needs no per-agent bookkeeping.
 */
export default class PromptPresetStore extends TypertRemoteService {
  // `settings` is optional: without it presets still apply, they just cannot be edited here.
  static inject = ['systemPrompt', 'sessionProjections', 'sessions']

  // Inline schema call: the config catalog walks `static Config` statically.
  static Config = z.object({
    presets: z.dict(PromptPresetSchema).default({}).volatile(),
    default: z.string().default('').volatile(),
    protectedSections: z.array(z.string()).default(PROTECTED_SECTIONS),
    maxPresets: z.natural().default(64),
    maxRules: z.natural().default(32),
    maxPatternLength: z.natural().default(512),
    maxTextBytes: z.natural().default(16384),
  })

  /** Bounds and protections every stored preset is judged against. */
  private readonly limits: PresetLimits

  /** The Loader entry this instance's Config belongs to, and that writes name. */
  private readonly entryId: string

  /**
   * The service's own untraced context. Methods reached through the traceable
   * proxy see `this.ctx` rebound to the caller's context; the projection and
   * prompt reads below must resolve through this service's own fiber.
   */
  private readonly selfCtx: Context

  /** Apply-time warnings already logged, so one bad rule warns once per session. */
  private readonly warned = new Set<string>()

  /** One queue of stack changes per session, so a resolution and its log append stay paired. */
  private readonly switches = new Map<string, Promise<unknown>>()

  /**
   * Digests of the prompts this override produced for one session since its
   * last committed `system/message`, so the committed text can be checked
   * against what this package actually returned.
   */
  private readonly produced = new Map<string, Set<string>>()

  /** Sessions already reported as diverging, so one mismatch warns once. */
  private readonly diverged = new Set<string>()
  /** Sessions with a live Agent, which a roster or catalog change re-resolves, and that Agent. */
  private readonly liveSessions = new Map<Session, Agent>()

  /** 为会话添加模板的来源。 */
  private readonly defaultsSources = new DefaultsSources()

  /** Whether the missing model catalog was already reported. */
  private catalogWarned = false

  /** Reads each Session's template stack; assigned before the service starts. */
  private templatesProjection!: ProjectionHandle<PromptTemplateStack>

  constructor(ctx: Context, public config: Config) {
    super(ctx, 'promptPresets')
    this.selfCtx = ctx
    this.limits = {
      protectedSections: config.protectedSections,
      maxPatternLength: config.maxPatternLength,
      maxPresets: config.maxPresets,
      maxRules: config.maxRules,
      maxTextBytes: config.maxTextBytes,
    }
    // `options.id`, not `id`: the latter is qualified by the Include that owns
    // the row, while the settings forms and the profile patch name the row itself.
    this.entryId = ctx.fiber.entry?.options.id ?? SETTINGS_NAMESPACE
    // This package renders its own editor, so the settings page must not also
    // generate a raw form for the same two fields.
    ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
    ctx.on('loader/volatile-update', () => {
      this.audit()
      // Edited rule text reaches every live Session at its next step, frozen system prompt or not.
      for (const session of this.liveSessions.keys()) ctx.systemPrompt.invalidateSnapshot(session)
      // An edited match, order, or enabled flag can change which templates a live Session runs.
      this.resolveLive()
      ctx.emit('prompt-preset/changed')
    })
    // A refreshed catalog can change the vendor, family, or version a route resolves to.
    ctx.on('model-catalog/updated', () => { this.resolveLive() })
    this.audit()
    // The front-door-neutral control: every interactive surface that dispatches
    // the command registry — the Web composer and terminal front doors alike —
    // gets it without shipping its own picker. Not `/preset`: terminal front
    // doors already use that name for agent presets, and a registry command
    // would shadow theirs.
    ctx.inject(['commands'], (child) => {
      child.commands.register({
        definitionId: brandString<CommandDefinitionId>('@deepseek-ai/dsh-prompt-presets'),
        name: COMMAND_NAME,
        description: COMMAND_DESCRIPTION,
        input: { hint: '<preset> | off | auto | +<preset> -<preset>… | default <preset|off>' },
        handler: ({ agent, rawInput }) => this.command(agent, rawInput),
      })
    })
    // Tab completion of its arguments, where a terminal front door offers it.
    ctx.inject([TERMINAL_COMMAND_TREES], (child) => {
      const trees = child.get(TERMINAL_COMMAND_TREES) as TerminalCommandTrees
      child.effect(() => trees.register({
        root: COMMAND_NAME,
        descriptions: COMMAND_DESCRIPTIONS,
        children: path => completions(path, this.stored()),
      }))
    })

    ctx.systemPrompt.finalize((assembly, context) => this.finalize(assembly, context))

    ctx.on('agent/created', ({ agent }) => {
      this.liveSessions.set(agent.session, agent)
      this.stampInitial(agent)
    })
    ctx.on('agent/disposed', ({ agent }) => { this.liveSessions.delete(agent.session) })
    ctx.on('session/event', (session, event) => {
      if (event.type === 'system/message') {
        this.checkCommitted(session.id, event.data.message)
        return
      }
      if (event.type === 'model/selection') {
        this.followModel(session, event.data)
        return
      }
      if (event.type !== 'prompt-preset/selected' && event.type !== 'prompt-preset/active') return
      // A switched stack renders at the next step even while the system prompt is frozen.
      ctx.systemPrompt.invalidateSnapshot(session)
      const active = event.type === 'prompt-preset/active'
        ? event.data.active
        : event.data.promptPreset === null || event.data.promptPreset === '' ? [] : [event.data.promptPreset]
      ctx.emit('prompt-preset/selected', session.id, active[0] ?? null)
      ctx.emit('prompt-preset/active', session.id, active)
    })
  }

  protected async [Service.init](): Promise<void> {
    // Read by clients that show one template; the registration lives as long as this service's fiber.
    await this.selfCtx.sessionProjections.register(promptPresetProjectionDefinition)
    this.templatesProjection = await this.selfCtx.sessionProjections.register(promptTemplatesProjectionDefinition)
  }

  /**
   * 登记一个为会话添加模板的来源。已有会话在模型、模板或 {@link refreshSession} 触发下一次解析时才使用它；
   * 注销也不重新解析，因此关闭应用时不会改写会话记录。
   * @param source - 同步读出一个会话应当添加的模板。
   * @returns 注销它的函数。
   */
  registerDefaultsSource(source: PromptTemplateDefaultsSource): () => void {
    return this.defaultsSources.register(source)
  }

  /**
   * 来源的结果变化后，重新解析一个会话的模板；结果不同时写入会话记录。
   * @param session - 会话；没有运行中的 Agent 时不做任何事。
   * @returns 解析完成时兑现。
   */
  async refreshSession(session: Session): Promise<void> {
    const agent = this.liveSessions.get(session)
    if (agent !== undefined) await this.enqueue(session, () => { this.settle(session, agent.model.current()) })
  }

  /**
   * 解析一个假设的新顶层会话会运行的模板，不读写任何会话。
   * @param request - 会话的模型、添加的模板，以及代替已保存内容的草稿。
   * @returns 运行和没有运行的模板，以及各自的原因。
   */
  explainNewSession(request: NewSessionTemplatesRequest): PromptTemplateStackExplanation {
    const { route, defaults, drafts } = request
    const stored = this.stored()
    return explainTemplateStack({
      presets: { ...stored.presets, ...drafts },
      defaultTemplate: stored.default,
      defaults,
      manual: AUTOMATIC,
      scope: 'main',
      route,
      facts: this.facts(route),
    })
  }

  /**
   * Replace an assembly's sections with what the session's templates produce.
   *
   * The whole stack is discarded for one assembly when applying it would make
   * `renderPrompt` throw, because a rendering failure fails the turn and a
   * stored document must never be able to do that. Everything else is a
   * contained warning: the remaining rules still apply.
   */
  private finalize(
    assembly: PromptDraft,
    context: AssembleContext,
  ): PromptDraft {
    const override = context.promptPresetOverride
    const templates = override !== undefined ? override.templates : this.templatesForAgent(context.agent)
    const [first] = templates
    if (first === undefined) return assembly
    const observer = override?.observer
    const { sections, warnings } = applyTemplates(assembly.sections, templates, this.limits, observer)
    const report = (warning: PromptPresetWarning) => {
      if (observer) observer.warning(warning)
      else this.warn(context.agent, warning.template ?? first.id, warning)
    }
    for (const warning of warnings) report(warning)
    const next: PromptDraft = { ...assembly, sections }
    let rendered: string
    try {
      rendered = renderPrompt(next)
    } catch (error) {
      report({ code: 'render-failed', detail: errorText(error) })
      return assembly
    }
    if (context.preview !== true) this.record(context.agent, rendered)
    return next
  }

  /**
   * Remember what this override produced for a live step.
   *
   * A preview runs the same pipeline on the same agent, so only the assembly's
   * own `preview` marker separates a what-if from a step that will commit.
   * @param agent - the agent whose step assembled, when one did.
   * @param prompt - the text this override returned, already rendered.
   */
  private record(agent: Agent | undefined, prompt: string): void {
    if (agent === undefined) return
    const key = String(agent.session.id)
    const digests = this.produced.get(key) ?? new Set<string>()
    digests.add(digest(prompt))
    this.produced.set(key, digests)
  }

  /**
   * Compare complete prompt instructions with the captures for this Session.
   * Several agents may have an assembly in flight, so any matching digest is accepted.
   * @param sessionId - the session that committed the message.
   * @param message - the committed system message, including section attribution.
   */
  private checkCommitted(sessionId: string, message: SystemMessage): void {
    const digests = this.produced.get(sessionId)
    if (digests === undefined) return
    const sections = message.source.sections
    if (sections !== undefined && message.source.complete !== true) return
    this.produced.delete(sessionId)
    // An extension carries only added text; the system-prompt service derived it from the captured prompt.
    if (sections !== undefined && message.source.reset !== true) return
    const content = sections === undefined ? message.content : sections.flatMap(section =>
      section.state === 'active' ? [message.content[section.contentIndex]] : [])
    const committed = content.flatMap(part => part?.type === 'text' && part.text !== '' ? [part.text] : []).join('\n\n')
    if (digests.has(digest(committed)) || this.diverged.has(sessionId)) return
    this.diverged.add(sessionId)
    this.selfCtx.logger.warn(
      'prompt presets: the committed system prompt differs from the one this override returned; '
      + 'something rewrote it after the final override ran. The step was not interrupted.',
    )
  }

  /**
   * The templates one agent's session runs, in order; empty when it overrides nothing.
   *
   * A recorded id the roster no longer supplies warns and is skipped. A
   * disabled one is skipped silently: disabling re-resolves every live
   * session, so it leaves a recorded stack only until that append lands.
   */
  private templatesForAgent(agent: Agent | undefined): ActiveTemplate[] {
    if (agent === undefined) return []
    const presets = this.stored().presets
    return this.templatesProjection.stateOf(agent.session).active.flatMap((id) => {
      const preset = presets[id]
      if (preset === undefined) {
        this.warn(agent, id, { code: 'unknown-preset' })
        return []
      }
      return preset.enabled === false ? [] : [{ id, preset }]
    })
  }

  /** Log one apply-time warning once per session, preset, code, and rule. */
  private warn(agent: Agent | undefined, id: string, warning: PromptPresetWarning): void {
    const key = `${agent?.id ?? ''}|${id}|${warning.code}|${String(warning.rule ?? '')}`
    if (this.warned.has(key)) return
    this.warned.add(key)
    const at = warning.rule === undefined ? '' : ` rule ${warning.rule}`
    const about = warning.section === undefined ? '' : ` section ${JSON.stringify(warning.section)}`
    const detail = warning.detail === undefined ? '' : `: ${warning.detail}`
    this.selfCtx.logger.warn(
      `prompt preset ${JSON.stringify(id)}${at}${about}: ${warning.code}${detail}`,
    )
  }

  /**
   * Stamp a session that has produced nothing with the templates it should run:
   * the templates its model and agent scope match, with those session defaults
   * add to a top-level session, else its delegating parent's for a subagent
   * child, else the deployment's default. A source that cannot answer yet
   * leaves the session unstamped until it calls {@link refreshSession}.
   *
   * Applied and logged are the same operation here: templates reach the
   * model only through a recorded stack, so a resumed session rebuilds them
   * from the log rather than from whatever the roster happens to say later.
   * That is also what makes a child reconstructable — without the stamp, a
   * cold read of it resolves nothing and rebuilds its turns under a prompt the
   * child never actually ran.
   */
  private stampInitial(agent: Agent): void {
    try {
      const current = this.templatesProjection.stateOf(agent.session)
      if (current.active.length > 0 || current.manual !== null) return
      const boundary = this.selfCtx.get('agents')?.turnBoundaryOf(agent.session)
      if (boundary !== undefined && (boundary.openTurnStartSeq !== null || boundary.lastTurn > 0)) return
      const route = agent.model.current()
      const stored = this.stored()
      const defaults = this.defaultsFor(agent.session, route)
      if (defaults === 'pending') return
      const request = {
        presets: stored.presets,
        defaultTemplate: '',
        defaults,
        manual: AUTOMATIC,
        scope: scopeOf(agent.session),
        route,
        facts: this.facts(route),
      }
      const inherited = resolveTemplateStack(request).length === 0 ? this.inheritedTemplates(agent) : []
      const manual = inherited.length === 0 ? AUTOMATIC : { on: inherited, off: [], only: false }
      const active = resolveTemplateStack({ ...request, defaultTemplate: stored.default, manual })
      if (active.length === 0 && manual === AUTOMATIC) return
      agent.session.append('prompt-preset/active', { active, manual })
    } catch (error) {
      // A throw here would veto the agent's publication, and a session that
      // cannot start is a worse outcome than one that starts with no override.
      this.selfCtx.logger.warn(`prompt-presets: could not stamp the initial templates: ${errorText(error)}`)
    }
  }

  /**
   * Re-resolve a session's templates after its model selection changes.
   *
   * The deferred append runs in the session's stack queue because a Session
   * refuses an append while it is publishing another event, and so it cannot
   * interleave with a concurrent {@link select} or {@link toggle}.
   * @param session - the session whose model selection was committed.
   * @param route - the newly selected provider and model id.
   */
  private followModel(session: Session, route: AutoSelectModelRoute): void {
    this.enqueue(session, () => { this.settle(session, route) }).catch((error: unknown) => {
      this.selfCtx.logger.warn(`prompt-presets: could not follow the model change: ${errorText(error)}`)
    })
  }

  /** Re-resolve every live session after the roster or the model catalog changed. */
  private resolveLive(): void {
    for (const [session, agent] of this.liveSessions) {
      this.enqueue(session, () => { this.settle(session, agent.model.current()) }).catch((error: unknown) => {
        this.selfCtx.logger.warn(`prompt-presets: could not re-resolve the session's templates: ${errorText(error)}`)
      })
    }
  }

  /**
   * Run one stack change after every earlier one for the same session.
   * @param session - the session whose stack the work changes.
   * @param work - the change; it runs in a later microtask.
   * @returns the work's settlement.
   */
  private enqueue<T>(session: Session, work: () => T): Promise<T> {
    const key = String(session.id)
    const queued = this.switches.get(key) ?? Promise.resolve()
    const turn = queued.then(work)
    const guard = turn.then(() => undefined, () => undefined)
    this.switches.set(key, guard)
    void guard.then(() => { if (this.switches.get(key) === guard) this.switches.delete(key) })
    return turn
  }

  /**
   * Resolve one session's stack and record it when it changed.
   * @param session - the session to resolve.
   * @param route - the model route it runs, when it has one.
   * @param edit - a hand-made change to apply to its toggles first.
   * @returns the stack the session runs from the next step.
   */
  private settle(
    session: Session,
    route: AutoSelectModelRoute | undefined,
    edit?: (manual: PromptTemplateToggles) => PromptTemplateToggles,
  ): PromptTemplateStack {
    const stored = this.stored()
    const state = this.templatesProjection.stateOf(session)
    const derived = this.togglesOf(state, stored.presets, stored.default)
    const manual = edit === undefined ? derived : edit(derived)
    const defaults = this.defaultsFor(session, route)
    if (defaults === 'pending' && edit === undefined) return state
    const active = resolveTemplateStack({
      presets: stored.presets,
      defaultTemplate: stored.default,
      // 用户的修改立即生效；来源得出结果后会再解析一次。
      defaults: defaults === 'pending' ? undefined : defaults,
      manual,
      scope: scopeOf(session),
      route,
      facts: this.facts(route),
    })
    const sameManual = state.manual === null ? edit === undefined : sameToggles(manual, state.manual)
    if (sameIds(active, state.active) && sameManual) return state
    session.append('prompt-preset/active', { active, manual })
    return { active, manual }
  }

  /** 新会话默认值为一个会话添加的模板；子代理会话只沿用父会话的模板。 */
  private defaultsFor(
    session: Session, route: AutoSelectModelRoute | undefined,
  ): PromptTemplateDefaults | 'pending' | undefined {
    return scopeOf(session) === 'subagent' ? undefined : this.defaultsSources.read(session, route)
  }

  /**
   * The toggles a recorded stack stands for.
   *
   * A stack an earlier build recorded names one preset without toggles. It is
   * read the way that build re-selected: none, the default, a preset that is
   * gone, or one with automatic selectors counts as chosen by the model; any
   * other preset counts as chosen by hand, and the session keeps running it alone.
   * @param state - the session's recorded stack.
   * @param presets - every stored template.
   * @param defaultTemplate - the deployment default.
   * @returns the toggles to resolve from.
   */
  private togglesOf(
    state: PromptTemplateStack,
    presets: Readonly<Record<string, PromptPreset>>,
    defaultTemplate: string,
  ): PromptTemplateToggles {
    if (state.manual !== null) return state.manual
    const [legacy] = state.active
    if (legacy === undefined || legacy === defaultTemplate) return AUTOMATIC
    const preset = presets[legacy]
    if (preset === undefined || templateSelectors(preset).length > 0) return AUTOMATIC
    return { on: [legacy], off: [], only: true }
  }

  /**
   * The catalog facts of one route, for vendor, family, and version selectors.
   *
   * The catalog is optional: without one, or for a route it does not know,
   * those selectors do not match. A deployment without a catalog whose roster
   * uses them logs one warning per store.
   * @param route - the route to look up.
   * @returns the catalog entry's facts, or undefined.
   */
  private facts(route: AutoSelectModelRoute | undefined): TemplateModelFacts | undefined {
    if (route === undefined) return undefined
    const catalog = this.selfCtx.get('modelCatalog')
    if (catalog === undefined) {
      if (!this.catalogWarned && this.usesCatalog()) {
        this.catalogWarned = true
        this.selfCtx.logger.warn(
          'prompt-presets: a template matches by vendor, family, or version, but this deployment mounts no model catalog '
          + '(@deepseek-ai/dsh-model-catalog-models-dev); such selectors match no model.',
        )
      }
      return undefined
    }
    return catalog.lookup(route)?.entry
  }

  /** Whether any enabled template has a selector that needs catalog facts. */
  private usesCatalog(): boolean {
    return Object.values(this.stored().presets).some(preset =>
      preset.enabled !== false && (preset.match ?? []).some(selectorNeedsCatalog))
  }

  /**
   * The templates a delegating parent was running, for a subagent child to adopt.
   *
   * A child assembles its own prompt from its own session, so without this it
   * would silently fall back to the deployment default however deliberately
   * its parent was steered. The read is gated on `origin: 'subagent'`: a fork
   * also carries `parentSession`, but it inherits the parent's log prefix and
   * therefore already replays the stack, which the caller's own check for an
   * existing value catches first.
   * @param agent - the freshly created agent.
   * @returns the parent's template ids, empty when there is nothing to adopt.
   */
  private inheritedTemplates(agent: Agent): readonly string[] {
    const header = agent.session.header
    if (header.origin !== 'subagent' || header.parentSession === undefined) return []
    const parent = this.selfCtx.sessions.get(header.parentSession)
    if (parent === undefined) return []
    return this.templatesProjection.stateOf(parent).active
  }

  /** The roster as a client reads it. */
  private roster(): PromptPresetRoster {
    const value = this.stored()
    // One settings read per roster: describe() reloads the whole profile configuration.
    const descriptor = this.descriptor()
    const deployment = deploymentIdsOf(descriptor)
    const limits: PromptPresetLimits = {
      maxPresets: this.limits.maxPresets,
      maxRules: this.limits.maxRules,
      maxPatternLength: this.limits.maxPatternLength,
      maxTextBytes: this.limits.maxTextBytes,
    }
    const presets: PromptPresetRow[] = Object.entries(value.presets)
      .map(([id, preset]) => this.rowFor(id, preset, value.default, deployment))
      .sort((a, b) => a.order - b.order || rosterRank(a) - rosterRank(b) || a.promptPreset.localeCompare(b.promptPreset))
    return {
      presets,
      default: value.default,
      revision: descriptor?.revision ?? 0,
      writable: this.selfCtx.get('settings') !== undefined,
      limits,
      protectedSections: this.limits.protectedSections,
    }
  }

  /** One stored preset as a client reads it. */
  private rowFor(
    id: string,
    preset: PromptPreset,
    defaultId: string,
    deployment: ReadonlySet<string>,
  ): PromptPresetRow {
    return {
      promptPreset: id,
      name: preset.name,
      ...preset.description === undefined ? {} : { description: preset.description },
      rules: preset.rules,
      ...preset.autoSelect === undefined ? {} : { autoSelect: preset.autoSelect },
      enabled: preset.enabled !== false,
      order: preset.order ?? 0,
      exclusive: preset.exclusive === true,
      ...preset.match === undefined || preset.match.length === 0 ? {} : { match: preset.match },
      source: deployment.has(id) ? 'deployment' : 'user',
      isDefault: defaultId === id,
    }
  }

  /** The entry revision a caller sends back as `expectedRevision`. */
  private revision(): number {
    return this.descriptor()?.revision ?? 0
  }

  /**
   * This entry's settings form, when the deployment composes a settings service.
   *
   * Without one the store still reads and applies presets, it just cannot
   * write them, which the roster reports as `writable: false`.
   */
  private descriptor(): SettingsDescriptor | undefined {
    return this.selfCtx.get('settings')?.describe().find(entry => entry.ns === this.entryId)
  }

  /**
   * Ids the bundles supply, as opposed to ones this profile stored.
   *
   * Read from the inherited layer rather than from the live value: a write
   * pins the whole map into the profile, so after one edit every id is present
   * there, and only the inherited layer still says which ones shipped.
   */
  private deploymentIds(): ReadonlySet<string> {
    return deploymentIdsOf(this.descriptor())
  }

  /**
   * The stored document, captured for one operation. Both fields are defaulted
   * by the schema, so neither reference can hold an absent value.
   */
  private stored(): PromptPresetSettings {
    return {
      presets: this.config.presets.get(),
      default: this.config.default.get(),
    }
  }

  /**
   * Report a stored document the write path would have refused.
   *
   * Writes from the editor are checked before they land, but the profile patch
   * is also a file a person can edit by hand, and the Loader validates only its
   * shape. Apply time already contains every rule that cannot run, so this is
   * a warning rather than a refusal: the session keeps working either way.
   */
  private audit(): void {
    try {
      validatePresetSettings(this.stored(), this.limits)
    } catch (error) {
      this.selfCtx.logger.warn(`prompt-presets: the stored presets fail validation: ${errorText(error)}`)
    }
  }

  /**
   * Every stored preset plus the effective default and this deployment's bounds.
   * @returns the roster one editor or picker reads in a single call.
   */
  @Remote('list')
  list(): PromptPresetRoster {
    return this.roster()
  }

  /**
   * Store a new preset under an unused id.
   * @param promptPreset - the id to create, matching {@link PRESET_ID}.
   * @param document - the preset's writable half.
   * @returns the stored row.
   * @throws {RemoteError} `prompt-preset/invalid`, `prompt-preset/exists`, or `prompt-preset/conflict`.
   */
  @Remote('create')
  async create(promptPreset: string, document: PromptPresetInput): Promise<PromptPresetRow> {
    this.checkId(promptPreset)
    if (promptPreset in this.stored().presets) {
      throw new RemoteError('prompt-preset/exists', `prompt preset "${promptPreset}" already exists`, { promptPreset })
    }
    const stored = this.checkDocument(promptPreset, document)
    const count = Object.keys(this.stored().presets).length
    if (count >= this.limits.maxPresets) {
      throw new RemoteError(
        'prompt-preset/invalid',
        `this deployment stores at most ${this.limits.maxPresets} prompt presets`,
        { promptPreset, reason: 'roster is full' },
      )
    }
    await this.write(promptPreset, [{ op: 'set', path: ['presets', promptPreset], value: stored }], undefined)
    return this.rowOf(promptPreset)
  }

  /**
   * Replace one stored preset's document wholesale.
   * @param promptPreset - the id to update.
   * @param document - the preset's writable half.
   * @param expectedRevision - the roster `revision` the caller read, when fencing.
   * @returns the stored row.
   * @throws {RemoteError} `prompt-preset/not-found`, `prompt-preset/invalid`, or `prompt-preset/conflict`.
   */
  @Remote('update')
  async update(
    promptPreset: string,
    document: PromptPresetInput,
    expectedRevision?: number,
  ): Promise<PromptPresetRow> {
    this.checkId(promptPreset)
    this.checkExists(promptPreset)
    const stored = this.checkDocument(promptPreset, document)
    await this.write(promptPreset, [{ op: 'set', path: ['presets', promptPreset], value: stored }], expectedRevision)
    return this.rowOf(promptPreset)
  }

  /**
   * Delete one locally stored preset, clearing a default that named it.
   * @param promptPreset - the id to delete.
   * @throws {RemoteError} `prompt-preset/not-found`, `prompt-preset/read-only`, or `prompt-preset/conflict`.
   */
  @Remote('deletePreset')
  async deletePreset(promptPreset: string): Promise<void> {
    this.checkId(promptPreset)
    this.checkExists(promptPreset)
    if (this.deploymentIds().has(promptPreset)) {
      throw new RemoteError(
        'prompt-preset/read-only',
        `prompt preset "${promptPreset}" comes from this deployment's composition`,
        { promptPreset },
      )
    }
    // One write, so the roster is never momentarily pointing at a deleted id.
    const ops = [
      { op: 'unset' as const, path: ['presets', promptPreset] },
      ...this.stored().default === promptPreset
        ? [{ op: 'set' as const, path: ['default'], value: '' }]
        : [],
    ]
    await this.write(promptPreset, ops, undefined)
  }

  /**
   * Choose the preset sessions that name none will use.
   * @param promptPreset - the id to make default; `''` clears it.
   * @throws {RemoteError} `prompt-preset/not-found` or `prompt-preset/conflict`.
   */
  @Remote('setDefault')
  async setDefault(promptPreset: string): Promise<void> {
    if (promptPreset !== '') {
      this.checkId(promptPreset)
      this.checkExists(promptPreset)
    }
    await this.write(promptPreset, [{ op: 'set', path: ['default'], value: promptPreset }], undefined)
  }

  /**
   * Set the global template order in one write.
   * @param promptPresets - template ids in their new order; each gets its position as `order`, and unnamed templates keep theirs.
   * @param expectedRevision - the roster `revision` the caller read, when fencing.
   * @throws {RemoteError} `prompt-preset/not-found`, `prompt-preset/invalid` for a repeated id, or `prompt-preset/conflict`.
   */
  @Remote('reorder')
  async reorder(promptPresets: readonly string[], expectedRevision?: number): Promise<void> {
    for (const id of promptPresets) {
      this.checkId(id)
      this.checkExists(id)
    }
    const repeated = promptPresets.find((id, index) => promptPresets.indexOf(id) !== index)
    if (repeated !== undefined) {
      throw new RemoteError('prompt-preset/invalid', `prompt preset "${repeated}" is listed twice`, {
        promptPreset: repeated, reason: 'repeated id',
      })
    }
    const [first] = promptPresets
    if (first === undefined) return
    const ops = promptPresets.map((id, index) => ({ op: 'set' as const, path: ['presets', id, 'order'], value: index }))
    await this.write(first, ops, expectedRevision)
  }

  /**
   * Make one session run exactly one template, or none, at any point in that session.
   *
   * The choice is recorded as toggles with `only` set, so model matching and
   * the deployment default no longer add templates until {@link toggle} with
   * `auto` or {@link resetToggles} hands the choice back to the model.
   * There is no blank-session lock: an agent preset is locked because swapping
   * tools would strand logged tool calls, while the system prompt is a
   * replaceable surface node the next step re-renders.
   * @param agent - the session's live agent, resolved from the wire identity.
   * @param promptPreset - the template to run, or `null` to override nothing.
   * @returns the first template the session runs, or `null`.
   * @throws {RemoteError} `prompt-preset/not-found` when the roster has no such id, `prompt-preset/invalid` when it is disabled.
   */
  @Remote('select')
  async select(agent: Agent, promptPreset: string | null): Promise<string | null> {
    if (promptPreset !== null) this.checkUsable(promptPreset)
    const stack = await this.change(agent, () => ({ on: promptPreset === null ? [] : [promptPreset], off: [], only: true }),
      promptPreset)
    return stack.active[0] ?? null
  }

  /**
   * Turn one template on or off in one session, or hand it back to the model.
   * @param agent - the session's live agent, resolved from the wire identity.
   * @param promptPreset - the template to toggle.
   * @param state - `on` runs it whatever the model, `off` suppresses it, `auto` drops the hand-made choice.
   * @returns the session's stack from the next step.
   * @throws {RemoteError} `prompt-preset/not-found` when the roster has no such id, `prompt-preset/invalid` when turning a disabled one on.
   */
  @Remote('toggle')
  async toggle(agent: Agent, promptPreset: string, state: PromptTemplateToggleState): Promise<PromptTemplateStack> {
    if (state === 'on') this.checkUsable(promptPreset)
    else {
      this.checkId(promptPreset)
      this.checkExists(promptPreset)
    }
    return this.change(agent, manual => withToggle(manual, promptPreset, state), state === 'on' ? promptPreset : null)
  }

  /**
   * Drop every hand-made toggle of one session, so its model alone decides.
   * @param agent - the session's live agent, resolved from the wire identity.
   * @returns the session's stack from the next step.
   */
  @Remote('resetToggles')
  async resetToggles(agent: Agent): Promise<PromptTemplateStack> {
    return this.change(agent, () => AUTOMATIC, null)
  }

  /**
   * Apply one hand-made toggle change in the session's queue.
   * @param agent - the receiving agent.
   * @param edit - the change to its toggles.
   * @param required - a template the change turns on, re-checked when the change runs.
   * @returns the session's stack from the next step.
   */
  private change(
    agent: Agent,
    edit: (manual: PromptTemplateToggles) => PromptTemplateToggles,
    required: string | null,
  ): Promise<PromptTemplateStack> {
    return this.enqueue(agent.session, () => {
      if (required !== null) this.checkUsable(required)
      return this.settle(agent.session, agent.model.current(), edit)
    })
  }

  /**
   * Run one `/prompt-preset` line against the receiving session.
   *
   * Bare, it reports; `<preset>` and `off` make the session run exactly that
   * template or none, as {@link select} does; `+<preset>` and `-<preset>`, any
   * number of them, toggle templates on or off as {@link toggle} does; `auto`
   * drops every hand-made toggle; `default <preset|off>` changes the
   * deployment default through the same write path as the editor, so it
   * refuses the same way without a settings service. `off`, `auto`, and
   * `default` are keywords here, so a preset stored under one of those ids is
   * reachable only through the Remote API. No text repeats the command's own
   * name: surfaces render `name · text`.
   * @param agent - the receiving agent.
   * @param rawInput - everything after the command name.
   * @returns the settled outcome.
   */
  private async command(agent: Agent, rawInput: string): Promise<CommandResult> {
    const words = rawInput.trim().split(/\s+/).filter(word => word !== '')
    const [verb, target, ...extra] = words
    const stored = this.stored()
    const ids = Object.keys(stored.presets)
    const roster = ids.length === 0 ? 'none stored' : `available: ${ids.join(', ')}`
    const unknown = (id: string): CommandResult => ({ kind: 'error', text: `unknown preset "${id}" (${roster})` })
    const refused = (error: unknown): CommandResult => {
      // A read-only deployment or a disabled template is an expected refusal, not a failed handler.
      if (error instanceof RemoteError) return { kind: 'error', text: error.message }
      throw error
    }
    if (verb === undefined) {
      const state = this.templatesProjection.stateOf(agent.session)
      const manual = this.togglesOf(state, stored.presets, stored.default)
      return {
        kind: 'success',
        text: `active ${state.active.join(', ') || 'off'}${describeToggles(manual)}, default ${stored.default || 'off'} (${roster})`,
      }
    }
    if (verb === 'default') {
      if (target === undefined || extra.length > 0) return usage()
      const id = target === 'off' ? '' : target
      if (id !== '' && !(id in stored.presets)) return unknown(id)
      try {
        await this.setDefault(id)
      } catch (error) {
        return refused(error)
      }
      return { kind: 'success', text: `default ${target}, for new sessions` }
    }
    if (words.every(word => word.startsWith('+') || word.startsWith('-'))) {
      const toggles = words.map(word => ({ id: word.slice(1), state: word.startsWith('+') ? 'on' as const : 'off' as const }))
      const missing = toggles.find(({ id }) => !(id in stored.presets))
      if (missing !== undefined) return missing.id === '' ? usage() : unknown(missing.id)
      let stack: PromptTemplateStack | undefined
      try {
        for (const { id, state } of toggles) stack = await this.toggle(agent, id, state)
      } catch (error) {
        return refused(error)
      }
      return { kind: 'success', text: `active ${stack?.active.join(', ') || 'off'}, from the next step` }
    }
    if (target !== undefined) return usage()
    if (verb === 'auto') {
      const stack = await this.resetToggles(agent)
      return { kind: 'success', text: `active ${stack.active.join(', ') || 'off'}, chosen by the model, from the next step` }
    }
    if (verb === 'off') {
      await this.select(agent, null)
      return { kind: 'success', text: 'off, from the next step' }
    }
    if (!(verb in stored.presets)) return unknown(verb)
    try {
      await this.select(agent, verb)
    } catch (error) {
      return refused(error)
    }
    return { kind: 'success', text: `${verb}, from the next step` }
  }

  /**
   * What one candidate preset would produce for one live session.
   *
   * It runs the real assembly for that agent's own scope, so the preview shows
   * the same sections, tool guidance, and resolved variables a step would, and
   * marks the assembly `preview` so no listener records a route from it.
   * The candidate is a document rather than a stored id, so an editor previews
   * the draft in front of the person instead of making them save first.
   * @param agent - the session whose composition to preview against.
   * @param document - the candidate, or `null` for the untransformed prompt.
   * @param signal - cancels assembly or stops before applying the candidate.
   * @returns the rendered sections, the final prompt, and the baseline to compare.
   */
  @Remote('preview')
  async preview(
    agent: Agent,
    document: PromptPresetInput | null,
    signal: AbortSignal,
  ): Promise<PromptPresetPreview> {
    // No validation: every way a rule can fail is already contained in
    // `applyRules` and reported as a warning, and a draft mid-edit is exactly
    // what this call exists to show.
    return this.previewOf(agent, document === null ? [] : [{ id: '', preset: document }], signal)
  }

  /**
   * What a stack of templates would produce for one live session.
   *
   * The same assembly as {@link preview}, with every template applied in the
   * given order. Each created section names the template and rule that made
   * it, and each warning names its template; `ruleSectionNames` is reported
   * only for a stack of one.
   * @param agent - the session whose composition to preview against.
   * @param stack - the templates in application order, such as drafts in front of the person;
   *   `null` previews the stack the session currently runs.
   * @param signal - cancels assembly or stops before applying the stack.
   * @returns the rendered sections, the final prompt, and the baseline to compare.
   */
  @Remote('previewStack')
  async previewStack(
    agent: Agent,
    stack: readonly PromptPresetStackItem[] | null,
    signal: AbortSignal,
  ): Promise<PromptPresetPreview> {
    const templates = stack === null
      ? this.templatesForAgent(agent)
      : stack.map(item => ({ id: item.promptPreset, preset: item.document }))
    return this.previewOf(agent, templates, signal)
  }

  /** Assemble the baseline and the candidate stack for one agent and compare them. */
  private async previewOf(
    agent: Agent,
    templates: readonly ActiveTemplate[],
    signal: AbortSignal,
  ): Promise<PromptPresetPreview> {
    const base = assembleContextFor(agent)
    const warnings: PromptPresetWarning[] = []
    const baseline = await this.selfCtx.systemPrompt.assemble({
      ...base,
      preview: true,
      signal,
      promptPresetOverride: { templates: [] },
    })
    signal.throwIfAborted()
    const creators = new Map<string, { readonly template: string; readonly rule: number }>()
    const ruleSectionNames: string[][] = []
    let candidate = baseline
    if (templates.length > 0) {
      const observer: PreviewObserver = {
        beforeRule: (_template, index, sections) => {
          if (templates.length === 1) ruleSectionNames[index] = sections.map(section => section.name)
        },
        created: (template, rule, name) => { creators.set(name, { template, rule }) },
        warning: (warning) => {
          warnings.push(warning)
          if (warning.code === 'render-failed') creators.clear()
        },
      }
      candidate = await this.selfCtx.systemPrompt.assemble({
        ...base, preview: true, signal,
        promptPresetOverride: { templates, observer },
      })
      // A baseline of exactly one section that the candidate did not keep is a
      // `complete: true` contribution the rules replaced.
      const [only] = baseline.sections
      if (only !== undefined && baseline.sections.length === 1 && candidate.sections.length !== 1) {
        warnings.push({ code: 'complete-section-overridden', section: only.name })
      }
    }
    const baselineSections = baseline.sections.map(section => this.previewSection(section, baseline))
    const baselinePrompt = renderPrompt(baseline)
    const prompt = candidate === baseline ? baselinePrompt : renderPrompt(candidate)
    if (prompt.length === 0) warnings.push({ code: 'empty-prompt' })
    return {
      sections: candidate === baseline ? baselineSections : candidate.sections.map(section =>
        this.previewSection(section, candidate, creators.get(section.name))),
      prompt,
      baselineSections,
      baselinePrompt,
      ...ruleSectionNames.length > 0 ? { ruleSectionNames } : {},
      warnings,
    }
  }

  /** One assembled section as the preview shows it: rendered, attributed, marked. */
  private previewSection(
    section: AssembledSection,
    assembly: PromptAssembly,
    creator?: { readonly template: string; readonly rule: number },
  ): PromptPresetPreviewSection {
    const variables: PromptVariableSpan[] = []
    const text = renderPromptSection(section, assembly.variables, (span) => { variables.push(span) })
    return {
      name: section.name,
      text,
      ...variables.length > 0 ? { variables } : {},
      ...creator === undefined ? {} : { fromRule: creator.rule },
      ...creator === undefined || creator.template === '' ? {} : { fromTemplate: creator.template },
      ...this.limits.protectedSections.includes(section.name) ? { protectedSection: true as const } : {},
    }
  }

  /** Refuse an id the storage key grammar does not accept. */
  private checkId(promptPreset: string): void {
    if (PRESET_ID.test(promptPreset)) return
    throw new RemoteError(
      'prompt-preset/invalid',
      `prompt preset id "${promptPreset}" must match ${String(PRESET_ID)}`,
      { promptPreset, reason: 'invalid id' },
    )
  }

  /** Refuse an id the roster does not supply. */
  private checkExists(promptPreset: string): void {
    this.requirePreset(promptPreset)
  }

  /** Refuse an id a session cannot turn on: invalid, absent, or disabled. */
  private checkUsable(promptPreset: string): void {
    this.checkId(promptPreset)
    if (this.requirePreset(promptPreset).enabled !== false) return
    throw new RemoteError(
      'prompt-preset/invalid',
      `prompt preset "${promptPreset}" is disabled`,
      { promptPreset, reason: 'disabled' },
    )
  }

  /** Resolve one stored preset, or refuse. */
  private requirePreset(promptPreset: string): PromptPreset {
    const preset = this.stored().presets[promptPreset]
    if (preset !== undefined) return preset
    throw new RemoteError(
      'prompt-preset/not-found',
      `no prompt preset "${promptPreset}" is stored`,
      { promptPreset, available: Object.keys(this.stored().presets) },
    )
  }

  /** Refuse a document this deployment's bounds and protections reject. */
  private checkDocument(promptPreset: string, document: PromptPresetInput): PromptPreset {
    const stored: PromptPreset = {
      name: document.name,
      ...document.description === undefined ? {} : { description: document.description },
      rules: document.rules,
      ...document.autoSelect === undefined ? {} : { autoSelect: document.autoSelect },
      ...document.enabled === undefined ? {} : { enabled: document.enabled },
      ...document.order === undefined ? {} : { order: document.order },
      ...document.exclusive === undefined ? {} : { exclusive: document.exclusive },
      ...document.match === undefined ? {} : { match: document.match },
    }
    const violation = presetViolation(stored, this.limits)
    if (violation === undefined) return stored
    throw new RemoteError(
      'prompt-preset/invalid',
      `prompt preset "${promptPreset}" is unusable: ${violation.reason}`,
      {
        promptPreset,
        ...violation.rule === undefined ? {} : { rule: violation.rule },
        reason: violation.reason,
      },
    )
  }

  /** Persist one edit, classifying a stale-revision refusal. */
  private async write(
    promptPreset: string,
    ops: readonly SettingsPathOp[],
    expectedRevision: number | undefined,
  ): Promise<void> {
    const settings = this.selfCtx.get('settings')
    if (settings === undefined) {
      throw new RemoteError(
        'prompt-preset/read-only',
        'this deployment composes no settings service, so prompt presets cannot be edited here',
        { promptPreset },
      )
    }
    try {
      await settings.mutate(this.entryId, ops, expectedRevision)
    } catch (error) {
      if (error instanceof SettingsConflictError) {
        throw new RemoteError(
          'prompt-preset/conflict',
          `prompt preset "${promptPreset}" changed since it was read`,
          { promptPreset, revision: this.revision() },
          { cause: error },
        )
      }
      // The editor writes only the profile patch, and refuses when a later
      // layer sets this entry: the roster is then managed in that file. Its
      // refusal is a plain Error, so the message is the only signal.
      if (error instanceof Error && OVERRIDDEN.test(error.message)) {
        throw new RemoteError(
          'prompt-preset/read-only',
          'prompt presets are set in the home patch ($DSH_HOME/cordis.patch.yml) or a --patch overlay; edit them there',
          { promptPreset },
          { cause: error },
        )
      }
      throw error
    }
  }

  /**
   * The row a completed write produced.
   * @throws {RemoteError} `prompt-preset/not-found` if the write did not land.
   */
  private rowOf(promptPreset: string): PromptPresetRow {
    return this.rowFor(promptPreset, this.requirePreset(promptPreset), this.stored().default, this.deploymentIds())
  }
}

/** The refusal for a `/prompt-preset` line its grammar does not accept. */
function usage(): CommandResult {
  return { kind: 'error', text: 'usage: [<preset> | off | auto | +<preset> -<preset>… | default <preset|off>]' }
}

/**
 * The hand-made part of a report, such as ` (by hand +a -b)`; empty when the model alone decides.
 * @param manual - the session's toggles.
 * @returns the suffix.
 */
function describeToggles(manual: PromptTemplateToggles): string {
  if (manual.only) return ` (by hand only${manual.on.map(id => ` +${id}`).join('')})`
  const parts = [...manual.on.map(id => `+${id}`), ...manual.off.map(id => `-${id}`)]
  return parts.length === 0 ? '' : ` (by hand ${parts.join(' ')})`
}

/**
 * Toggles after one hand-made change; an `on` or `off` for one template replaces any earlier one for it.
 * @param manual - the current toggles.
 * @param id - the template.
 * @param state - the change.
 * @returns the new toggles.
 */
function withToggle(manual: PromptTemplateToggles, id: string, state: PromptTemplateToggleState): PromptTemplateToggles {
  const on = manual.on.filter(entry => entry !== id)
  const off = manual.off.filter(entry => entry !== id)
  switch (state) {
    case 'on': return { ...manual, on: [...on, id], off }
    case 'off': return { ...manual, on, off: manual.only ? off : [...off, id] }
    case 'auto': return { ...manual, on, off }
    /* v8 ignore next 2 -- the state union is closed. */
    default: return assertNever(state, 'withToggle')
  }
}

/**
 * Whether two id lists are equal in order.
 * @param a - one list.
 * @param b - the other.
 * @returns whether they hold the same ids in the same order.
 */
function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => b[index] === id)
}

/**
 * Whether two toggle records are equal.
 * @param a - one record.
 * @param b - the other.
 * @returns whether they hold the same lists and flag.
 */
function sameToggles(a: PromptTemplateToggles, b: PromptTemplateToggles): boolean {
  return a.only === b.only && sameIds(a.on, b.on) && sameIds(a.off, b.off)
}

/**
 * The agent scope an automatic selection is judged under.
 * @param session - the agent's session.
 * @returns `subagent` for a subagent child, `main` for every other session.
 */
function scopeOf(session: Session): PromptPresetScope {
  return session.header.origin === 'subagent' ? 'subagent' : 'main'
}

/**
 * Preset ids the inherited (bundle) layer of a settings descriptor supplies.
 * @param descriptor - this entry's settings form, when a settings service is composed.
 * @returns the deployment-supplied ids; empty without a descriptor.
 */
function deploymentIdsOf(descriptor: SettingsDescriptor | undefined): ReadonlySet<string> {
  const base = descriptor?.base as { presets?: Record<string, unknown> } | undefined
  return new Set(Object.keys(base?.presets ?? {}))
}

/** Deployment rows sort ahead of the user's own. */
function rosterRank(row: PromptPresetRow): number {
  return row.source === 'deployment' ? 0 : 1
}

export type { PromptRule, PromptPreset }

/** Observations from the preset finalizer selected for this preview assembly. */
interface PreviewObserver extends StackObserver {
  /**
   * Report a contained failure without consuming the live task's warning.
   * @param warning - rule or rendering problem found during this preview.
   */
  warning(warning: PromptPresetWarning): void
}

declare module '@deepseek-ai/dsh-system-prompt' {
  interface AssembleContext {
    /**
     * Apply these templates, in order, instead of the session's own stack.
     * Wrapped so an explicit empty list (assemble with no template) stays
     * distinct from an absent field (assemble with whatever the session runs).
     */
    promptPresetOverride?: { readonly templates: readonly ActiveTemplate[]; readonly observer?: PreviewObserver }
  }
}
