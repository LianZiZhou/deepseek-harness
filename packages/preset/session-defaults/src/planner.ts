/** 为一个会话排出各层，并跳过不能使用的套件、模型和推理强度。不写入会话。 */
import type { Context } from '@deepseek-ai/cordis'
import { errorMessage } from '@deepseek-ai/dsh-error'
import type { LlmModelReasoningInfo } from '@deepseek-ai/dsh-llm'
import type { ScenarioKitExpansion } from '@deepseek-ai/dsh-scenario-kits'
import { BoundedReads } from './bounded-reads.ts'
import type { KitLink, KitProblem } from './kit-link.ts'
import { planLayers, resolveDefaults, sameRoute, sourcesOf } from './resolve.ts'
import type { PlannedLayers } from './resolve.ts'
import { followModel, isGiven, ownRoute, unchangedModel, type FollowedModel, type ModelState } from './settle.ts'
import type {
  DefaultsBaseline, DefaultsContext, DefaultsData, DefaultsLayer, ModelRoute, ResolvedDefaults, SkippedDefault,
} from './types.ts'

/** 解析所需的全部设置，套件是完整的展开结果。 */
export interface PlannerData extends DefaultsData {
  readonly baseline: DefaultsBaseline
  readonly kits: Readonly<Record<string, ScenarioKitExpansion>>
}

/** 一次解析的输入。 */
export interface Situation {
  readonly data: PlannerData
  /** 会话的位置和用户自己选的套件；不含模型。 */
  readonly place: DefaultsContext
  /** 会话已经应用的套件，不再检查它能否使用。 */
  readonly appliedKit?: string
  /** 尚未保存的提示词预设，视为已经保存。 */
  readonly draftPromptPreset?: string | undefined
}

/** 只用可以使用的套件排出的层。 */
export interface UsablePlan extends PlannedLayers {
  readonly route: ModelRoute
  /** 已保存、但不能使用的套件。 */
  readonly unusableKits: readonly string[]
  /** 高于生效的值、但没有写入会话的值。 */
  readonly skipped: readonly SkippedDefault[]
}

/** 会话的层。 */
export interface DefaultsPlan extends UsablePlan {
  /** 为 false 时供应商还没有回答，所以不知道各层给出的模型能否使用。 */
  readonly answered: boolean
}

/** 会话的层，以及它应当使用的模型。 */
export interface ModelPlan extends DefaultsPlan {
  readonly resolved: ResolvedDefaults
  readonly model: FollowedModel
}

/** 一个值不能使用的原因。 */
type Problem = Pick<SkippedDefault, 'reason' | 'message'>

/** 读取套件和模型目录，得出会话的层。 */
export class DefaultsPlanner {
  /** 模型是否在供应商的目录里。 */
  private readonly listed: BoundedReads<boolean>
  /** 模型可选的推理强度；模型没有时为 undefined。 */
  private readonly reasoning: BoundedReads<LlmModelReasoningInfo | undefined>

  /**
   * @param ctx - 服务自己的上下文。
   * @param kits - 与 scenario-kits 的连接。
   * @param waitMs - 等待模型目录的上限，单位毫秒。
   * @param arrived - 超过上限的目录有了回答。
   */
  constructor(ctx: Context, private readonly kits: KitLink, waitMs: () => number, arrived: () => void) {
    this.listed = new BoundedReads(({ provider, model }) => ctx.llm.isModelInCatalog(provider, model), waitMs, arrived)
    this.reasoning = new BoundedReads(async ({ provider, model }) => {
      const { reasoning } = await ctx.llm.resolveModelInfo(provider, model)
      return reasoning
    }, waitMs, arrived)
  }

  /** 模型目录变了，下次重新读取。 */
  invalidate(): void {
    this.listed.invalidate()
    this.reasoning.invalidate()
  }

  /** 结束全部等待。 */
  close(): void {
    this.listed.close()
    this.reasoning.close()
  }

  /**
   * 排出会话的层；各层给出的模型不可用时，按会话当前的模型重新排。
   * @param situation - 设置和会话的位置。
   * @param own - 用户自己选的模型。
   * @param current - 会话当前的模型。
   * @returns 会话的层和跳过的套件、模型。
   */
  async plan(situation: Situation, own: ModelRoute | undefined, current: ModelRoute | undefined): Promise<DefaultsPlan> {
    const fallback = own ?? current ?? situation.data.baseline.model
    const planned = await this.usable(situation, own)
    if (sameRoute(planned.route, fallback)) return { ...planned, answered: true }
    const problem = await this.modelProblem(planned.route)
    if (problem === undefined) return { ...planned, answered: true }
    const kept = await this.usable(situation, fallback)
    const { provider, model } = planned.route
    const skipped: SkippedDefault = {
      field: 'model', value: `${provider}/${model}`, sources: sourcesOf(resolveDefaults(planned.layers).model), ...problem,
    }
    return { ...kept, skipped: [...kept.skipped, skipped], answered: problem.reason !== 'unanswered' }
  }

