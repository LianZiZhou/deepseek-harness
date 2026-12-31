/** 范围条：选择编辑哪一层，以及这一层的哪个对象。 */
import { useCallback, type ReactNode } from 'react'
import { ChoiceMenu, SegmentedControl, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { DefaultsScope, ModelRoute } from '@deepseek-ai/dsh-session-defaults/types'
import { layerName, modelChoices, routeId, type Copy, type DefaultsCatalog } from './catalog.ts'
import { menuEntries } from './Composer.tsx'
import { EDITABLE_KINDS, LAYERS, scopeKey, type EditableKind } from './layers.ts'
import { scopeIn, type PreviewContext } from './preview.ts'
import css from './SessionDefaultsPage.module.css'

/** 范围条的属性。 */
export interface ScopeBarProps {
  readonly editing: DefaultsScope
  readonly catalog: DefaultsCatalog
  readonly context: PreviewContext
  readonly route: ModelRoute
  readonly onPick: (scope: DefaultsScope) => void
  readonly t: Copy
}

/** 一层可以选择的对象。 */
interface ScopeTarget {
  readonly scope: DefaultsScope
  readonly entry: MenuEntry & { readonly id: string }
}

/**
 * 画范围条。
 * @param props - 正在编辑的层、目录和回调。
 * @returns 分段控件和对象菜单。
 */
export function ScopeBar({ editing, catalog, context, route, onPick, t }: ScopeBarProps): ReactNode {
  const pickKind = useCallback((kind: EditableKind): void => {
    const scope = scopeIn(kind, context, route) ?? targetsOf(kind, catalog)[0]?.scope
    /* v8 ignore next -- 没有对象可选的层不能点。 */
    if (scope !== undefined) onPick(scope)
  }, [catalog, context, onPick, route])
  const targets = targetsOf(editing.kind, catalog)
  const pickTarget = useCallback((id: string): void => {
    const target = targetsOf(editing.kind, catalog).find(({ entry }) => entry.id === id)
    /* v8 ignore next -- 菜单只列出这些对象。 */
    if (target !== undefined) onPick(target.scope)
  }, [catalog, editing.kind, onPick])
  const Icon = LAYERS[editing.kind].icon
  return (
    <div className={css.scopeBar}>
      <SegmentedControl id="session-defaults-scope" kind="radio" className={css.scope} label={t('scope')} value={editing.kind as EditableKind}
        options={EDITABLE_KINDS.map(kind => ({
          value: kind, label: t(`layer.${kind}`), disabled: kind !== 'user' && targetsOf(kind, catalog).length === 0,
        }))}
        onChange={pickKind} />
      {editing.kind !== 'user' && (
        <ChoiceMenu bare label={t(`layer.${editing.kind}`)} value={layerName(editing, catalog, t)} icon={<Icon size={16} />} selected={targetId(editing)}
          items={editing.kind === 'model' ? menuEntries(modelChoices(catalog)) : targets.map(({ entry }) => ({ ...entry, icon: <Icon size={16} /> }))}
          onSelect={pickTarget} />
      )}
    </div>
  )
}

function targetsOf(kind: DefaultsScope['kind'], { groups, workspaces, providers = [] }: DefaultsCatalog): readonly ScopeTarget[] {
  switch (kind) {
    /* v8 ignore next -- 默认层不能编辑。 */
    case 'default':
    case 'user': return []
    case 'group': return groups.map(({ id, name }) => target({ kind, groupId: id }, name))
    case 'workspace': return workspaces.map(({ id, name }) => target({ kind, workspaceId: id }, name))
    case 'provider': return providers.map(({ id, name }) => target({ kind, provider: id }, name))
    case 'model': return providers.flatMap(({ id, models }) => models.map(model => target({ kind, provider: id, model: model.id }, model.name)))
  }
}

function target(scope: DefaultsScope, label: string): ScopeTarget {
  return { scope, entry: { id: targetId(scope), label } }
}

/** 模型沿用模型菜单的 id，其余用层的标识。 */
function targetId(scope: DefaultsScope): string {
  return scope.kind === 'model' ? routeId(scope) : scopeKey(scope)
}
