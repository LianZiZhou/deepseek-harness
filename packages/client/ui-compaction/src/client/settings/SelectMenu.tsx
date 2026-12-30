/** A button that shows the current choice and opens a menu of the others. */

import { useCallback, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import clsx from 'clsx'
import { IconChevronDownOutlineRegular, Menu } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './SelectMenu.module.css'

/** Search field of a menu whose owner filters the rows. */
export interface SelectSearch {
  /** Names the field and is its placeholder. */
  readonly label: string
  readonly value: string
  readonly emptyMessage: string
  readonly onChange: (query: string) => void
}

/** Props of {@link SelectMenu}. */
export interface SelectMenuProps {
  readonly id: string
  /** What is chosen; with the value it names the button. */
  readonly label: string
  /** Text of the current choice. */
  readonly value: string
  readonly items: readonly MenuEntry[]
  /** Row of the current choice. */
  readonly selected: string
  readonly disabled: boolean
  /** Draw the button without a fill, for a table. */
  readonly quiet?: boolean
  /** Show the arrow alone, beside a field that already shows the value. */
  readonly bare?: boolean
  readonly describedBy?: string | undefined
  readonly search?: SelectSearch | undefined
  /** Rows pinned below the list, such as a retry. */
  readonly footer?: readonly MenuEntry[] | undefined
  /** Called with the chosen row. */
  readonly onSelect: (id: string) => void
  /** Called for a footer row; the menu stays open. */
  readonly onFooter?: ((id: string) => void) | undefined
}

/**
 * Render the button and its menu.
 * @param props - the choice, its rows, and the callback.
 * @returns the control.
 */
export function SelectMenu(props: SelectMenuProps): ReactNode {
  const { id, label, value, items, selected, disabled, quiet = false, bare = false } = props
  const { describedBy, search, footer, onSelect, onFooter } = props
  const [opened, setOpen] = useState(false)
  const open = opened && !disabled
  const change = search?.onChange
  const close = useCallback((): void => {
    setOpen(false)
    change?.('')
  }, [change])
  const toggle = useCallback((): void => { setOpen(shown => !shown) }, [])
  const select = useCallback((row: string): void => {
    if (footer?.some(entry => entry.id === row) === true) {
      onFooter?.(row)
      return
    }
    close()
    onSelect(row)
  }, [close, footer, onFooter, onSelect])
  const field = useMemo(() => search === undefined ? undefined : { ...search, skipAutoFocusOnTouch: true }, [search])
  return (
    <Menu
      className={css.anchor}
      portal
      align="end"
      autoFocus
      open={open}
      onClose={close}
      items={items}
      selectedId={selected}
      search={field}
      {...footer === undefined ? {} : { footer }}
      onSelect={select}
      anchor={(
        <button
          type="button"
          id={id}
          className={clsx(css.button, quiet && css.quiet, bare && css.bare)}
          disabled={disabled}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={`${label}: ${value}`}
          aria-describedby={describedBy}
          onClick={toggle}
        >
          {bare ? null : <span className={css.value}>{value}</span>}
          <IconChevronDownOutlineRegular size={12} className={css.chevron} />
        </button>
      )}
    />
  )
}
