/**
 * 从套件或提示词预设的一侧编辑默认值：列出以它为默认值的层，以及把它设为某一层的默认值或取消。
 * @module @deepseek-ai/dsh-session-defaults/targets
 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { WorkspaceGroupId, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { valuesAt, withValuesAt } from './settings.ts'
import type { EditableScope, SessionDefaultsSettings, StackMode } from './types.ts'

/** 可以设为默认值的一项。 */
export interface DefaultsTarget {
  readonly kind: 'kit' | 'prompt-preset'
  readonly id: string
}

/** 以某一项为默认值的一层。 */
export interface TargetUse {
  readonly scope: EditableScope
  /** 这一层的提示词预设替换还是添加；套件没有这一项。 */
  readonly mode?: StackMode
}

/**
 * 列出以某一项为默认值的层。
 * @param settings - 用户保存的全部层。
 * @param target - 套件或提示词预设。
 * @returns 每个使用它的层一项，按用户、分组、工作区、供应商、模型的次序。
 */
export function layersUsing(settings: SessionDefaultsSettings, target: DefaultsTarget): readonly TargetUse[] {
  return filledScopes(settings).flatMap((scope) => {
    const { kit, promptPresets } = valuesAt(settings, scope)
    if (target.kind === 'kit') return kit === target.id ? [{ scope }] : []
    return promptPresets?.items.includes(target.id) ? [{ scope, mode: promptPresets.mode }] : []
  })
}

/**
 * 把一项设为某一层的默认值。套件取代该层原来的套件；提示词预设加入该层的列表。
 * @param settings - 用户保存的全部层。
 * @param scope - 要设置的层。
 * @param target - 套件或提示词预设。
 * @param mode - 提示词预设的叠加方式，对该层的整个列表生效；省略时沿用该层原来的方式，没有时为 `append`。
 * @returns 新的设置。
 */
export function withTarget(
  settings: SessionDefaultsSettings, scope: EditableScope, target: DefaultsTarget, mode?: StackMode,
): SessionDefaultsSettings {
  const values = valuesAt(settings, scope)
  if (target.kind === 'kit') return withValuesAt(settings, scope, { ...values, kit: target.id })
  const { promptPresets } = values
  return withValuesAt(settings, scope, {
    ...values,
    promptPresets: { mode: mode ?? promptPresets?.mode ?? 'append', items: [...new Set([...promptPresets?.items ?? [], target.id])] },
  })
}

/**
 * 取消一项作为某一层的默认值。该层的提示词预设列表因此变空时，整个字段一起清除，包括 `replace`。
 * @param settings - 用户保存的全部层。
 * @param scope - 要修改的层。
 * @param target - 套件或提示词预设。
 * @returns 新的设置；该层没有使用它时内容不变。
 */
export function withoutTarget(settings: SessionDefaultsSettings, scope: EditableScope, target: DefaultsTarget): SessionDefaultsSettings {
  const { kit, promptPresets, ...values } = valuesAt(settings, scope)
  const items = target.kind === 'kit' ? promptPresets?.items : promptPresets?.items.filter(id => id !== target.id)
  const removed = items?.length === 0 && promptPresets?.items.length !== 0
  return withValuesAt(settings, scope, {
    ...values,
    ...kit === undefined || (target.kind === 'kit' && kit === target.id) ? {} : { kit },
    ...promptPresets === undefined || items === undefined || removed ? {} : { promptPresets: { mode: promptPresets.mode, items } },
  })
}

/** 用户填写过的每一层。 */
function filledScopes(settings: SessionDefaultsSettings): readonly EditableScope[] {
  const { groups, workspaces, providers } = settings
  return [
    { kind: 'user' },
    ...Object.keys(groups).map((id): EditableScope => ({ kind: 'group', groupId: brandString<WorkspaceGroupId>(id) })),
    ...Object.keys(workspaces).map((id): EditableScope => ({ kind: 'workspace', workspaceId: brandString<WorkspaceId>(id) })),
    ...Object.keys(providers).map((provider): EditableScope => ({ kind: 'provider', provider })),
    ...Object.entries(providers).flatMap(([provider, { models = {} }]) =>
      Object.keys(models).map((model): EditableScope => ({ kind: 'model', provider, model }))),
  ]
}
