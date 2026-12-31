/** 聊天框外观的部件：外框、一个字段的菜单和叠加方式。设置页、套装编辑器和最终结果共用。 */
import { useCallback, type ReactNode } from 'react'
import {
  ActionMenu, IconArchiveOffOutlineRegular, IconChevronDownOutlineRegular, IconFilesDiffOutlineRegular, IconPlusOutlineRegular,
  IconSendOutlineRegular, IconWarningOutlineRegular, IconWrapLinesOutlineRegular, Menu, useMenuState, type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { StackMode } from '@deepseek-ai/dsh-session-defaults/types'
import type { ChoiceGroup, Copy, ValueName } from './catalog.ts'
import { FIELDS } from './fields.ts'
import type { ComposerField } from './layers.ts'
import { TraceLabel } from './SourceMark.tsx'
import css from './Composer.module.css'

/** 菜单里“沿用”的 id；层的值不会用到它。 */
const INHERIT = ':inherit'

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
  readonly field: ComposerField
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
  const Icon = shown?.icon ?? spec.icon
  const text = shown?.text ?? t(`field.${field}`)
  const gone = shown?.usable === false
  const items: MenuEntry[] = [
    { id: INHERIT, icon: <IconWrapLinesOutlineRegular size={16} />, label: <TraceLabel name={t('inherit')} value={inherited} /> },
    { type: 'separator', id: 'inherit-end' },
    ...menuEntries(choices),
  ]
  return (
    <Menu open={menu.open} portal autoFocus items={items} selectedIds={[selected ?? INHERIT]} onSelect={menu.select} onClose={menu.close}
      anchor={(
        <button type="button" className={css.trigger} disabled={disabled} aria-haspopup="menu" aria-expanded={menu.open}
          aria-label={t('field.named', { field: t(`label.${field}`), value: valueLabel(shown, t) })} onClick={menu.toggle}>
          {spec.glyph && <span className={css.glyph}><Icon size={16} /></span>}
          {gone && <span className={css.warning}><IconWarningOutlineRegular size={14} /></span>}
          <span className={css.text} data-unset={muted || shown === undefined || undefined} data-gone={gone || undefined}>{text}</span>
          {spec.chevron && <span className={css.chevron}><IconChevronDownOutlineRegular size={14} /></span>}
        </button>
      )} />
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
    ...choices.map(({ icon: Icon, badge, ...choice }): MenuEntry => ({
      id: choice.id,
      disabled: choice.disabled === true,
      ...Icon === undefined ? {} : { icon: <Icon size={16} /> },
      label: badge === undefined
        ? choice.label
        : <span className={css.badged}>{choice.label}<span className={css.badge}>{badge}</span></span>,
    })),
  ])
}

function valueLabel(shown: ValueName | undefined, t: Copy): string {
  if (shown === undefined) return t('inherit')
  return shown.usable ? shown.text : t('value.unusable', { value: shown.text })
}
