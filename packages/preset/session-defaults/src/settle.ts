/**
 * 决定一个空白会话的各个值应当怎样跟随各层。
 * 会话的当前值等于各层上次给出的值时跟随，否则说明用户在该会话里自己改过，保持不变。
 * 纯函数，读写会话由服务完成。
 */
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { brandString } from '@deepseek-ai/dsh-brand'
import { sameRoute } from './resolve.ts'
import type { AppliedDefaults, ModelRoute, ResolvedField, SessionDefaults } from './types.ts'

/**
 * 判断一个字段的结果是否来自用户填写的层。
 * @param field - 字段的解析结果。
 * @returns 生效的值中有一个不属于 `default` 层时为 true。
 */
export function isGiven(field: ResolvedField<unknown, unknown> | undefined): boolean {
  return field?.contributions.some(({ effect, scope }) => effect === 'applied' && scope.kind !== 'default') ?? false
}

/** 会话模式或权限的跟随结果。 */
export interface FollowedChoice {
  /** 应当记录的值。 */
  readonly applied?: string
  /** 需要写入会话的值。 */
  readonly write?: string
}

/**
 * 保留上次的记录，什么都不写入。
 * @param previous - 上次记录的值。
 * @returns 只含该记录的结果。
 */
export function unchanged(previous: string | undefined): FollowedChoice {
  return previous === undefined ? {} : { applied: previous }
}

/**
 * 决定会话模式或权限。
 * @param choice - `target` 是各层给出的可用值，没有可用值时缺省；`given` 表示它来自用户填写的层；
 * `current` 是会话的当前值；`previous` 是上次记录的值；`initial` 是会话没有记录时视为未改动的值。
 * @returns 应当记录和写入的值。
 */
export function followChoice(choice: {
  readonly target: string | undefined
  readonly given: boolean
  readonly current: string | null
  readonly previous: string | undefined
  readonly initial: string | null | undefined
}): FollowedChoice {
  const { target, given, current, previous, initial } = choice
  if (target === undefined || (!given && previous === undefined)) return unchanged(previous)
  if (current === target) return { applied: target }
  if (current !== (previous ?? initial)) return { applied: previous ?? target }
  return { applied: target, write: target }
}

/** 会话的模型状态。 */
export interface ModelState {
  /** 会话的当前模型；没有任何模型时缺省。 */
  readonly current: Readonly<ModelSelection> | undefined
  /** 会话是否记录过模型。 */
  readonly recorded: boolean
  readonly applied: AppliedDefaults
  readonly baseline: SessionDefaults
}

/**
 * 读出用户在会话里自己选的模型，以及创建时由调用方明确指定的模型。
 * @param state - 会话的模型状态。
 * @returns 该模型；会话仍跟随各层时为 undefined。
 */
export function ownRoute(state: ModelState): ModelRoute | undefined {
  const { current, recorded, applied, baseline } = state
  if (current === undefined) return undefined
  const expected = applied.model ?? (recorded ? undefined : baseline.model)
  return expected !== undefined && sameRoute(current, expected) ? undefined : { provider: current.provider, model: current.model }
}

/** 各层为某个模型给出的选择。 */
export interface ModelTarget {
  readonly route: ModelRoute
  /** 模型来自用户填写的层。 */
  readonly routeGiven: boolean
  /** 各层给出的、该模型支持的推理强度。 */
  readonly effort: string | undefined
  /** 推理强度来自用户填写的层。 */
  readonly effortGiven: boolean
  /** 模型自己的默认推理强度；选择模型的界面会把它一并写入会话。 */
  readonly defaultEffort: string | undefined
}

/** 模型和推理强度的跟随结果。 */
export interface FollowedModel {
  readonly applied: Pick<AppliedDefaults, 'model' | 'reasoningEffort'>
  /** 需要选中的模型；没有改动时缺省。 */
  readonly write?: ModelSelection
}

/**
 * 保留上次记录的模型和推理强度，什么都不写入。
 * @param applied - 上次的记录。
 * @returns 只含该记录的结果。
 */
export function unchangedModel(applied: AppliedDefaults): FollowedModel {
  const { model, reasoningEffort } = applied
  return { applied: { ...model === undefined ? {} : { model }, ...reasoningEffort === undefined ? {} : { reasoningEffort } } }
}

/**
 * 决定模型和推理强度。
 * @param state - 会话的模型状态。
 * @param target - 各层给出的选择；用户自己选了模型时，`route` 就是那个模型。
 * @returns 应当记录和写入的值。
 */
export function followModel(state: ModelState, target: ModelTarget): FollowedModel {
  const { current, recorded, applied, baseline } = state
  const { route, routeGiven, effortGiven } = target
  const own = ownRoute(state) !== undefined
  const given = routeGiven || effortGiven
  if (!given && applied.model === undefined && applied.reasoningEffort === undefined) return { applied: {} }

  const stays = current !== undefined && sameRoute(current, route)
  const recordedEffort = applied.reasoningEffort
  const last = stays && recordedEffort !== undefined && sameRoute(recordedEffort, route) ? recordedEffort.effort : undefined
  const inherited = recorded ? [] : [baseline.reasoningEffort]
  const untouched: readonly (string | undefined)[] = last === undefined ? [undefined, target.defaultEffort, ...inherited] : [last]
  const effortOwn = stays && !untouched.includes(current.reasoningEffort)
  const keepsEffort = effortOwn || (stays && !effortGiven && last === undefined)
  const selected = keepsEffort ? current.reasoningEffort : target.effort
  const writes = !stays || selected !== current.reasoningEffort || (!recorded && !own)
  const model = own ? applied.model : { provider: route.provider, model: route.model }
  const effort = effortOwn || (keepsEffort && !writes) ? last : selected
  return {
    applied: {
      ...model === undefined ? {} : { model },
      ...effort === undefined ? {} : { reasoningEffort: { provider: route.provider, model: route.model, effort } },
    },
    ...writes ? { write: selectionOf(route, selected) } : {},
  }
}

function selectionOf(route: ModelRoute, effort: string | undefined): ModelSelection {
  return {
    provider: route.provider,
    model: route.model,
    ...effort === undefined ? {} : { reasoningEffort: brandString<ReasoningEffortId>(effort) },
  }
}
