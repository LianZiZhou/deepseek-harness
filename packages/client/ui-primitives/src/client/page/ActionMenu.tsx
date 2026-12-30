/** Buttons that open menus, and icon-only actions. */
import { useCallback, useState, type MouseEvent, type ReactNode } from 'react'
import clsx from 'clsx'
import { Button } from '../Button.tsx'
import { IconChevronDownOutlineRegular, IconEllipsisOutlineRegular } from '../icons/index.tsx'
import { Menu, type MenuEntry } from '../Menu.tsx'
import { Tooltip } from '../Tooltip.tsx'
import css from './ActionMenu.module.css'

/** Open state of a menu anchored on one control. */
export interface MenuState {
  readonly open: boolean
  readonly toggle: () => void
  readonly close: () => void
  readonly select: (id: string) => void
}

/**
 * Keep the open state of a menu that closes on a choice.
 * @param onSelect - receives the chosen entry's id.
 * @returns the state and its transitions.
 */
export function useMenuState(onSelect: (id: string) => void): MenuState {
  const [open, setOpen] = useState(false)
  const toggle = useCallback(() => { setOpen(state => !state) }, [])
  const close = useCallback(() => { setOpen(false) }, [])
  const select = useCallback((id: string) => {
    setOpen(false)
    onSelect(id)
  }, [onSelect])
  return { open, toggle, close, select }
}

/** Props of {@link ChoiceMenu}. */
export interface ChoiceMenuProps {
  /** What the menu chooses, shown before the value and in the accessible name. */
  readonly label: string
  /** Text of the current choice. */
  readonly value: string
  readonly items: readonly MenuEntry[]
  /** Id of the current choice. */
  readonly selected?: string
  readonly onSelect: (id: string) => void
  readonly icon?: ReactNode
  /** Show the value alone. */
  readonly bare?: boolean
  readonly disabled?: boolean
}

/**
 * Render a button that names the current choice and opens a menu of the others.
 * @param props - the choice's name, value, and entries, and the callback.
 * @returns the button and its menu.
 */
export function ChoiceMenu({ label, value, items, selected, onSelect, icon, bare = false, disabled = false }: ChoiceMenuProps): ReactNode {
  const menu = useMenuState(onSelect)
  const anchor = (
    <Button variant={bare ? 'ghost' : 'outline'} size="sm" className={css.choice} aria-haspopup="menu" aria-expanded={menu.open}
      aria-label={`${label}: ${value}`} icon={icon} disabled={disabled} onClick={menu.toggle}
    >
      {bare ? null : <span className={css.choiceLabel}>{label}</span>}
      <span className={css.choiceValue}>{value}</span>
      <IconChevronDownOutlineRegular size={12} aria-hidden="true" />
    </Button>
  )
  return (
    <Menu open={menu.open} anchor={anchor} items={items} onSelect={menu.select} onClose={menu.close} portal autoFocus align="end"
      {...selected === undefined ? {} : { selectedIds: [selected] }} />
  )
}

/** Props of {@link GlyphButton}. */
export interface GlyphButtonProps {
  /** Accessible name and tooltip. */
  readonly label: string
  readonly children: ReactNode
  readonly onClick: (event: MouseEvent<HTMLButtonElement>) => void
  readonly disabled?: boolean
  /** Ignore presses while a write is in flight; the button keeps keyboard focus, which `disabled` would drop. */
  readonly busy?: boolean
  /** Set for a button that opens a menu. */
  readonly expanded?: boolean
  /** Mark the button as holding a choice that its closed menu names. */
  readonly active?: boolean
  /** Color the button for an action that destroys something. */
  readonly danger?: boolean
  readonly className?: string | undefined
}

/**
 * Render a 28px icon button with a tooltip.
 * @param props - the accessible name, the icon, and the button's state and action.
 * @returns the button.
 */
export function GlyphButton({
  label, children, onClick, disabled, busy = false, expanded, active, danger, className,
}: GlyphButtonProps): ReactNode {
  const press = useCallback((event: MouseEvent<HTMLButtonElement>): void => { if (!busy) onClick(event) }, [busy, onClick])
  return (
    <Tooltip label={label} side="bottom" delayMs={300} portal>
      <button type="button" className={clsx(css.iconButton, className)} aria-label={label} disabled={disabled}
        aria-disabled={busy || undefined} data-active={active || undefined} data-danger={danger || undefined}
        {...expanded === undefined ? {} : { 'aria-haspopup': 'menu' as const, 'aria-expanded': expanded }} onClick={press}>
        {children}
      </button>
    </Tooltip>
  )
}

/** Props of {@link ActionMenu}. */
export interface ActionMenuProps {
  /** Accessible name and tooltip of the button. */
  readonly label: string
  readonly items: readonly MenuEntry[]
  readonly disabled?: boolean
  /** Ignore presses while a write is in flight; the button keeps keyboard focus. */
  readonly busy?: boolean
  readonly onSelect: (id: string) => void
  /** The button's glyph; three dots without one. */
  readonly icon?: ReactNode
  readonly active?: boolean
  readonly selectedIds?: readonly string[]
  readonly className?: string | undefined
}

/**
 * Render an icon button that opens a menu of actions.
 * @param props - the button's name, its entries, and the choice callback.
 * @returns the button and its menu.
 */
export function ActionMenu({ label, items, disabled, busy, onSelect, icon, active, selectedIds, className }: ActionMenuProps): ReactNode {
  const menu = useMenuState(onSelect)
  const anchor = (
    <GlyphButton label={label} expanded={menu.open} onClick={menu.toggle} className={className}
      {...disabled === undefined ? {} : { disabled }} {...busy === undefined ? {} : { busy }} {...active === undefined ? {} : { active }}
    >
      {icon ?? <IconEllipsisOutlineRegular size={16} aria-hidden="true" />}
    </GlyphButton>
  )
  return (
    <Menu open={menu.open} anchor={anchor} items={items} onSelect={menu.select} onClose={menu.close} portal autoFocus align="end"
      {...selectedIds === undefined ? {} : { selectedIds }} />
  )
}
