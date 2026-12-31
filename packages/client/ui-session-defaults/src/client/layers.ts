/**
 * 层的表：每一层的图标和能设的字段。页面、来源标记和层的列表都从这里取，不各自按层分支。
 */
import type { ComponentType } from 'react'
import {
  IconCubeOutlineRegular, IconDataOutlineRegular, IconFolderCloseRegular, IconLayersOutlineRegular, IconSettingsOutlineRegular,
  IconNewChatOutlineRegular, IconUserOutlineRegular, IconWorkspaceTreeOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { DEFAULTS_FIELDS } from '@deepseek-ai/dsh-session-defaults/resolve'
import type { DefaultsField, DefaultsScope, DefaultsSource, EditableScope } from '@deepseek-ai/dsh-session-defaults/types'

/** 本包使用的图标组件。 */
export type Glyph = ComponentType<{ readonly size?: number }>

/** 用户能编辑的层。 */
export type EditableKind = EditableScope['kind']

/** 聊天框里的字段；套装和提示词预设不在这里编辑。 */
export type ComposerField = Exclude<DefaultsField, 'kit' | 'promptPresets'>

/** {@link ComposerField} 的全部字段，按显示次序。 */
export const COMPOSER_FIELDS: readonly ComposerField[] = DEFAULTS_FIELDS.filter(isComposerField)

/** 某一类层的表项。 */
export interface LayerSpec {
  readonly icon: Glyph
  /** 这一层能设的字段；默认层只读，因此为空。 */
  readonly fields: readonly ComposerField[]
}

function isComposerField(field: DefaultsField): field is ComposerField {
  return field !== 'kit' && field !== 'promptPresets'
}

const ROUTE_FIELDS = COMPOSER_FIELDS.filter(field => field !== 'model')

/** 每一类层的图标和可设字段。用户在会话里自己选的套装是单独的一类，不能在这里编辑。 */
export const LAYERS: Readonly<Record<DefaultsScope['kind'], LayerSpec>> = {
  session: { icon: IconNewChatOutlineRegular, fields: [] },
  default: { icon: IconSettingsOutlineRegular, fields: [] },
  user: { icon: IconUserOutlineRegular, fields: COMPOSER_FIELDS },
  group: { icon: IconWorkspaceTreeOutlineRegular, fields: COMPOSER_FIELDS },
  workspace: { icon: IconFolderCloseRegular, fields: COMPOSER_FIELDS },
  provider: { icon: IconDataOutlineRegular, fields: ROUTE_FIELDS },
  model: { icon: IconCubeOutlineRegular, fields: ROUTE_FIELDS },
}

/** 范围条上的层，从左到右。 */
export const EDITABLE_KINDS: readonly EditableKind[] = ['user', 'group', 'workspace', 'provider', 'model']

/**
 * 得出一层的稳定标识，用于比较和 React key。
 * @param scope - 层。
 * @returns 标识。
 */
export function scopeKey(scope: DefaultsScope): string {
  return JSON.stringify([scope.kind, ...idsOf(scope)])
}

/**
 * 得出一个来源的稳定标识；层自己的值与它所选套装给出的值不同。
 * @param source - 来源。
 * @returns 标识；没有经由套装时与 {@link scopeKey} 相同。
 */
export function sourceKey(source: DefaultsSource): string {
  return source.via === undefined ? scopeKey(source.scope) : JSON.stringify([scopeKey(source.scope), source.via])
}

/**
 * 得出一个来源的图标。
 * @param source - 来源。
 * @returns 经由套装时是套装的图标，否则是层的图标。
 */
export function sourceIcon(source: DefaultsSource): Glyph {
  return source.via === undefined ? LAYERS[source.scope.kind].icon : IconLayersOutlineRegular
}

/**
 * 判断一层能否由用户编辑。
 * @param scope - 层。
 * @returns 默认层和会话自己的选择返回 false。
 */
export function isEditable(scope: DefaultsScope): scope is EditableScope {
  return scope.kind !== 'default' && scope.kind !== 'session'
}

function idsOf(scope: DefaultsScope): readonly string[] {
  switch (scope.kind) {
    case 'session':
    case 'default':
    case 'user': return []
    case 'group': return [scope.groupId]
    case 'workspace': return [scope.workspaceId]
    case 'provider': return [scope.provider]
    case 'model': return [scope.provider, scope.model]
  }
}
