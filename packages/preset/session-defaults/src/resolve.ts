/**
 * 分层默认值的解析：排出参与的层，逐字段合并，并给出每个字段的来源和冲突。
 * 纯函数，不依赖 Cordis，Host 应用默认值和客户端预览调用同一份实现。
 * @module @deepseek-ai/dsh-session-defaults/resolve
 */
import type {
  ContributionEffect,
  DefaultsBaseline,
  DefaultsConflict,
  DefaultsContext,
  DefaultsContribution,
  DefaultsField,
  DefaultsLayer,
  DefaultsScopeKind,
  ModelRoute,
  ResolvedDefaults,
  ResolvedField,
  SessionDefaults,
  SessionDefaultsSettings,
  StartText,
} from './types.ts'

export { DEFAULT_ORDER, hasDefaults, isEmptyLayer, orderProblem, tidySettings } from './settings.ts'

/** 每个字段，按界面显示的次序。 */
export const DEFAULTS_FIELDS: readonly DefaultsField[] = ['agentPreset', 'permission', 'model', 'reasoningEffort', 'startText']

/** 相邻两段起始文本之间的分隔。 */
const START_TEXT_JOIN = '\n'

/**
 * 一次解析用到的层和模型。
 */
export interface PlannedLayers {
  /** 参与解析的层，从最低到最高。 */
  readonly layers: readonly DefaultsLayer[]
  /** 供应商层和模型层依据的模型。 */
  readonly route?: ModelRoute
}

/**
 * 判断两个模型是否相同。
 * @param left - 一个模型。
 * @param right - 另一个模型。
 * @returns 供应商和模型 id 都相同时为 true。
 */
export function sameRoute(left: ModelRoute, right: ModelRoute): boolean {
  return left.provider === right.provider && left.model === right.model
}

/**
 * 按次序排出某个会话参与解析的层。
 * 先由不依赖模型的层定出模型，再加入该模型的供应商层和模型层。
 * @param settings - 用户保存的全部层。
 * @param baseline - 部署和现有设置给出的值。
 * @param context - 会话的位置；`route` 是会话已经确定的模型。
 * @returns 层和所依据的模型。
 */
export function planLayers(settings: SessionDefaultsSettings, baseline: DefaultsBaseline, context: DefaultsContext): Required<PlannedLayers>
/**
 * 基线值可能没有模型时，结果也可能没有模型。
 * @param settings - 用户保存的全部层。
 * @param baseline - 部署和现有设置给出的值。
 * @param context - 会话的位置；`route` 是会话已经确定的模型。
 * @returns 层；定出了模型时还有所依据的模型。
 */
export function planLayers(settings: SessionDefaultsSettings, baseline: SessionDefaults, context: DefaultsContext): PlannedLayers
export function planLayers(settings: SessionDefaultsSettings, baseline: SessionDefaults, context: DefaultsContext): PlannedLayers {
  const { groupId, workspaceId } = context
  const group = groupId === undefined ? undefined : settings.groups[groupId]
  const workspace = workspaceId === undefined ? undefined : settings.workspaces[workspaceId]
  const place: Partial<Record<DefaultsScopeKind, DefaultsLayer>> = {
    default: { scope: { kind: 'default' }, values: baseline },
    user: { scope: { kind: 'user' }, values: settings.user },
    ...groupId === undefined || group === undefined ? {} : { group: { scope: { kind: 'group', groupId }, values: group } },
    ...workspaceId === undefined || workspace === undefined ? {} : { workspace: { scope: { kind: 'workspace', workspaceId }, values: workspace } },
  }
  const route = context.route ?? resolveDefaults(inOrder(settings.order, place)).model?.value
  if (route === undefined) return { layers: inOrder(settings.order, place) }
  const provider = settings.providers[route.provider]
  const model = provider?.models?.[route.model]
  return {
    layers: inOrder(settings.order, {
      ...place,
      default: { scope: { kind: 'default' }, values: baselineFor(baseline, route) },
      ...provider?.defaults === undefined ? {} : { provider: { scope: { kind: 'provider', provider: route.provider }, values: provider.defaults } },
      ...model === undefined ? {} : { model: { scope: { kind: 'model', ...route }, values: model } },
    }),
    route,
  }
}

