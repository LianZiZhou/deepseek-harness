/**
 * 排出某个会话参与解析的层：先定出套件和模型，再加入该模型的供应商层和模型层，并把生效套件的值放到选择它的层之下。
 * @module @deepseek-ai/dsh-session-defaults/plan
 */
import { resolveDefaults, sameRoute } from './merge.ts'
import type {
  ChosenKit,
  DefaultsBaseline,
  DefaultsContext,
  DefaultsData,
  DefaultsLayer,
  DefaultsScope,
  DefaultsScopeKind,
  KitDefaults,
  ModelRoute,
  SessionDefaults,
} from './types.ts'

/** 一次解析用到的层、套件和模型。 */
export interface PlannedLayers {
  /** 参与解析的层和生效套件给出的值，从最低到最高。 */
  readonly layers: readonly DefaultsLayer[]
  /** 供应商层和模型层依据的模型。 */
  readonly route?: ModelRoute
  /** 生效的套件；没有套件时为 undefined。 */
  readonly kit?: ChosenKit
}

/** 用户能设置的层和 `default` 层，以种类为键。 */
type Layers = Partial<Record<DefaultsScopeKind, DefaultsLayer>>

/** 一个套件给出的一组值，以及选择该套件的层。 */
interface KitEntry {
  readonly kit: ChosenKit
  readonly values: SessionDefaults
}

/**
 * 按次序排出某个会话参与解析的层。
 *
 * 第一步只看不依赖模型的层，从中选出套件，并由各层和该套件定出模型。第二步加入该模型的供应商层和模型层，重新选一次套件。
 * 模型不再重新决定：供应商层或模型层选择的套件不提供模型；第一步的套件落选时，它只留下已经定出的模型。
 * 只由项目文件选中的套件不提供权限；没有该文件时会选中的套件仍然提供它的权限，因此该文件不改变套件给出的权限。
 * @param data - 用户保存的全部层、基线和套件的值。
 * @param context - 会话的位置；`route` 是会话已经确定的模型。
 * @returns 层、所依据的模型和生效的套件。
 */
export function planLayers(
  data: DefaultsData & { readonly baseline: DefaultsBaseline }, context: DefaultsContext,
): PlannedLayers & { readonly route: ModelRoute }
/**
 * 基线值可能没有模型时，结果也可能没有模型。
 * @param data - 用户保存的全部层、基线和套件的值。
 * @param context - 会话的位置；`route` 是会话已经确定的模型。
 * @returns 层和生效的套件；定出了模型时还有所依据的模型。
 */
export function planLayers(data: DefaultsData, context: DefaultsContext): PlannedLayers
export function planLayers(data: DefaultsData, context: DefaultsContext): PlannedLayers {
  const place = placeLayers(data, context)
  const first = arrange(data, context, place)
  const decided = resolveDefaults(first.layers).model
  const route = context.route ?? decided?.value
  if (route === undefined) return first
  const decidedByKit = decided?.contributions.some(({ effect, via }) => effect === 'applied' && via !== undefined)
  const provider = data.settings.providers[route.provider]
  const model = provider?.models?.[route.model]
  const final = arrange(data, context, {
    ...place,
    default: { scope: { kind: 'default' }, values: baselineFor(data.baseline, route) },
    ...provider?.defaults === undefined ? {} : {
      provider: layerOf(data, context, { kind: 'provider', provider: route.provider }, provider.defaults),
    },
    ...model === undefined ? {} : { model: layerOf(data, context, { kind: 'model', ...route }, model) },
  }, decidedByKit ? first.kit : undefined)
  return { ...final, route }
}

/** 不依赖模型的层。 */
function placeLayers(data: DefaultsData, context: DefaultsContext): Layers {
  const { settings, sharedKits, baseline } = data
  const { groupId, workspaceId } = context
  const group = groupId === undefined ? undefined : settings.groups[groupId]
  const shared = workspaceId === undefined ? undefined : sharedKits[workspaceId]
  const own = workspaceId === undefined ? undefined : settings.workspaces[workspaceId]
  const workspace = shared === undefined ? own : { kit: shared, ...own }
  return {
    default: { scope: { kind: 'default' }, values: baseline },
    user: layerOf(data, context, { kind: 'user' }, settings.user),
    ...groupId === undefined || group === undefined ? {} : { group: layerOf(data, context, { kind: 'group', groupId }, group) },
    ...workspaceId === undefined || workspace === undefined ? {} : {
      workspace: layerOf(data, context, { kind: 'workspace', workspaceId }, workspace),
    },
  }
}

