/**
 * 层的表：每一层的图标、能设的字段，以及从整份设置里读写它的方式。
 * 页面、来源标记和层的列表都从这里取，不各自按层分支。
 */
import type { ComponentType } from 'react'
import {
  IconCubeOutlineRegular, IconDataOutlineRegular, IconFolderCloseRegular, IconSettingsOutlineRegular,
  IconUserOutlineRegular, IconWorkspaceTreeOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { DEFAULTS_FIELDS } from '@deepseek-ai/dsh-session-defaults/resolve'
import type {
  DefaultsField, DefaultsScope, DefaultsScopeKind, RouteDefaults, SessionDefaults, SessionDefaultsSettings,
} from '@deepseek-ai/dsh-session-defaults/types'

/** 本包使用的图标组件。 */
export type Glyph = ComponentType<{ readonly size?: number }>

/** 用户能编辑的层。 */
export type EditableKind = Exclude<DefaultsScopeKind, 'default'>

/** 某一类层的表项。 */
export interface LayerSpec {
  readonly icon: Glyph
  /** 这一层能设的字段；默认层只读，因此为空。 */
  readonly fields: readonly DefaultsField[]
}

const ROUTE_FIELDS = DEFAULTS_FIELDS.filter(field => field !== 'model')

/** 每一类层的图标和可设字段。 */
export const LAYERS: Readonly<Record<DefaultsScopeKind, LayerSpec>> = {
  default: { icon: IconSettingsOutlineRegular, fields: [] },
  user: { icon: IconUserOutlineRegular, fields: DEFAULTS_FIELDS },
  group: { icon: IconWorkspaceTreeOutlineRegular, fields: DEFAULTS_FIELDS },
  workspace: { icon: IconFolderCloseRegular, fields: DEFAULTS_FIELDS },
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
 * 读出一层保存的值。
 * @param settings - 全部层。
 * @param scope - 要读的层；默认层不在设置里，总是没有值。
 * @returns 这一层的值；没有设过时为空对象。
 */
export function valuesAt(settings: SessionDefaultsSettings, scope: DefaultsScope): SessionDefaults {
  switch (scope.kind) {
    case 'default': return {}
    case 'user': return settings.user
    case 'group': return settings.groups[scope.groupId] ?? {}
    case 'workspace': return settings.workspaces[scope.workspaceId] ?? {}
    case 'provider': return settings.providers[scope.provider]?.defaults ?? {}
    case 'model': return settings.providers[scope.provider]?.models?.[scope.model] ?? {}
  }
}

/**
 * 换掉一层的值。
 * @param settings - 全部层。
 * @param scope - 要写的层；默认层不能写，设置保持不变。
 * @param values - 这一层的新值。
 * @returns 新的设置。
 */
export function withValuesAt(settings: SessionDefaultsSettings, scope: DefaultsScope, values: SessionDefaults): SessionDefaultsSettings {
  switch (scope.kind) {
    case 'default': return settings
    case 'user': return { ...settings, user: values }
    case 'group': return { ...settings, groups: { ...settings.groups, [scope.groupId]: values } }
    case 'workspace': return { ...settings, workspaces: { ...settings.workspaces, [scope.workspaceId]: values } }
    case 'provider':
    case 'model': {
      const { model: _model, ...route } = values
      const provider = withRoute(settings.providers[scope.provider], scope, route)
      return { ...settings, providers: { ...settings.providers, [scope.provider]: provider } }
    }
  }
}

function idsOf(scope: DefaultsScope): readonly string[] {
  switch (scope.kind) {
    case 'default':
    case 'user': return []
    case 'group': return [scope.groupId]
    case 'workspace': return [scope.workspaceId]
    case 'provider': return [scope.provider]
    case 'model': return [scope.provider, scope.model]
  }
}

function withRoute(
  provider: SessionDefaultsSettings['providers'][string] | undefined,
  scope: Extract<DefaultsScope, { kind: 'provider' | 'model' }>,
  values: RouteDefaults,
): SessionDefaultsSettings['providers'][string] {
  if (scope.kind === 'provider') return { ...provider, defaults: values }
  return { ...provider, models: { ...provider?.models, [scope.model]: values } }
}