  /**
   * 排出会话的层，并决定它的模型和推理强度。
   * @param situation - 设置和会话的位置。
   * @param state - 会话的模型状态。
   * @returns 会话的层、解析结果、应当使用的模型和跳过的值。
   */
  async model(situation: Situation, state: ModelState): Promise<ModelPlan> {
    const plan = await this.plan(situation, ownRoute(state), state.current)
    const { route, answered } = plan
    const resolved = resolveDefaults(plan.layers)
    const { model, reasoningEffort } = resolved
    const unchanged: ModelPlan = { ...plan, resolved, model: unchangedModel(state.applied) }
    // 目录回答之后会再次应用；在那之前，模型和推理强度保持原样。
    if (!answered) return unchanged
    const effort = isGiven(reasoningEffort) ? reasoningEffort?.value : undefined
    const reading = effort !== undefined || state.recorded ? await this.reasoning.read(route) : { value: undefined }
    const problem = effort === undefined ? undefined : effortProblem(route, effort, reading)
    const skipped = effort === undefined || problem === undefined
      ? plan.skipped
      : [...plan.skipped, { field: 'reasoningEffort' as const, value: effort, sources: sourcesOf(reasoningEffort), ...problem }]
    if (reading === undefined) return { ...unchanged, answered: false, skipped }
    return {
      ...plan,
      skipped,
      resolved,
      model: followModel(state, {
        route,
        routeGiven: isGiven(model) && model !== undefined && sameRoute(model.value, route),
        effort: problem === undefined ? reasoningEffort?.value : undefined,
        effortGiven: effort !== undefined && problem === undefined,
        defaultEffort: 'value' in reading ? reading.value?.defaultEffort : undefined,
      }),
    }
  }

  /**
   * 逐个检查参与解析的套件，不能使用的让给更低的层。
   * @param situation - 设置和会话的位置。
   * @param route - 会话已经确定的模型；省略时由各层决定。
   * @returns 会话的层和跳过的套件。
   */
  async usable(situation: Situation, route?: ModelRoute): Promise<UsablePlan> {
    const { data, appliedKit } = situation
    const place = route === undefined ? situation.place : { ...situation.place, route }
    const checked = new Set(appliedKit === undefined ? [] : [appliedKit])
    const problems = new Map<string, KitProblem>()
    for (;;) {
      const unusableKits = [...problems.keys()]
      const planned = planLayers(data, { ...place, unusableKits })
      const used = new Set(planned.layers.flatMap(({ via }) => via ?? []))
      const next = Object.entries(data.kits).find(([id]) => used.has(id) && !checked.has(id))
      if (next === undefined) return { ...planned, unusableKits, skipped: skippedKits(planned.layers, problems) }
      const [id, expansion] = next
      checked.add(id)
      const problem = await this.kits.problemOf(expansion, place.workspaceId, situation.draftPromptPreset)
      if (problem !== undefined) problems.set(id, problem)
    }
  }

  /** 说明模型为什么不能使用；可以使用时为 undefined。 */
  private async modelProblem(route: ModelRoute): Promise<Problem | undefined> {
    const { provider, model } = route
    const reading = await this.listed.read(route)
    if (reading === undefined) return waiting(provider)
    if ('error' in reading) {
      return { reason: 'unavailable', message: `the models of provider "${provider}" could not be read: ${errorMessage(reading.error)}` }
    }
    return reading.value ? undefined : { reason: 'unavailable', message: `model "${model}" of provider "${provider}" is not available` }
  }
}

function effortProblem(
  { provider, model }: ModelRoute, effort: string, reading: Awaited<ReturnType<BoundedReads<LlmModelReasoningInfo | undefined>['read']>>,
): Problem | undefined {
  if (reading === undefined) return waiting(provider)
  if ('error' in reading) {
    return { reason: 'unavailable', message: `the reasoning efforts of model "${model}" could not be read: ${errorMessage(reading.error)}` }
  }
  if (reading.value?.efforts.some(({ id }) => id === effort)) return undefined
  return { reason: 'unavailable', message: `model "${model}" of provider "${provider}" does not offer reasoning effort "${effort}"` }
}

function waiting(provider: string): Problem {
  return {
    reason: 'unanswered',
    message: `the models of provider "${provider}" are still being read; sessions keep their model until they arrive`,
  }
}

/** 高于生效的选择、因此本来会生效的套件。 */
function skippedKits(layers: readonly DefaultsLayer[], problems: ReadonlyMap<string, KitProblem>): readonly SkippedDefault[] {
  const winner = layers.findLastIndex(({ values, unusableKit }) => values.kit !== undefined && unusableKit === undefined)
  return layers.slice(winner + 1).flatMap(({ scope, values: { kit } }): SkippedDefault[] => {
    if (kit === undefined) return []
    const problem = problems.get(kit)
    const skipped = { field: 'kit' as const, value: kit, sources: [{ scope }] }
    const subject = `scenario kit "${kit}" of the ${scope.kind} layer`
    if (problem === undefined) {
      return [{ ...skipped, reason: 'not-stored', message: `${subject} is not stored; the next layer applies` }]
    }
    const { missing, detail } = problem
    return [{
      ...skipped,
      reason: missing.length === 0 ? 'unavailable' : 'missing-referent',
      missing,
      message: `${subject} cannot be used; the next layer applies: ${detail}`,
    }]
  })
}