function layerOf(
  { kits }: DefaultsData, { unusableKits = [] }: DefaultsContext, scope: DefaultsScope, values: SessionDefaults,
): DefaultsLayer {
  const { kit } = values
  const usable = kit === undefined || kit === '' || (kits[kit] !== undefined && !unusableKits.includes(kit))
  return { scope, values, ...usable ? {} : { unusableKit: true } }
}

/** 按次序排好各层，选出套件，并把套件的值插入到选择它的层之下。`decidedModel` 是已经定出模型的套件。 */
function arrange(data: DefaultsData, context: DefaultsContext, layers: Layers, decidedModel?: ChosenKit): PlannedLayers {
  const ordered = data.settings.order.flatMap((kind) => {
    const layer = layers[kind]
    return layer === undefined ? [] : [layer]
  })
  if (context.kit !== undefined) ordered.push(layerOf(data, context, { kind: 'session' }, { kit: context.kit }))
  const kit = chosenKit(data, ordered)
  const entries = kitEntries(data, ordered, kit, decidedModel)
  return {
    layers: ordered.flatMap(layer => [
      ...entries.filter(entry => entry.kit.scope.kind === layer.scope.kind)
        .map(entry => ({ scope: layer.scope, via: entry.kit.id, values: entry.values })),
      layer,
    ]),
    ...kit === undefined ? {} : { kit },
  }
}

/** 最高的一层所选择的、可以使用的套件；它明确不使用套件时没有结果。 */
function chosenKit({ settings }: DefaultsData, layers: readonly DefaultsLayer[]): ChosenKit | undefined {
  const layer = layers.findLast(({ values, unusableKit }) => values.kit !== undefined && unusableKit === undefined)
  if (layer?.values.kit === undefined || layer.values.kit === '') return undefined
  const { scope, values: { kit: id } } = layer
  return { id, scope, fromSharedFile: scope.kind === 'workspace' && settings.workspaces[scope.workspaceId]?.kit === undefined }
}

/** 生效套件的值，以及落选的套件仍然留下的值。 */
function kitEntries(
  data: DefaultsData, layers: readonly DefaultsLayer[], kit: ChosenKit | undefined, decidedModel: ChosenKit | undefined,
): readonly KitEntry[] {
  const entries: KitEntry[] = []
  if (kit !== undefined) {
    const { model, permission, ...rest } = valuesOf(data, kit)
    const followsModel = kit.scope.kind === 'provider' || kit.scope.kind === 'model'
    entries.push({
      kit,
      values: {
        ...rest,
        ...model === undefined || followsModel ? {} : { model },
        ...permission === undefined || kit.fromSharedFile ? {} : { permission },
      },
    })
  }
  if (decidedModel !== undefined && decidedModel.scope.kind !== kit?.scope.kind) {
    const { model } = valuesOf(data, decidedModel)
    entries.push({ kit: decidedModel, values: { ...model === undefined ? {} : { model } } })
  }
  if (kit?.fromSharedFile) {
    const without = chosenKit(data, layers.filter(({ scope }) => scope.kind !== 'workspace'))
    const permission = without === undefined ? undefined : valuesOf(data, without).permission
    if (without !== undefined && permission !== undefined) entries.push({ kit: without, values: { permission } })
  }
  return entries
}

/** 把套件的值换成一层的字段。套件的提示词预设总是添加，不替换更低的层。 */
function valuesOf({ kits }: DefaultsData, { id }: ChosenKit): SessionDefaults {
  const { promptTemplates, ...values } = kits[id] as KitDefaults
  return { ...values, ...promptTemplates.length === 0 ? {} : { promptPresets: { mode: 'append', items: promptTemplates } } }
}

/** 默认的推理强度只属于默认模型，换成别的模型后不再沿用。 */
function baselineFor(baseline: SessionDefaults, route: ModelRoute): SessionDefaults {
  if (baseline.model !== undefined && sameRoute(baseline.model, route)) return baseline
  const { reasoningEffort: _reasoningEffort, ...rest } = baseline
  return rest
}
