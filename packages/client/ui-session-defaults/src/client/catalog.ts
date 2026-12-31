/** 页面可选的值和它们的名称，由已经服务聊天框的几份目录拼成；组件只读这份数据。 */
import type { ModelCatalogState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { PermissionCatalogState, PermissionDefaultChoice, PermissionModeOption } from '@deepseek-ai/dsh-client-ui-permission-presets/client'
import type { DefaultsScope, DefaultsSource, ModelRoute, SessionDefaultsView } from '@deepseek-ai/dsh-session-defaults/types'
import type { WorkspaceGroupId, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type { Glyph } from './layers.ts'
import type { ItemNames } from './names.ts'
import type { SessionDefaultsKey } from './locales.ts'
import type { SessionModeRoster } from './slot-contract.ts'

/** 本页的文案函数。 */
export type Copy = (key: SessionDefaultsKey, params?: Record<string, string | number>) => string

/** “不使用套装”的菜单项 id；套装的 id 不含冒号。 */
export const NO_KIT = ':none'

/** 菜单里的一项。 */
export interface Choice {
  readonly id: string
  readonly label: string
  readonly badge?: string
  /** 名称右侧的说明，例如不能使用的原因。 */
  readonly note?: string
  readonly icon?: Glyph
  readonly disabled?: boolean
}

/** 一组菜单项；没有标题时直接列出。 */
export interface ChoiceGroup {
  readonly id: string
  readonly label?: string
  readonly choices: readonly Choice[]
}

/** 一个值的显示方式。 */
export interface ValueName {
  readonly text: string
  /** 层列表里用的短名称。 */
  readonly short: string
  /** 聊天框控件上的图标；没有时用字段图标。 */
  readonly icon?: Glyph
  /** 目录已读到、且其中没有这个值时为 false。 */
  readonly usable: boolean
}

/** 供应商和它的模型。 */
export interface ProviderEntry {
  readonly id: string
  readonly name: string
  readonly models: readonly {
    readonly id: string
    readonly name: string
    readonly efforts: readonly { readonly id: string; readonly name: string }[]
  }[]
}

/** 一个工作区或分组。 */
export interface PlaceEntry<Id extends string> {
  readonly id: Id
  readonly name: string
}

/** 页面用到的全部名称和选项。 */
export interface DefaultsCatalog {
  readonly modes: { readonly choices: readonly Choice[]; readonly nameOf: (id: string) => ValueName }
  readonly permissions: { readonly choices: readonly Choice[]; readonly nameOf: (id: string) => ValueName }
  /** 模型目录还没有读到时为 undefined。 */
  readonly providers: readonly ProviderEntry[] | undefined
  readonly workspaces: readonly PlaceEntry<WorkspaceId>[]
  readonly groups: readonly (PlaceEntry<WorkspaceGroupId> & { readonly workspaceIds: readonly WorkspaceId[] })[]
  /** 场景套装；没有这项功能，或者没有要求显示它时为 undefined。 */
  readonly kits?: {
    readonly choices: readonly ChoiceGroup[]
    readonly nameOf: (id: string) => ValueName
    /** 在预览的位置不能使用的套装。 */
    readonly unusable: readonly string[]
  }
  /** 提示词预设，按应用次序；没有这项功能，或者没有要求显示它时为 undefined。 */
  readonly prompts?: { readonly choices: readonly Choice[]; readonly nameOf: (id: string) => ValueName }
}

/** 拼出 {@link DefaultsCatalog} 所需的各份目录。 */
export interface CatalogSources {
  readonly modes: SessionModeRoster
  readonly modeName: (id: string) => string
  readonly permissions: PermissionCatalogState
  readonly permissionChoice: (option: PermissionModeOption) => PermissionDefaultChoice
  readonly models: ModelCatalogState
  readonly workspaces: readonly { readonly workspaceId: WorkspaceId; readonly title: string }[]
  readonly groups: SessionDefaultsView['groups']
  /** 套装和提示词预设的名单；只编辑聊天框字段的部件不需要。 */
  readonly items?: { readonly names: ItemNames; readonly t: Copy }
}

/**
 * 拼出页面的选项和名称。
 * @param sources - 各份目录的当前值。
 * @returns 组件读取的数据。
 */
export function buildCatalog(sources: CatalogSources): DefaultsCatalog {
  const { modes, modeName, models, groups, workspaces } = sources
  const permissions = sources.permissions.value?.defaultOptions.map(option => sources.permissionChoice(option))
  return {
    modes: {
      choices: modes.offered.map(({ id }) => ({ id, label: modeName(id) })),
      nameOf: id => named(modeName(id), modes.status !== 'ready' || modes.options.some(option => option.id === id)),
    },
    permissions: {
      choices: (permissions ?? []).map(({ id, label, badge, icons, selectable }) => ({
        id, label, disabled: !selectable,
        ...badge === undefined ? {} : { badge },
        ...icons === undefined ? {} : { icon: icons.menu },
      })),
      nameOf: (id) => {
        const found = permissions?.find(choice => choice.id === id)
        if (found === undefined) return named(id, permissions === undefined)
        return { ...named(found.label, true), ...found.icons === undefined ? {} : { icon: found.icons.trigger } }
      },
    },
    providers: models.value?.groups.map(({ id, name, models: listed }) => ({
      id, name, models: listed.map(model => ({ id: model.id, name: model.name, efforts: model.reasoning?.efforts ?? [] })),
    })),
    workspaces: workspaces.map(({ workspaceId, title }) => ({ id: workspaceId, name: title })),
    groups: groups.map(({ id, title, workspaceIds }) => ({ id, name: title, workspaceIds })),
    ...sources.items === undefined ? {} : itemsOf(sources.items),
  }
}

function itemsOf({ names, t }: NonNullable<CatalogSources['items']>): Pick<DefaultsCatalog, 'kits' | 'prompts'> {
  const { disabledPresets, kitMissing, kits, promptPresets, served } = names
  const none = t('kit.none')
  const missingOf = (id: string): string | undefined => {
    const missing = kitMissing.get(id)
    return missing === undefined ? undefined : t('kit.missing', { names: missing.join(t('list.separator')) })
  }
  return {
    ...served.kits === 'absent' ? {} : {
      kits: {
        choices: [
          { id: 'none', choices: [{ id: NO_KIT, label: none }] },
          { id: 'kits', choices: [...kits].map(([id, label]) => {
            const note = missingOf(id)
            return { id, label, ...note === undefined ? {} : { note } }
          }) },
        ],
        nameOf: id => id === NO_KIT ? named(none, true)
          : named(kits.get(id) ?? id, served.kits === 'reading' || (kits.has(id) && !kitMissing.has(id))),
        unusable: [...kitMissing.keys()],
      },
    },
    ...served.promptPresets === 'absent' ? {} : {
      prompts: {
        choices: [...promptPresets].map(([id, label]) => ({ id, label, disabled: disabledPresets.has(id) })),
        nameOf: id => named(promptPresets.get(id) ?? id, served.promptPresets === 'reading' || promptPresets.has(id)),
      },
    },
  }
}

/**
 * 把模型写成菜单项的 id。
 * @param route - 模型。
 * @returns 可用 {@link routeOf} 还原的 id。
 */
export function routeId(route: ModelRoute): string {
  return JSON.stringify([route.provider, route.model])
}

/**
 * 还原 {@link routeId} 写出的模型。
 * @param id - 菜单项的 id。
 * @returns 模型。
 */
export function routeOf(id: string): ModelRoute {
  const [provider, model] = JSON.parse(id) as [string, string]
  return { provider, model }
}

/**
 * 查出目录里的模型。
 * @param catalog - 页面目录。
 * @param route - 模型。
 * @returns 目录里的模型；没有时为 undefined。
 */
export function modelAt(catalog: DefaultsCatalog, route: ModelRoute): ProviderEntry['models'][number] | undefined {
  return catalog.providers?.find(({ id }) => id === route.provider)?.models.find(({ id }) => id === route.model)
}

/**
 * 得出模型的名称；名称以供应商名开头时，短名称去掉这一段。
 * @param catalog - 页面目录。
 * @param route - 模型。
 * @returns 名称，以及目录里是否还有它。
 */
export function modelName(catalog: DefaultsCatalog, route: ModelRoute): ValueName {
  const found = modelAt(catalog, route)
  const name = found?.name ?? route.model
  const prefix = `${providerName(catalog, route.provider)}-`.toLowerCase()
  return {
    text: name,
    short: name.toLowerCase().startsWith(prefix) ? name.slice(prefix.length) : name,
    usable: catalog.providers === undefined || found !== undefined,
  }
}

/**
 * 得出供应商的名称。
 * @param catalog - 页面目录。
 * @param id - 供应商 id。
 * @returns 名称；目录里没有时为 id。
 */
export function providerName(catalog: DefaultsCatalog, id: string): string {
  return catalog.providers?.find(provider => provider.id === id)?.name ?? id
}

/**
 * 列出模型的菜单项，按供应商分组。
 * @param catalog - 页面目录。
 * @returns 分组的菜单项。
 */
export function modelChoices(catalog: DefaultsCatalog): readonly ChoiceGroup[] {
  return (catalog.providers ?? []).filter(({ models }) => models.length > 0).map(({ id, name, models }) => ({
    id, label: name, choices: models.map(model => ({ id: routeId({ provider: id, model: model.id }), label: model.name })),
  }))
}

/**
 * 得出一层的名称。
 * @param scope - 层。
 * @param catalog - 页面目录。
 * @param t - 文案。
 * @returns 对象的名称；没有具体对象的层用固定名称。
 */
export function layerName(scope: DefaultsScope, catalog: DefaultsCatalog, t: Copy): string {
  switch (scope.kind) {
    case 'session':
    case 'default':
    case 'user': return t(`layer.${scope.kind}`)
    case 'group': return catalog.groups.find(({ id }) => id === scope.groupId)?.name ?? scope.groupId
    case 'workspace': return catalog.workspaces.find(({ id }) => id === scope.workspaceId)?.name ?? scope.workspaceId
    case 'provider': return providerName(catalog, scope.provider)
    case 'model': return modelName(catalog, scope).text
  }
}

/**
 * 得出一层在窄处显示的名称。
 * @param scope - 层。
 * @param catalog - 页面目录。
 * @param t - 文案。
 * @returns 模型用短名称，其余与 {@link layerName} 相同。
 */
export function layerShortName(scope: DefaultsScope, catalog: DefaultsCatalog, t: Copy): string {
  return scope.kind === 'model' ? modelName(catalog, scope).short : layerName(scope, catalog, t)
}

/**
 * 得出一个来源的名称。
 * @param source - 来源。
 * @param catalog - 页面目录。
 * @param t - 文案。
 * @param nameOf - 层的名称，默认用完整名称。
 * @returns 层的名称；经由套装时写明是套装给出的。
 */
export function sourceName(source: DefaultsSource, catalog: DefaultsCatalog, t: Copy, nameOf: typeof layerName = layerName): string {
  const layer = nameOf(source.scope, catalog, t)
  return source.via === undefined ? layer : t('source.kit', { layer })
}

function named(text: string, usable: boolean): ValueName {
  return { text, short: text, usable }
}
