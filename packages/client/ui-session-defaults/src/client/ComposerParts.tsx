/** 聊天框外观的部件：外框、一个字段的菜单和叠加方式。设置页、套装编辑器和最终结果共用。 */
import { useCallback, useMemo, useState, type ComponentProps, type ReactNode } from 'react'
import {
  ActionMenu, IconArchiveOffOutlineRegular, IconChevronDownOutlineRegular, IconFilesDiffOutlineRegular, IconPlusOutlineRegular,
  IconPersonalizationOutlineRegular, IconSendOutlineRegular, IconWarningOutlineRegular, IconWrapLinesOutlineRegular, Menu,
  useMenuState, type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { StackMode } from '@deepseek-ai/dsh-session-defaults/types'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import type { Choice, ChoiceGroup, Copy, ValueName } from './catalog.ts'
import { FIELDS } from './fields.ts'
import type { MenuField } from './layers.ts'
import { TraceLabel } from './SourceMark.tsx'
import css from './Composer.module.css'

/** 菜单里“沿用”的 id；层的值不会用到它。 */
const INHERIT = ':inherit'

type MenuSearchProps = Pick<ComponentProps<typeof Menu>, 'maxVisibleRows' | 'search'>

/** 多于这么多项时，菜单带搜索框，并且最多显示这么多行。 */
export const MENU_ROWS = 10

/**
 * 画聊天框的外框。
 * @param props.above - 输入框上方的控件。
 * @param props.text - 输入框里的文字。
 * @param props.start - 工具行左侧的控件。
 * @param props.end - 工具行右侧的控件。
 * @param props.rows - 上方的控件是否排成多行。
 * @returns 聊天框。
 */
export function ComposerFrame({ above, text, start, end, rows = false }: {
  readonly above: ReactNode
  readonly text: ReactNode
  readonly start: ReactNode
  readonly end: ReactNode
  readonly rows?: boolean
}): ReactNode {
  return (
    <div className={css.stage}>
      <div className={css.above} data-rows={rows || undefined}>{above}</div>
      <div className={css.card}>
        {text}
        <div className={css.toolbar}>
          <div className={css.start}>
            <span className={css.round} aria-hidden="true"><IconPlusOutlineRegular size={16} /></span>
            {start}
          </div>
          <div className={css.end}>
            {end}
            <span className={css.round} aria-hidden="true"><IconSendOutlineRegular size={16} /></span>
          </div>
        </div>
      </div>
    </div>
  )
}

/** 一个字段的菜单。 */
export interface FieldMenuProps {
  readonly field: MenuField
  /** 控件显示的值；没有时显示字段名。 */
  readonly shown: ValueName | undefined
  /** 显示的值是沿用来的，用浅色。 */
  readonly muted?: boolean
  readonly choices: readonly ChoiceGroup[]
  /** 自己设的值；沿用时为 undefined。 */
  readonly selected: string | undefined
  /** 沿用时得到的值。 */
  readonly inherited: string
  readonly disabled: boolean
  /** 选择一个值；`undefined` 表示沿用。 */
  readonly onChoose: (id: string | undefined) => void
  readonly t: Copy
}

/**
 * 画一个字段的控件，点开是可选的值，第一项是沿用。
 * @param props - 显示的值、选项和回调。
 * @returns 按钮和菜单。
 */
export function FieldMenu({ field, shown, muted = false, choices, selected, inherited, disabled, onChoose, t }: FieldMenuProps): ReactNode {
  const menu = useMenuState((id) => { onChoose(id === INHERIT ? undefined : id) })
  const spec = FIELDS[field]
  const found = useChoiceSearch(choices, spec.searchable === true, t)
  const Icon = shown?.icon ?? spec.icon
  const text = shown?.text ?? t(`field.${field}`)
  const gone = shown?.usable === false
  const items: MenuEntry[] = [
    { id: INHERIT, icon: <IconWrapLinesOutlineRegular size={16} />, label: <TraceLabel name={t('inherit')} value={inherited} /> },
    { type: 'separator', id: 'inherit-end' },
    ...menuEntries(found.groups),
  ]
  return (
    <Menu open={menu.open} portal autoFocus items={found.searching ? menuEntries(found.groups) : items} {...found.menu}
      selectedIds={[selected ?? INHERIT]} onSelect={menu.select} onClose={menu.close}
      anchor={(
        <button type="button" className={css.trigger} disabled={disabled} aria-haspopup="menu" aria-expanded={menu.open}
          aria-label={t('field.named', { field: t(`label.${field}`), value: valueLabel(shown, t) })}
          onClick={() => {
            found.reset()
            menu.toggle()
          }}>
          {spec.glyph && <span className={css.glyph}><Icon size={16} /></span>}
          {gone && <span className={css.warning}><IconWarningOutlineRegular size={14} /></span>}
          <span className={css.text} data-unset={muted || shown === undefined || undefined} data-gone={gone || undefined}>{text}</span>
          {spec.chevron && <span className={css.chevron}><IconChevronDownOutlineRegular size={14} /></span>}
        </button>
      )} />
  )
}

/**
 * 给选项较多的菜单加上搜索框。
 * @param groups - 全部选项。
 * @param searchable - 选项超过 {@link MENU_ROWS} 时是否显示搜索框。
 * @param t - 文案。
 * @returns 符合搜索文字的选项、菜单的搜索属性，以及清除搜索文字的回调。
 */
export function useChoiceSearch(groups: readonly ChoiceGroup[], searchable: boolean, t: Copy): {
  readonly groups: readonly ChoiceGroup[]
  readonly searching: boolean
  readonly menu: MenuSearchProps
  readonly reset: () => void
} {
  const [query, setQuery] = useState('')
  const reset = useCallback((): void => { setQuery('') }, [])
  const index = useMemo(() => new TextSearchIndex(groups.flatMap(({ choices }) => choices), ({ label }) => ({ fuzzy: [label] })), [groups])
  const long = searchable && groups.reduce((sum, { choices }) => sum + choices.length, 0) > MENU_ROWS
  const searching = long && query.trim() !== ''
  const shown = useMemo(() => {
    if (!searching) return groups
    const found = new Set<Choice>(index.search(query))
    return groups.map(group => ({ ...group, choices: group.choices.filter(choice => found.has(choice)) }))
  }, [groups, index, query, searching])
  const menu: MenuSearchProps = long
    ? {
      maxVisibleRows: MENU_ROWS,
      search: { label: t('targets.search'), value: query, onChange: setQuery, emptyMessage: t('targets.searchEmpty'), skipAutoFocusOnTouch: true },
    }
    : {}
  return { groups: shown, searching, menu, reset }
}

/**
 * 画会话使用的提示词预设的数量。
 * @param props.count - 数量。
 * @param props.t - 文案。
 * @returns 图标和数量。
 */
export function PromptCount({ count, t }: { readonly count: number; readonly t: Copy }): ReactNode {
  return (
    <span className={css.static}>
      <IconPersonalizationOutlineRegular size={16} />
      <span className={css.text} data-unset={count === 0 || undefined}>{count === 0 ? t('prompts.none') : t('prompts.count', { count })}</span>
    </span>
  )
}

const STACK_ICONS = { append: IconFilesDiffOutlineRegular, replace: IconArchiveOffOutlineRegular } as const

/**
 * 画叠加方式的图标按钮和菜单。
 * @param props.value - 现在的方式。
 * @param props.append - 叠加的文案；叠加不决定先后的内容使用另一条。
 * @param props.disabled - 不能改时为 true。
 * @param props.onChange - 选择另一种方式。
 * @param props.t - 文案。
 * @returns 按钮和菜单。
 */
export function StackModeMenu({ value, append = 'stack.append', disabled = false, onChange, t }: {
  readonly value: StackMode
  readonly append?: 'stack.append' | 'stack.combine'
  readonly disabled?: boolean
  readonly onChange: (value: StackMode) => void
  readonly t: Copy
}): ReactNode {
  const choose = useCallback((id: string): void => { onChange(id === 'replace' ? 'replace' : 'append') }, [onChange])
  const Icon = STACK_ICONS[value]
  const names = { append: t(append), replace: t('stack.replace') }
  return (
    <ActionMenu label={names[value]} selectedIds={[value]} disabled={disabled} onSelect={choose}
      className={css.stackMode} icon={<Icon size={14} />}
      items={(['append', 'replace'] as const).map((mode) => {
        const ModeIcon = STACK_ICONS[mode]
        return { id: mode, label: names[mode], icon: <ModeIcon size={16} /> }
      })} />
  )
}

/**
 * 把分组的选项写成菜单项。
 * @param groups - 分组的选项。
 * @returns 菜单项；有标题的组前面加标题。
 */
export function menuEntries(groups: readonly ChoiceGroup[]): readonly MenuEntry[] {
  return groups.flatMap(({ id, label, choices }): MenuEntry[] => [
    ...label === undefined ? [] : [{ type: 'label' as const, id: `group:${id}`, text: label }],
    ...choices.map(({ icon: Icon, badge, note, ...choice }): MenuEntry => ({
      id: choice.id,
      disabled: choice.disabled === true,
      ...Icon === undefined ? {} : { icon: <Icon size={16} /> },
      label: badge === undefined
        ? note === undefined ? choice.label : <TraceLabel name={choice.label} value={note} />
        : <span className={css.badged}>{choice.label}<span className={css.badge}>{badge}</span></span>,
    })),
  ])
}

function valueLabel(shown: ValueName | undefined, t: Copy): string {
  if (shown === undefined) return t('inherit')
  return shown.usable ? shown.text : t('value.unusable', { value: shown.text })
}
