/**
 * 字段的表：图标、名称、在聊天框里的位置、可选的值，以及值与菜单项之间的换算。
 * 聊天框、来源标记和层的列表都按这张表画，加一个字段只加一行。
 */
import {
  IconAgentPresetOutlineRegular, IconCubeOutlineRegular, IconEnhanceOutlineRegular, IconGaugeOutlineRegular, IconShieldOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { DefaultsField, ModelRoute, SessionDefaults } from '@deepseek-ai/dsh-session-defaults/types'
import {
  modelAt, modelChoices, modelName, routeId, routeOf, type ChoiceGroup, type DefaultsCatalog, type ValueName,
} from './catalog.ts'
import type { Glyph } from './layers.ts'

/** 字段在聊天框里的位置：输入框上方、工具行左侧、工具行右侧，或输入框里的文字。 */
export type FieldPlace = 'above' | 'start' | 'end' | 'text'

/** 一个字段的表项。 */
export interface FieldSpec {
  readonly icon: Glyph
  readonly place: FieldPlace
  /** 控件里是否显示图标和展开箭头。 */
  readonly glyph: boolean
  readonly chevron: boolean
  /**
   * 列出可选的值。
   * @param catalog - 页面目录。
   * @param route - 预览中会话使用的模型。
   */
  choices(catalog: DefaultsCatalog, route: ModelRoute): readonly ChoiceGroup[]
  /** 读出一层的值对应的菜单项 id；没有设时为 undefined。 */
  idOf(values: SessionDefaults): string | undefined
  /** 把菜单项 id 写成这一层的值。 */
  valuesOf(id: string): SessionDefaults
  /** 得出一个值的显示方式。 */
  nameOf(id: string, catalog: DefaultsCatalog, route: ModelRoute): ValueName
}

/** 每个字段的表项。 */
export const FIELDS: Readonly<Record<DefaultsField, FieldSpec>> = {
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
      id: 'efforts', choices: (modelAt(catalog, route)?.efforts ?? []).map(({ id, name }) => ({ id, label: name })),
    }],
    idOf: values => values.reasoningEffort,
    valuesOf: id => ({ reasoningEffort: id }),
    nameOf: (id, catalog, route) => {
      const model = modelAt(catalog, route)
      const text = model?.efforts.find(effort => effort.id === id)?.name
      return { text: text ?? id, short: text ?? id, usable: model === undefined || text !== undefined }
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
}
