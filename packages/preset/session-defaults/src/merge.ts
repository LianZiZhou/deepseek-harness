/**
 * 逐字段合并已经排好的层，并给出每个字段的来源和冲突。
 * @module @deepseek-ai/dsh-session-defaults/merge
 */
import type {
  ContributionEffect,
  DefaultsConflict,
  DefaultsContribution,
  DefaultsField,
  DefaultsLayer,
  DefaultsSource,
  ModelRoute,
  PromptPresetDefaults,
  ResolvedDefaults,
  ResolvedField,
  SessionDefaults,
  StackMode,
  StartText,
} from './types.ts'

/** 每个字段，按界面显示的次序。 */
export const DEFAULTS_FIELDS: readonly DefaultsField[] = [
  'kit', 'agentPreset', 'permission', 'model', 'reasoningEffort', 'startText', 'promptPresets',
]

/** 相邻两段起始文本之间的分隔。 */
const START_TEXT_JOIN = '\n'

/** 一层给出的一个值，还没有判断去向。 */
interface Given<Value> extends DefaultsSource {
  readonly value: Value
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
 * 逐字段合并各层。单值字段取最高的一层，不能使用的套件除外；
 * 起始文本和提示词预设从低到高叠加，遇到 `replace` 时丢弃之前的内容。
 * @param layers - 从最低到最高的层。
 * @returns 每个有值字段的结果和来源。
 */
export function resolveDefaults(layers: readonly DefaultsLayer[]): ResolvedDefaults {
  const kit = kitField(layers)
  const agentPreset = highest(given(layers, values => values.agentPreset), Object.is)
  const permission = highest(given(layers, values => values.permission), Object.is)
  const model = highest(given(layers, values => values.model), sameRoute)
  const reasoningEffort = highest(given(layers, values => values.reasoningEffort), Object.is)
  const startText = stackText(given(layers, values => values.startText))
  const promptPresets = stackPresets(layers)
  return {
    ...kit === undefined ? {} : { kit },
    ...agentPreset === undefined ? {} : { agentPreset },
    ...permission === undefined ? {} : { permission },
    ...model === undefined ? {} : { model },
    ...reasoningEffort === undefined ? {} : { reasoningEffort },
    ...startText === undefined ? {} : { startText },
    ...promptPresets === undefined ? {} : { promptPresets },
  }
}

/**
 * 列出用户填写但没有生效的值。`default` 层被覆盖、层自己的值覆盖它所选套件的值，都是正常情况，不算冲突。
 * @param resolved - 解析结果。
 * @returns 每个有冲突的字段一项，按字段次序。
 */
export function conflictsOf(resolved: ResolvedDefaults): readonly DefaultsConflict[] {
  return DEFAULTS_FIELDS.flatMap((field) => {
    const contributions: readonly DefaultsContribution<unknown>[] = resolved[field]?.contributions ?? []
    const applied = contributions.findLast(entry => entry.effect === 'applied')
    if (applied === undefined) return []
    const overridden = contributions
      .filter(({ effect, scope }) => effect === 'overridden' && scope.kind !== 'default' && scope.kind !== applied.scope.kind)
      .map(sourceOf)
    return overridden.length === 0 ? [] : [{ field, applied: sourceOf(applied), overridden }]
  })
}

/**
 * 列出生效的值的来源。
 * @param field - 字段的解析结果。
 * @returns 从低到高的来源；字段没有值时为空。
 */
export function sourcesOf(field: ResolvedField<unknown, unknown> | undefined): readonly DefaultsSource[] {
  return field?.contributions.filter(({ effect }) => effect === 'applied').map(sourceOf) ?? []
}

function sourceOf({ scope, via }: DefaultsSource): DefaultsSource {
  return { scope, ...via === undefined ? {} : { via } }
}

/** 取出各层对一个字段给出的值，从低到高。 */
function given<Value>(layers: readonly DefaultsLayer[], read: (values: SessionDefaults) => Value | undefined): readonly Given<Value>[] {
  return layers.flatMap((layer) => {
    const value = read(layer.values)
    return value === undefined ? [] : [{ ...sourceOf(layer), value }]
  })
}

function highest<Value>(entries: readonly Given<Value>[], same: (left: Value, right: Value) => boolean): ResolvedField<Value> | undefined {
  const winner = entries.at(-1)
  if (winner === undefined) return undefined
  return { value: winner.value, contributions: entries.map(entry => ({ ...entry, effect: effectOf(entry, winner, same) })) }
}

function effectOf<Value>(entry: Given<Value>, winner: Given<Value>, same: (left: Value, right: Value) => boolean): ContributionEffect {
  if (entry === winner) return 'applied'
  return same(entry.value, winner.value) ? 'same' : 'overridden'
}

/** 套件字段跳过不能使用的套件；没有一个能使用时，结果是不使用套件。 */
function kitField(layers: readonly DefaultsLayer[]): ResolvedField<string> | undefined {
  const entries = layers.flatMap(({ scope, values: { kit }, unusableKit }) =>
    kit === undefined ? [] : [{ given: { scope, value: kit }, usable: unusableKit === undefined }])
  if (entries.length === 0) return undefined
  const winner = entries.findLast(({ usable }) => usable)?.given
  return {
    value: winner?.value ?? '',
    contributions: entries.map(({ given: entry, usable }) => ({
      ...entry, effect: usable && winner !== undefined ? effectOf(entry, winner, Object.is) : 'unavailable',
    })),
  }
}

/** 叠加的字段从最后一个 `replace` 开始生效。 */
function stacked<Value extends { readonly mode: StackMode }>(entries: readonly Given<Value>[]): {
  readonly applied: readonly Given<Value>[]
  readonly contributions: readonly DefaultsContribution<Value>[]
} {
  const from = Math.max(0, entries.findLastIndex(entry => entry.value.mode === 'replace'))
  return {
    applied: entries.slice(from),
    contributions: entries.map((entry, index) => ({ ...entry, effect: index < from ? 'overridden' : 'applied' })),
  }
}

function stackText(entries: readonly Given<StartText>[]): ResolvedField<string, StartText> | undefined {
  if (entries.length === 0) return undefined
  const { applied, contributions } = stacked(entries)
  return { value: applied.map(entry => entry.value.text).filter(text => text !== '').join(START_TEXT_JOIN), contributions }
}

/** `default` 层代表 prompt-presets 自己选择的预设，所以只有高于它的 `replace` 才会替换那些预设。 */
function stackPresets(layers: readonly DefaultsLayer[]): ResolvedField<PromptPresetDefaults> | undefined {
  const read = (values: SessionDefaults): PromptPresetDefaults | undefined => values.promptPresets
  const entries = given(layers, read)
  if (entries.length === 0) return undefined
  const { applied, contributions } = stacked(entries)
  const aboveDefault = given(layers.slice(layers.findIndex(({ scope }) => scope.kind === 'default') + 1), read)
  return {
    value: {
      mode: aboveDefault.some(({ value }) => value.mode === 'replace') ? 'replace' : 'append',
      items: [...new Set(applied.flatMap(({ value }) => value.items))],
    },
    contributions,
  }
}
