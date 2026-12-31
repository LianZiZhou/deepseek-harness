/**
 * 字段的表：图标、名称、在聊天框里的位置、可选的值，以及值与菜单项之间的换算。
 * 聊天框、来源标记和层的列表都按这张表画，加一个字段只加一行。
 */
import {
  IconAgentPresetOutlineRegular, IconCubeOutlineRegular, IconEnhanceOutlineRegular, IconGaugeOutlineRegular, IconHubOutlineRegular,
  IconLayersOutlineRegular, IconPersonalizationOutlineRegular, IconShieldOutlineRegular, IconSkillOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ModelRoute, SessionDefaults } from '@deepseek-ai/dsh-session-defaults/types'
import {
  NO_KIT, modelAt, modelChoices, modelName, routeId, routeOf, type ChoiceGroup, type DefaultsCatalog, type ProviderEntry, type ValueName,
} from './catalog.ts'
import type { Glyph, LayerField, MenuField } from './layers.ts'

/** 字段在聊天框里的位置：输入框上方、工具行左侧、工具行右侧，或输入框里的文字。 */
export type FieldPlace = 'above' | 'start' | 'end' | 'text'

/** 一个字段的表项。 */
export interface FieldSpec {
  readonly icon: Glyph
  readonly place: FieldPlace
  /** 控件里是否显示图标和展开箭头。 */
  readonly glyph: boolean
  readonly chevron: boolean
  /** 选项很多时菜单里有搜索框。 */
  readonly searchable?: true
  /**
   * 列出可选的值。
   * @param catalog - 页面目录。
   * @param route - 会话使用的模型；还不知道时为 undefined。
   */
  choices(catalog: DefaultsCatalog, route: ModelRoute | undefined): readonly ChoiceGroup[]
  /** 读出一层的值对应的菜单项 id；没有设时为 undefined。 */
  idOf(values: SessionDefaults): string | undefined
  /** 把菜单项 id 写成这一层的值。 */
  valuesOf(id: string): SessionDefaults
  /** 得出一个值的显示方式。 */
  nameOf(id: string, catalog: DefaultsCatalog, route: ModelRoute | undefined): ValueName
}

/** 每个字段的表项。 */
export const FIELDS: Readonly<Record<MenuField, FieldSpec>> = {
  agentPreset: {
    icon: IconAgentPresetOutlineRegular,
    place: 'above',
    glyph: true,
    chevron: true,
    choices: ({ modes }) => [{ id: 'modes', choices: modes.choices }],
    idOf: values => values.agentPreset,
    valuesOf: id => ({ agentPreset: id }),
    nameOf: (id, { modes }) => modes.nameOf(id),
  },
  permission: {
    icon: IconShieldOutlineRegular,
    place: 'start',
    glyph: true,
    chevron: true,
    choices: ({ permissions }) => [{ id: 'permissions', choices: permissions.choices }],
    idOf: values => values.permission,
    valuesOf: id => ({ permission: id }),
    nameOf: (id, { permissions }) => permissions.nameOf(id),
  },
  model: {
    icon: IconCubeOutlineRegular,
    place: 'end',
    glyph: false,
    chevron: false,
    choices: modelChoices,
    idOf: ({ model }) => model === undefined ? undefined : routeId(model),
    valuesOf: id => ({ model: routeOf(id) }),
    nameOf: (id, catalog) => modelName(catalog, routeOf(id)),
  },
  reasoningEffort: {
    icon: IconGaugeOutlineRegular,
    place: 'end',
    glyph: false,
    chevron: true,
    choices: (catalog, route) => [{
      id: 'efforts', choices: effortsOf(catalog, route).map(({ id, name }) => ({ id, label: name })),
    }],
    idOf: values => values.reasoningEffort,
    valuesOf: id => ({ reasoningEffort: id }),
    nameOf: (id, catalog, route) => {
      const text = effortsOf(catalog, route).find(effort => effort.id === id)?.name
      const known = route !== undefined && modelAt(catalog, route) !== undefined
      return { text: text ?? id, short: text ?? id, usable: !known || text !== undefined }
    },
  },
  startText: {
    icon: IconEnhanceOutlineRegular,
    place: 'text',
    glyph: false,
    chevron: false,
    choices: () => [],
    idOf: ({ startText }) => startText?.text,
    valuesOf: text => ({ startText: { mode: 'append', text } }),
    nameOf: text => ({ text, short: text, usable: true }),
  },
  kit: {
    icon: IconLayersOutlineRegular,
    place: 'above',
    glyph: true,
    chevron: true,
    searchable: true,
    choices: ({ kits }) => kits?.choices ?? [],
    // 层里用空字符串表示不使用套装，菜单项需要不为空的 id。
    idOf: ({ kit }) => kit === '' ? NO_KIT : kit,
    valuesOf: id => ({ kit: id === NO_KIT ? '' : id }),
    nameOf: (id, { kits }) => kits?.nameOf(id) ?? { text: id, short: id, usable: true },
  },
}

/** 每一列的图标。 */
export const FIELD_ICONS: Readonly<Record<LayerField, Glyph>> = {
  agentPreset: FIELDS.agentPreset.icon,
  permission: FIELDS.permission.icon,
  model: FIELDS.model.icon,
  reasoningEffort: FIELDS.reasoningEffort.icon,
  startText: FIELDS.startText.icon,
  kit: FIELDS.kit.icon,
  promptPresets: IconPersonalizationOutlineRegular,
  skills: IconSkillOutlineRegular,
  mcp: IconHubOutlineRegular,
}

/** 列出一个模型的推理强度；还不知道模型时，列出全部模型有的强度，每个一次。 */
function effortsOf(catalog: DefaultsCatalog, route: ModelRoute | undefined): ProviderEntry['models'][number]['efforts'] {
  if (route !== undefined) return modelAt(catalog, route)?.efforts ?? []
  const all = (catalog.providers ?? []).flatMap(({ models }) => models.flatMap(({ efforts }) => efforts))
  return [...new Map(all.map(effort => [effort.id, effort])).values()]
}
