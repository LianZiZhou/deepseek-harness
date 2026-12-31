/** 套装引用的内容：每一类占卡片的一行，名称以标签排列，行末是添加按钮。 */
import { useCallback, type ReactNode } from 'react'
import {
  ActionMenu, IconCloseOutlineRegular, IconLayersOutlineRegular, IconPersonalizationOutlineRegular, IconPlusOutlineRegular,
  HintMark, OrderedRow, PageCard, useRowOrder, type MenuEntry, type RowOrder,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { KitEditorPartProps } from './KitEditor.tsx'
import { KitIcon } from './KitIcon.tsx'
import { nameOfKit, type KitDraft } from './kit-store.ts'
import { KitResourceList, ResourceFailure } from './KitResourceList.tsx'
import type { KitTranslate } from './KitsPage.tsx'
import css from './KitItems.module.css'

/**
 * 画引用的套装、提示词预设、技能和 MCP 服务器。
 * @param props - 编辑器的属性。
 * @returns 一张卡片。
 */
export function KitItems(props: KitEditorPartProps): ReactNode {
  const { state, draft, patch, loadResources, t } = props
  const setSkills = useCallback((skills: KitDraft['skills']): void => { patch({ skills }) }, [patch])
  const setMcp = useCallback((mcp: KitDraft['mcp']): void => { patch({ mcp }) }, [patch])
  return (
    <PageCard>
      <IncludedKits {...props} />
      <PromptPresets {...props} />
      <KitResourceList {...props} kind="skills" list={draft.skills} onChange={setSkills} />
      <KitResourceList {...props} kind="mcp" list={draft.mcp} onChange={setMcp} />
      {state.resources?.status === 'error'
        ? <ResourceFailure message={state.resources.message} loadResources={loadResources} t={t} />
        : null}
    </PageCard>
  )
}

/** The kits this one builds on, in the order the Host expands them. */
function IncludedKits({ state, draft, disabled, patch, t }: KitEditorPartProps): ReactNode {
  const change = useCallback((includes: readonly string[]): void => { patch({ includes }) }, [patch])
  const options = state.rows
    // A kit that already leads back to this one would include itself.
    .filter(row => row.kit !== draft.id && !row.expansion.chain.includes(draft.id))
    .map(row => ({ id: row.kit, label: row.document.name, icon: <KitIcon icon={row.document.icon} size={16} /> }))
  const chosen = draft.includes.map(id => ({
    id, name: nameOfKit(state.rows, id), missing: !state.rows.some(row => row.kit === id),
  }))
  return (
    <OrderedItems icon={<IconLayersOutlineRegular size={16} />} label={t('field.includes')} hint={t('field.modeHint')}
      items={chosen} options={options} writable={state.writable} disabled={disabled} onChange={change} t={t} />
  )
}

/** The prompt presets the kit turns on, in the order they apply. */
function PromptPresets({ state, draft, disabled, patch, t }: KitEditorPartProps): ReactNode {
  const change = useCallback((promptTemplates: readonly string[]): void => { patch({ promptTemplates }) }, [patch])
  const known = state.promptTemplates
  const chosen = draft.promptTemplates.map((id) => {
    const option = known.find(preset => preset.id === id)
    return { id, name: option?.name ?? id, missing: known.length > 0 && option === undefined }
  })
  return (
    <OrderedItems icon={<IconPersonalizationOutlineRegular size={16} />} label={t('part.templates')}
      items={chosen} options={known.map(({ id, name }) => ({ id, label: name }))}
      writable={state.writable} disabled={disabled} onChange={change} t={t} />
  )
}

/** 一项已选的内容。 */
interface Item {
  readonly id: string
  readonly name: string
  /** 名单已读到、且其中没有它。 */
  readonly missing: boolean
}

/** 有次序的一行：标签可以拖动，也可以用方向键移动。 */
function OrderedItems({ icon, label, hint, items, options, writable, disabled, onChange, t }: {
  readonly icon: ReactNode
  readonly label: string
  readonly hint?: string
  readonly items: readonly Item[]
  readonly options: readonly Extract<MenuEntry, { label: ReactNode }>[]
  readonly writable: boolean
  readonly disabled: boolean
  readonly onChange: (ids: readonly string[]) => void
  readonly t: KitTranslate
}): ReactNode {
  const ids = items.map(({ id }) => id)
  const move = (id: string, to: number): void => { onChange(ids.filter(other => other !== id).toSpliced(to, 0, id)) }
  const order = useRowOrder(ids, !disabled, move)
  const remove = useCallback((id: string): void => {
    onChange(items.flatMap(item => item.id === id ? [] : [item.id]))
  }, [items, onChange])
  const add = useCallback((id: string): void => { onChange([...items.map(item => item.id), id]) }, [items, onChange])
  const candidates = options.filter(option => !ids.includes(option.id))
  return (
    <ItemsRow icon={icon} label={label} hint={hint} count={items.length} actions={writable && (
      <ActionMenu label={t('addTo', { label })} icon={<IconPlusOutlineRegular size={16} />} items={candidates}
        disabled={disabled || candidates.length === 0} onSelect={add} />
    )}>
      {items.map(item => (
        <OrderedItem key={item.id} item={item} order={writable && items.length > 1 ? order : undefined}
          onRemove={writable ? remove : undefined} disabled={disabled} t={t} />
      ))}
    </ItemsRow>
  )
}

function OrderedItem({ item: { id, name, missing }, order, disabled, onRemove, t }: {
  readonly item: Item
  readonly order: RowOrder | undefined
  readonly disabled: boolean
  readonly onRemove: ((id: string) => void) | undefined
  readonly t: KitTranslate
}): ReactNode {
  return (
    <OrderedRow id={id} order={order} inline className={css.item} gripLabel={t('reorder', { name })} gripHint={t('reorderHint')}>
      <Chip id={id} name={name} missing={missing} disabled={disabled} onRemove={onRemove} t={t} />
    </OrderedRow>
  )
}

/**
 * 画卡片里的一行：图标、名称、数量，行末的操作，以及下面的标签。
 * @param props - 行的内容；没有标签时不占第二行。
 * @returns 行。
 */
export function ItemsRow({ icon, label, hint, count, actions, note, children }: {
  readonly icon: ReactNode
  readonly label: string
  readonly hint?: string | undefined
  readonly count: number
  readonly actions: ReactNode
  /** 没有标签时仍要说明的情况。 */
  readonly note?: string | undefined
  readonly children: ReactNode
}): ReactNode {
  return (
    <div className={css.row} role="group" aria-label={label}>
      <div className={css.head}>
        <span className={css.icon}>{icon}</span>
        <span className={css.label}>{label}</span>
        <span className={css.count}>{count}</span>
        {hint === undefined ? null : <HintMark label={label} text={hint} />}
        <span className={css.actions}>{actions}</span>
      </div>
      {count === 0 ? null : <ul className={css.items} aria-label={label}>{children}</ul>}
      {note === undefined ? null : <p className={css.note}>{note}</p>}
    </div>
  )
}

/**
 * 画一项内容的名称和移除按钮；外层的列表项由调用方提供。
 * @param props - 名称，以及它是否已经不存在。
 * @returns 标签的内容。
 */
export function Chip({ id, name, missing, disabled, onRemove, t }: {
  readonly id: string
  readonly name: string
  readonly missing: boolean
  readonly disabled: boolean
  /** 省略时只能查看。 */
  readonly onRemove: ((id: string) => void) | undefined
  readonly t: KitTranslate
}): ReactNode {
  const remove = useCallback((): void => { onRemove?.(id) }, [id, onRemove])
  return (
    <>
      <span className={css.name} data-missing={missing || undefined} title={missing ? t('picker.missing') : name}>{name}</span>
      {onRemove === undefined
        ? null
        : (
          <button type="button" className={css.remove} aria-label={t('removeItem', { name })} disabled={disabled} onClick={remove}>
            <IconCloseOutlineRegular size={14} />
          </button>
        )}
    </>
  )
}
