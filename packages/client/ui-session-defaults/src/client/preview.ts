/** 预览：按所选的工作区和模型算出聊天框会显示什么、每个值来自哪一层。合并规则全部来自 Host 使用的同一个解析函数。 */
import { conflictsOf, planLayers, resolveDefaults, sameRoute } from '@deepseek-ai/dsh-session-defaults/resolve'
import type {
  ContributionEffect, DefaultsBaseline, DefaultsData, DefaultsScope, DefaultsScopeKind, DefaultsSource, EditableScope, ModelRoute,
  ResolvedDefaults,
} from '@deepseek-ai/dsh-session-defaults/types'
import type { WorkspaceGroupId, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { layerShortName, modelAt, modelName, sourceName, type Copy, type DefaultsCatalog, type ValueName } from './catalog.ts'
import { FIELDS } from './fields.ts'
import { COMPOSER_FIELDS, scopeKey, sourceKey, type LayerField, type MenuField } from './layers.ts'

/** 预览的会话所在的位置；`route` 是假设会话换用的模型，不写入设置。 */
export interface PreviewContext {
  readonly workspaceId?: WorkspaceId
  readonly groupId?: WorkspaceGroupId
  readonly route?: ModelRoute
}

/** 一层或它选择的套装给出的一个值。 */
export interface ValueSource extends ValueName, DefaultsSource {
  readonly key: string
  /** 给出值的层的标识；值由层自己填写时与 `key` 相同。 */
  readonly layerKey: string
  /** 来源的名称。 */
  readonly layer: string
  readonly effect: ContributionEffect
  /** 对应的菜单项 id。 */
  readonly id: string
}

/** 层列表的一行；预览的位置没有这一层的对象时没有 `scope`。 */
export interface LayerRow {
  readonly kind: DefaultsScopeKind
  readonly scope?: DefaultsScope
  readonly key?: string
  readonly name: string
}

/** 每个字段的来源，从最低到最高。 */
export type LayerSources = Readonly<Record<LayerField, readonly ValueSource[]>>

/** 聊天框预览的全部内容。 */
export interface ComposerPreview {
  /** 从最高到最低。 */
  readonly rows: readonly LayerRow[]
  readonly sources: LayerSources
  /** 会话使用的模型。 */
  readonly route: ModelRoute
  /** 会话实际使用、但不是由来源给出的值，例如假设会话换用的模型；没有时控件显示生效的来源。 */
  readonly actual: Partial<Readonly<Record<MenuField, ValueName>>>
  /** 各层选出的模型已不在目录里时，它的名称和改用的模型。 */
  readonly missing?: { readonly model: string; readonly fallback: string }
}

/** 没有用上的值，按盖住它的来源归组。 */
export interface UnusedGroup {
  readonly source: DefaultsSource
  readonly fields: readonly LayerField[]
  /** 把正在编辑的层提到最上面也不能改变结果，例如生效的套装列出了技能。 */
  readonly fixed?: true
}

/** 计算预览所需的数据。 */
export interface PreviewInput {
  /** 各层、基线和套装的值。 */
  readonly data: DefaultsData & { readonly baseline: DefaultsBaseline }
  readonly context: PreviewContext
  readonly catalog: DefaultsCatalog
}

/**
 * 算出聊天框预览。
 * @param input - 各层的数据、预览的位置和目录。
 * @param t - 文案。
 * @returns 预览内容。
 */
export function previewOf(input: PreviewInput, t: Copy): ComposerPreview {
  const { context, catalog } = input
  const { layers, route, missing } = plan(input)
  return {
    rows: rowsOf({ order: input.data.settings.order, context, catalog }, route, t),
    sources: composerSources(resolveDefaults(layers), route, catalog, t),
    route,
    actual: context.route === undefined ? {} : { model: modelName(catalog, route) },
    ...missing === undefined ? {} : {
      missing: { model: modelName(catalog, missing).text, fallback: modelName(catalog, route).text },
    },
  }
}

/**
 * 把解析结果里各字段的来源换成要显示的内容；技能和 MCP 服务器不在解析结果里，由 {@link withCapabilities} 补上。
 * @param resolved - 解析结果。
 * @param route - 会话使用的模型。
 * @param catalog - 页面目录。
 * @param t - 文案。
 * @returns 每个字段的来源。
 */
export function composerSources(resolved: ResolvedDefaults, route: ModelRoute, catalog: DefaultsCatalog, t: Copy): LayerSources {
  const sourcesOf = (field: MenuField): readonly ValueSource[] => (resolved[field]?.contributions ?? []).flatMap((contribution) => {
    const { effect, scope, value, via } = contribution
    const id = FIELDS[field].idOf({ [field]: value })
    /* v8 ignore next -- 来源总是带着这个字段的值。 */
    if (id === undefined) return []
    return [{
      ...FIELDS[field].nameOf(id, catalog, route), effect, id, scope, ...via === undefined ? {} : { via },
      key: sourceKey(contribution), layerKey: scopeKey(scope), layer: sourceName(contribution, catalog, t),
    }]
  })
  const values = Object.fromEntries([...COMPOSER_FIELDS, 'kit' as const].map(field => [field, sourcesOf(field)])) as Record<
    MenuField, readonly ValueSource[]>
  const promptPresets = (resolved.promptPresets?.contributions ?? []).map((contribution): ValueSource => {
    const { effect, scope, value: { items, mode }, via } = contribution
    const names = items.map(id => catalog.prompts?.nameOf(id).text ?? id)
    return {
      text: names.length === 0 ? t('prompts.none') : names.join(t('list.separator')), short: `${mode === 'append' ? '+' : '='}${items.length}`,
      usable: true, effect, id: '', scope, ...via === undefined ? {} : { via },
      key: sourceKey(contribution), layerKey: scopeKey(scope), layer: sourceName(contribution, catalog, t),
    }
  })
  return { ...values, promptPresets, skills: [], mcp: [] }
}

/**
 * 列出每一层在预览位置上的对象。
 * @param input - 从最低到最高的次序、预览的位置和目录。
 * @param route - 会话使用的模型。
 * @param t - 文案。
 * @returns 从最高到最低的层。
 */
export function rowsOf(
  input: Pick<PreviewInput, 'context' | 'catalog'> & { readonly order: readonly DefaultsScopeKind[] }, route: ModelRoute, t: Copy,
): readonly LayerRow[] {
  const { order, context, catalog } = input
  return [...order].reverse().map((kind) => {
    const scope = scopeIn(kind, context, route)
    if (scope === undefined) return { kind, name: t(`layer.${kind}`) }
    return { kind, scope, key: scopeKey(scope), name: layerShortName(scope, catalog, t) }
  })
}

/**
 * 找出实际生效的来源；开场文字叠加时是最上面的一段。
 * @param sources - 一个字段的来源。
 * @returns 生效的来源；没有任何一层设过时为 undefined。
 */
export function appliedSource(sources: readonly ValueSource[]): ValueSource | undefined {
  return sources.findLast(({ effect }) => effect === 'applied')
}

/**
 * 找出被生效值盖住的来源；默认层总是会被盖住，不计入。
 * @param sources - 一个字段的来源。
 * @returns 被盖住的来源。
 */
export function overriddenSources(sources: readonly ValueSource[]): readonly ValueSource[] {
  return sources.filter(({ effect, scope }) => effect === 'overridden' && scope.kind !== 'default')
}

/**
 * 列出一层设了却没有用上的字段。
 * @param input - 各层的数据、预览的位置和目录。
 * @param scope - 正在编辑的层。
 * @returns 按盖住它的层归组。
 */
export function unusedOf(input: PreviewInput, scope: DefaultsScope): readonly UnusedGroup[] {
  const key = scopeKey(scope)
  const lost = conflictsOf(resolveDefaults(plan(input).layers)).flatMap(({ applied, field, overridden }) => {
    return overridden.some(entry => sourceKey(entry) === key) ? [{ applied, field }] : []
  })
  return Array.from(Map.groupBy(lost, ({ applied }) => sourceKey(applied)).values(), entries => ({
    source: (entries[0] as typeof entries[number]).applied,
    fields: entries.map(({ field }) => field),
  }))
}

/**
 * 找出工作区所在的预览位置。
 * @param catalog - 页面目录。
 * @param workspaceId - 工作区；没有时不带位置。
 * @returns 工作区和它的分组。
 */
export function placeOf(catalog: DefaultsCatalog, workspaceId: WorkspaceId | undefined): PreviewContext {
  if (workspaceId === undefined) return {}
  const group = catalog.groups.find(({ workspaceIds }) => workspaceIds.includes(workspaceId))
  return { workspaceId, ...group === undefined ? {} : { groupId: group.id } }
}

/**
 * 选中一层后，把预览移到这一层会参与的位置。
 * @param input - 各层的数据、当前的位置和目录。
 * @param scope - 选中的层。
 * @returns 新的位置。
 */
export function contextFor(input: PreviewInput, scope: EditableScope): PreviewContext {
  const { catalog, context } = input
  const { route: _route, ...place } = context
  const followed = (): ModelRoute => plan({ ...input, context: place }).route
  switch (scope.kind) {
    case 'user': return context
    case 'workspace': return placeOf(catalog, scope.workspaceId)
    case 'group': {
      if (context.groupId === scope.groupId) return context
      const first = catalog.groups.find(({ id }) => id === scope.groupId)?.workspaceIds[0]
      return { ...placeOf(catalog, first), groupId: scope.groupId }
    }
    case 'provider': {
      if (context.route?.provider === scope.provider) return context
      if (followed().provider === scope.provider) return place
      const first = catalog.providers?.find(({ id }) => id === scope.provider)?.models[0]
      return { ...place, route: { provider: scope.provider, model: first?.id ?? '' } }
    }
    case 'model': {
      const { provider, model } = scope
      return sameRoute(followed(), { provider, model }) ? place : { ...place, route: { provider, model } }
    }
  }
}

/**
 * 得出某一类层在预览位置上的对象。
 * @param kind - 层的种类。
 * @param context - 预览的位置。
 * @param route - 会话使用的模型。
 * @returns 层；这个位置没有对应的工作区或分组时为 undefined。
 */
export function scopeIn(kind: DefaultsScopeKind, context: PreviewContext, route: ModelRoute): DefaultsScope | undefined {
  switch (kind) {
    case 'default':
    case 'user': return { kind }
    case 'group': return context.groupId === undefined ? undefined : { kind, groupId: context.groupId }
    case 'workspace': return context.workspaceId === undefined ? undefined : { kind, workspaceId: context.workspaceId }
    case 'provider': return { kind, provider: route.provider }
    case 'model': return { kind, provider: route.provider, model: route.model }
  }
}

/** 与 Host 相同：各层选出的模型不可用时，按默认模型重新排。 */
function plan(
  { data, context: place, catalog }: PreviewInput,
): ReturnType<typeof planLayers> & { route: ModelRoute; missing?: ModelRoute } {
  const context = { ...place, ...catalog.kits === undefined ? {} : { unusableKits: catalog.kits.unusable } }
  const planned = planLayers(data, context)
  const { route } = planned
  const { model: fallback } = data.baseline
  // 目录还没有读到时，不能断定模型已经不在了。
  const usable = catalog.providers === undefined || modelAt(catalog, route) !== undefined
  if (context.route !== undefined || usable || sameRoute(route, fallback)) return planned
  return { ...planLayers(data, { ...context, route: fallback }), missing: route }
}