/**
 * 逐字段合并各层。单值字段取最高的一层；起始文本从低到高叠加，遇到 `replace` 时丢弃之前的内容。
 * @param layers - 从最低到最高的层。
 * @returns 每个有值字段的结果和来源。
 */
export function resolveDefaults(layers: readonly DefaultsLayer[]): ResolvedDefaults {
  const agentPreset = highest(layers, values => values.agentPreset, Object.is)
  const permission = highest(layers, values => values.permission, Object.is)
  const model = highest(layers, values => values.model, sameRoute)
  const reasoningEffort = highest(layers, values => values.reasoningEffort, Object.is)
  const startText = stackText(layers)
  return {
    ...agentPreset === undefined ? {} : { agentPreset },
    ...permission === undefined ? {} : { permission },
    ...model === undefined ? {} : { model },
    ...reasoningEffort === undefined ? {} : { reasoningEffort },
    ...startText === undefined ? {} : { startText },
  }
}

/**
 * 列出用户填写但没有生效的值。`default` 层被覆盖是正常情况，不算冲突。
 * @param resolved - 解析结果。
 * @returns 每个有冲突的字段一项，按字段次序。
 */
export function conflictsOf(resolved: ResolvedDefaults): readonly DefaultsConflict[] {
  return DEFAULTS_FIELDS.flatMap((field) => {
    const contributions: readonly DefaultsContribution<unknown>[] = resolved[field]?.contributions ?? []
    const applied = contributions.findLast(entry => entry.effect === 'applied')
    const overridden = contributions.filter(entry => entry.effect === 'overridden' && entry.scope.kind !== 'default').map(entry => entry.scope)
    return applied === undefined || overridden.length === 0 ? [] : [{ field, applied: applied.scope, overridden }]
  })
}

/** 按次序取出存在的层。 */
function inOrder(order: readonly DefaultsScopeKind[], layers: Partial<Record<DefaultsScopeKind, DefaultsLayer>>): DefaultsLayer[] {
  return order.flatMap((kind) => {
    const layer = layers[kind]
    return layer === undefined ? [] : [layer]
  })
}

/** 默认的推理强度只属于默认模型，换成别的模型后不再沿用。 */
function baselineFor(baseline: SessionDefaults, route: ModelRoute): SessionDefaults {
  if (baseline.model !== undefined && sameRoute(baseline.model, route)) return baseline
  const { reasoningEffort: _reasoningEffort, ...rest } = baseline
  return rest
}

function highest<Value>(
  layers: readonly DefaultsLayer[],
  read: (values: SessionDefaults) => Value | undefined,
  same: (left: Value, right: Value) => boolean,
): ResolvedField<Value> | undefined {
  const given = layers.flatMap(({ scope, values }) => {
    const value = read(values)
    return value === undefined ? [] : [{ scope, value }]
  })
  const winner = given.at(-1)
  if (winner === undefined) return undefined
  const effectOf = (entry: typeof winner): ContributionEffect => {
    if (entry === winner) return 'applied'
    return same(entry.value, winner.value) ? 'same' : 'overridden'
  }
  return { value: winner.value, contributions: given.map(entry => ({ ...entry, effect: effectOf(entry) })) }
}

function stackText(layers: readonly DefaultsLayer[]): ResolvedField<string, StartText> | undefined {
  const given = layers.flatMap(({ scope, values }) => values.startText === undefined ? [] : [{ scope, value: values.startText }])
  if (given.length === 0) return undefined
  const from = Math.max(0, given.findLastIndex(entry => entry.value.mode === 'replace'))
  return {
    value: given.slice(from).map(entry => entry.value.text).filter(text => text !== '').join(START_TEXT_JOIN),
    contributions: given.map((entry, index) => ({ ...entry, effect: index < from ? 'overridden' : 'applied' })),
  }
}
