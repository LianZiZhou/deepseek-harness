/** “默认用于”：一个套装或提示词预设在哪些层作为新会话的默认值。 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  Button, IconCloseOutlineRegular, IconPlusOutlineRegular, IconSettingsOutlineRegular, IconWarningOutlineRegular, Menu, PageSection,
  Tooltip, type MenuEntry, PageNotice,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { FactoryComponentPropsOf } from '@deepseek-ai/dsh-client-ui-slots/client'
import { layersUsing, valuesAt, withTarget, type TargetUse } from '@deepseek-ai/dsh-session-defaults/resolve'
import type { EditableScope, SessionDefaultsSettings, SessionDefaultsView, StackMode } from '@deepseek-ai/dsh-session-defaults/types'
import { layerName, type DefaultsCatalog } from './catalog.ts'
import { StackModeMenu } from './ComposerParts.tsx'
import { LAYERS, scopeKey } from './layers.ts'
import { dropTarget } from './targets-store.ts'
import { useCatalog } from './use-catalog.ts'
import css from './Parts.module.css'

/** “默认用于”的完整属性。 */
export type TargetsProps = FactoryComponentPropsOf<'sessionDefaults.targets'>

const NO_GROUPS: SessionDefaultsView['groups'] = []

/**
 * 画“默认用于”。
 * @param props - 各层的草稿、回调和目录。
 * @returns 目标的列表、添加按钮，以及保存后会改变别的内容时的提示。
 */
export function Targets(props: TargetsProps): ReactNode {
  const { targets, disabled, onChange, onReload, builtin, loadNames, useNames, t } = props
  const { draft, item, problem, status, view } = targets
  const names = useNames(value => value.kits)
  const catalog = useCatalog(props, view?.groups ?? NO_GROUPS)
  useEffect(() => { loadNames() }, [loadNames])
  const uses = draft === null ? [] : layersUsing(draft, item)
  const locked = disabled || view?.writable !== true
  const stored = view?.settings
  const drop = useCallback((scope: EditableScope): void => {
    /* v8 ignore next -- 读到各层之前没有可以取消的目标。 */
    if (stored !== undefined) onChange(settings => dropTarget(settings, scope, item, stored))
  }, [item, onChange, stored])
  const stack = useCallback((scope: EditableScope, mode: StackMode): void => {
    onChange(settings => withTarget(settings, scope, item, mode))
  }, [item, onChange])
  // 每层只能有一个套装：保存后被换下来的那些。
  const replaced = item.kind !== 'kit' || stored === undefined ? [] : uses.flatMap(({ scope }) => {
    const { kit } = valuesAt(stored, scope)
    return kit === undefined || kit === item.id ? [] : [{ scope, kit: kit === '' ? t('kit.none') : names.get(kit) ?? kit }]
  })
  return (
    <>
      <PageSection title={t('targets')} hint={t(`targets.hint.${item.kind}`)}
        actions={locked ? undefined : <AddTarget {...props} catalog={catalog} uses={uses} onDrop={drop} />}>
        <div className={css.targets}>
          {status === 'error' && view === null
            ? (
              <>
                <span className={css.muted}>{t('loadFailed')}</span>
                <Button variant="outline" size="sm" onClick={onReload}>{t('retry')}</Button>
              </>
            )
            : uses.length === 0 && builtin === undefined && <span className={css.muted}>{t('targets.none')}</span>}
          {uses.length === 0 && builtin === undefined ? null : (
            <ul className={css.targetList} aria-label={t('targets')}>
              {builtin !== undefined && (
                <li className={css.target}>
                  <IconSettingsOutlineRegular size={16} />
                  <span className={css.targetName}>{t('targets.builtin')}</span>
                  <RemoveButton name={t('targets.builtin')} disabled={disabled} onRemove={builtin.onRemove} t={t} />
                </li>
              )}
              {uses.map(use => (
                <Target key={scopeKey(use.scope)} use={use} name={layerName(use.scope, catalog, t)} locked={locked}
                  instead={replaced.find(({ scope }) => scopeKey(scope) === scopeKey(use.scope))?.kit}
                  onDrop={drop} onStack={stack} t={t} />
              ))}
            </ul>
          )}
        </div>
      </PageSection>
      {replaced.map(({ scope, kit }) => (
        <PageNotice key={scopeKey(scope)} tone="warning">
          <span className={css.stripText}>{t('targets.replacesKit', { layer: layerName(scope, catalog, t), kit })}</span>
        </PageNotice>
      ))}
      {uses.filter(({ mode }) => mode === 'replace').map(({ scope }) => (
        <PageNotice key={scopeKey(scope)} tone="warning">
          <span className={css.stripText}>{t('targets.replacesPrompts', { layer: layerName(scope, catalog, t) })}</span>
        </PageNotice>
      ))}
      {problem?.kind === 'conflict' && (
        <PageNotice tone="warning">
          <span className={css.stripText}>{t('targets.conflict')}</span>
          <Button variant="outline" size="sm" onClick={onReload}>{t('reload')}</Button>
        </PageNotice>
      )}
    </>
  )
}

