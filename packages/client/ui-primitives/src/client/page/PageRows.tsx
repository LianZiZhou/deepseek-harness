/** The rows of a page that lists named entries: each row opens its entry, and carries its other controls at the end. */
import type { ReactNode } from 'react'
import clsx from 'clsx'
import { OrderedRow, type RowOrder } from './OrderedRows.tsx'
import css from './PageRows.module.css'

/**
 * Render the card that holds the rows.
 * @param props.label - accessible name of the list.
 * @param props.children - the {@link PageRow}s.
 * @returns the list.
 */
export function PageRows({ label, children }: { readonly label: string; readonly children: ReactNode }): ReactNode {
  return <ul className={css.rows} aria-label={label}>{children}</ul>
}

/** The grip of a row whose place the user changes. */
export interface PageRowGrip {
  readonly order: RowOrder
  /** Accessible name of the grip. */
  readonly label: string
  /** Tooltip of the grip: how to move the row and what the order decides. */
  readonly hint: string
}

/** Props of {@link PageRow}. */
export interface PageRowProps {
  readonly id: string
  /** The entry's display name, which opens it. */
  readonly name: string
  /** Opens the entry; without it the name is plain text. */
  readonly onOpen?: (() => void) | undefined
  /** A mark before the name. */
  readonly icon?: ReactNode
  /** Tags after the name. */
  readonly tags?: ReactNode
  /** Facts under the name, separated by dots; the first one shortens before the others. */
  readonly meta?: readonly string[]
  /** One line in a column of its own; where the list is narrow, its text follows the facts instead. */
  readonly column?: { readonly text: string; readonly content?: ReactNode } | undefined
  /** Marks after the column's text; where the list is narrow, they keep a smaller place of their own. */
  readonly marks?: ReactNode
  /** Controls at the end of the row. */
  readonly end?: ReactNode
  /** Draw the entry as switched off. */
  readonly off?: boolean
  readonly grip?: PageRowGrip | undefined
}

/**
 * Render one entry's row; a press anywhere but on its other controls opens an entry that has a page.
 * @param props - the entry's name, facts, and controls.
 * @returns the list item.
 */
export function PageRow({ id, name, onOpen, icon, tags, meta = [], column, marks, end, off, grip }: PageRowProps): ReactNode {
  const aside = column === undefined || column.text === '' ? [] : [column.text]
  const tooltip = [name, ...meta, ...aside].join('\n')
  return (
    <OrderedRow id={id} order={grip?.order} gripLabel={grip?.label ?? ''} gripHint={grip?.hint ?? ''} off={off === true}
      className={clsx(css.row, grip === undefined && css.still)}
    >
      {icon === undefined ? null : <span className={css.icon} aria-hidden="true">{icon}</span>}
      <div className={css.identity}>
        <span className={css.nameLine}>
          {/* The button covers the row, so its tooltip carries every text of the row that may be cut off. */}
          {onOpen === undefined
            ? <span className={css.name} title={tooltip}>{name}</span>
            : <button type="button" className={css.open} title={tooltip} data-page-entry={id} onClick={onOpen}>{name}</button>}
          {tags}
        </span>
        {meta.length + aside.length === 0
          ? null
          : (
            <span className={css.meta} data-aside-only={meta.length === 0 || undefined}>
              {meta.map((fact, index) => (
                <span key={index} className={css.fact} data-middle={(index > 0 && aside.length > 0) || undefined}>{fact}</span>
              ))}
              {aside.map(text => <span key="aside" className={clsx(css.fact, css.aside)}>{text}</span>)}
            </span>
          )}
      </div>
      {column === undefined && marks == null
        ? null
        : (
          <span className={css.column}>
            {aside.length === 0 ? null : <span className={css.columnText}>{column?.content ?? <span>{column?.text}</span>}</span>}
            {marks == null ? null : <span className={css.marks}>{marks}</span>}
          </span>
        )}
      {end === undefined ? null : <span className={css.end}>{end}</span>}
    </OrderedRow>
  )
}
