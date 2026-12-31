/** 把各层给出的提示词预设提供给 prompt-presets，包括已经开始的会话。 */
import { isDeepStrictEqual } from 'node:util'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { PromptTemplateDefaults, PromptTemplateDefaultsSource } from '@deepseek-ai/dsh-prompt-presets'
import type { ScenarioKitRecord } from '@deepseek-ai/dsh-scenario-kits'
import type { Session } from '@deepseek-ai/dsh-session'
import { planLayers, resolveDefaults, sameRoute } from './resolve.ts'
import type { Situation } from './planner.ts'
import type { ModelRoute, ResolvedDefaults } from './types.ts'

/** 一个会话上次解析时的情况。 */
export interface SessionPlace {
  readonly situation: Situation
  /** 在这个位置不能使用的套件。 */
  readonly unusableKits: readonly string[]
  /** 会话还没有开始时，按各层得出的模型和提示词预设。 */
  readonly blank?: { readonly route: ModelRoute; readonly templates: PromptTemplateDefaults | undefined }
}

/**
 * 取出各层给会话的提示词预设。
 * @param resolved - 解析结果。
 * @returns 添加的预设；没有添加、也没有替换时为 undefined。
 */
export function templatesOf(resolved: ResolvedDefaults): PromptTemplateDefaults | undefined {
  if (resolved.promptPresets === undefined) return undefined
  const { mode, items } = resolved.promptPresets.value
  return mode === 'append' && items.length === 0 ? undefined : { mode, templates: items }
}

/** 一个会话的位置，以及登记时的答案。 */
interface Placed extends SessionPlace {
  readonly answer: PromptTemplateDefaults | undefined
}

/** 记住每个会话的位置，供 prompt-presets 随时同步读取。 */
export class TemplateSource {
  /** 每个会话的位置；解析失败时为 null。 */
  private readonly places = new WeakMap<Session, Placed | null>()
  /** 询问时还没有答案的会话。 */
  private readonly waiting = new WeakSet<Session>()

  /**
   * @param recordOf - 读取会话记录的套件。
   * @param isBlank - 会话是否还没有开始第一轮。
   * @param refresh - 让 prompt-presets 重新解析一个会话。
   */
  constructor(
    private readonly recordOf: (session: Session) => ScenarioKitRecord,
    private readonly isBlank: (session: Session) => boolean,
    private readonly refresh: (session: Session) => Promise<void>,
  ) {}

  /**
   * 读取一个会话的提示词预设。空白会话的模型和套件由服务逐步确定，换了模型时先回答 `pending`；
   * 已经开始的会话的套件不再变化，可以立即按新的模型得出答案。
   * @param session - 会话。
   * @param route - 会话当前的模型。
   * @returns 添加的预设，或者还没有答案。
   */
  readonly read: PromptTemplateDefaultsSource = (session, route) => {
    const place = this.places.get(session)
    if (place === null) return undefined
    const known = place === undefined ? 'pending' : this.answerAt(session, place, route)
    if (known !== 'pending') return known
    this.waiting.add(session)
    return 'pending'
  }

  /**
   * 更新会话的位置，答案变化时让 prompt-presets 重新解析。
   * 重新打开的、已经开始的会话第一次只登记位置，保持它记录的预设。
   * @param agent - 会话的 Agent。
   * @param place - 会话的位置。
   */
  async place(agent: Agent, place: SessionPlace): Promise<void> {
    const { session, model } = agent
    const previous = this.places.get(session)
    const answer = this.answerAt(session, place, model.current())
    if (answer === 'pending') return
    this.places.set(session, { ...place, answer })
    const changed = previous === undefined || previous === null
      ? place.blank !== undefined
      : !isDeepStrictEqual(previous.answer, answer)
    if (changed || this.waiting.has(session)) await this.answer(session)
  }

  /**
   * 解析失败时，没有位置的会话不再等待，按没有默认值处理。
   * @param session - 会话。
   */
  async giveUp(session: Session): Promise<void> {
    if (!this.places.has(session)) this.places.set(session, null)
    if (this.waiting.has(session)) await this.answer(session)
  }

  private answerAt(session: Session, place: SessionPlace, route: ModelRoute | undefined): PromptTemplateDefaults | 'pending' | undefined {
    const { blank } = place
    if (blank === undefined || !this.isBlank(session)) return this.started(session, place, route)
    return route === undefined || sameRoute(blank.route, route) ? blank.templates : 'pending'
  }

  private async answer(session: Session): Promise<void> {
    this.waiting.delete(session)
    await this.refresh(session)
  }

  /** 已经开始的会话使用记录的套件；仍有一层会选出它时，它的预设留在那一层的位置，否则位于全部层之上。 */
  private started(
    session: Session, { situation, unusableKits }: SessionPlace, route: ModelRoute | undefined,
  ): PromptTemplateDefaults | undefined {
    const { kit, expansion, chosen } = this.recordOf(session)
    const { kits } = situation.data
    const data = { ...situation.data, kits: kit === null || expansion === null ? kits : { ...kits, [kit]: expansion } }
    const { kit: _kit, ...at } = situation.place
    const context = { ...at, unusableKits, ...route === undefined ? {} : { route } }
    const layered = chosen ? undefined : planLayers(data, context)
    const inPlace = layered !== undefined && (layered.kit?.id ?? null) === kit
    return templatesOf(resolveDefaults((inPlace ? layered : planLayers(data, { ...context, kit: kit ?? '' })).layers))
  }
}