function Target({ use, name, locked, instead, onDrop, onStack, t }: Pick<TargetsProps, 't'> & {
  readonly use: TargetUse
  readonly name: string
  readonly locked: boolean
  /** 这一层现在使用的另一个套装。 */
  readonly instead: string | undefined
  readonly onDrop: (scope: EditableScope) => void
  readonly onStack: (scope: EditableScope, mode: StackMode) => void
}): ReactNode {
  const { mode, scope } = use
  const Icon = LAYERS[scope.kind].icon
  const remove = useCallback((): void => { onDrop(scope) }, [onDrop, scope])
  const stack = useCallback((next: StackMode): void => { onStack(scope, next) }, [onStack, scope])
  const warning = instead === undefined ? undefined : t('targets.instead', { kit: instead })
  return (
    <li className={css.target}>
      <Icon size={16} />
      <span className={css.targetName}>{name}</span>
      {warning !== undefined && (
        <Tooltip label={warning} side="top" delayMs={300} portal>
          <span className={css.warn} role="img" tabIndex={0} aria-label={warning}><IconWarningOutlineRegular size={14} /></span>
        </Tooltip>
      )}
      {mode !== undefined && <StackModeMenu value={mode} disabled={locked} onChange={stack} t={t} />}
      {!locked && <RemoveButton name={name} disabled={false} onRemove={remove} t={t} />}
    </li>
  )
}

function RemoveButton({ name, disabled, onRemove, t }: Pick<TargetsProps, 't'> & {
  readonly name: string
  readonly disabled: boolean
  readonly onRemove: () => void
}): ReactNode {
  return (
    <button type="button" className={css.remove} aria-label={t('targets.remove', { layer: name })} disabled={disabled} onClick={onRemove}>
      <IconCloseOutlineRegular size={12} />
    </button>
  )
}

/** 按层分组的多选菜单；选择后不关闭，可以连续选择。 */
function AddTarget({ targets: { item }, catalog, uses, onChange, onDrop, t }: TargetsProps & {
  readonly catalog: DefaultsCatalog
  readonly uses: readonly TargetUse[]
  readonly onDrop: (scope: EditableScope) => void
}): ReactNode {
  const [open, setOpen] = useState(false)
  const toggle = useCallback((): void => { setOpen(value => !value) }, [])
  const close = useCallback((): void => { setOpen(false) }, [])
  const scopes = useMemo(() => new Map(targetScopes(catalog).map(scope => [scopeKey(scope), scope])), [catalog])
  const select = useCallback((id: string): void => {
    const scope = scopes.get(id)
    /* v8 ignore next -- 菜单只列出这些层。 */
    if (scope === undefined) return
    if (uses.some(use => scopeKey(use.scope) === id)) onDrop(scope)
    else onChange((settings: SessionDefaultsSettings) => withTarget(settings, scope, item))
  }, [item, onChange, onDrop, scopes, uses])
  return (
    <Menu open={open} align="end" portal autoFocus items={targetEntries([...scopes.values()], catalog, t)}
      selectedIds={uses.map(({ scope }) => scopeKey(scope))} onSelect={select} onClose={close}
      anchor={(
        <Button size="sm" variant="outline" icon={<IconPlusOutlineRegular size={14} />} aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
          {t('targets.add')}
        </Button>
      )} />
  )
}

function targetScopes({ groups, providers = [], workspaces }: DefaultsCatalog): readonly EditableScope[] {
  return [
    { kind: 'user' },
    ...groups.map(({ id }): EditableScope => ({ kind: 'group', groupId: id })),
    ...workspaces.map(({ id }): EditableScope => ({ kind: 'workspace', workspaceId: id })),
    ...providers.map(({ id }): EditableScope => ({ kind: 'provider', provider: id })),
    ...providers.flatMap(({ id, models }) => models.map((model): EditableScope => ({ kind: 'model', provider: id, model: model.id }))),
  ]
}

function targetEntries(scopes: readonly EditableScope[], catalog: DefaultsCatalog, t: TargetsProps['t']): readonly MenuEntry[] {
  return scopes.flatMap((scope, index): MenuEntry[] => {
    const { icon: Icon } = LAYERS[scope.kind]
    const starts = scope.kind !== 'user' && scopes[index - 1]?.kind !== scope.kind
    return [
      ...starts ? [{ type: 'label' as const, id: `kind:${scope.kind}`, text: t(`layer.${scope.kind}`) }] : [],
      { id: scopeKey(scope), label: layerName(scope, catalog, t), icon: <Icon size={16} /> },
    ]
  })
}
