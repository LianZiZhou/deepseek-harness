/** The lines a selection list draws: a three-state group header and a row. The list handles their clicks and keys. */

import type { ReactNode } from 'react'
import { CheckboxMark } from '../Checkbox.tsx'
import { IconChevronDownOutlineRegular, IconChevronRightOutlineRegular } from '../icons/index.tsx'
import type { SelectionState } from './selection-lines.ts'
import css from './SelectionList.module.css'

const CHECKED = { none: false, some: 'mixed', all: true } as const

/** What the list tells a line about itself. */
export interface SelectionLineState {
  /** Whether the line is the list's one tab stop. */
  readonly tabbable: boolean
  /** Whether a Shift+click here and now would reach the line. */
  readonly ranged: boolean
}

/** Props of {@link SelectionListHeader}. */
export interface SelectionListHeaderProps extends SelectionLineState {
  /** Id of the group. */
  readonly id: string
  readonly name: string
  /** Accessible name, such as the group's name with its counts. */
  readonly label: string
  /** Selection of the group; absent on an inert group, which has no checkbox. */
  readonly state?: SelectionState | undefined
  /** Whether the rows are hidden; absent on a group without rows, which has nothing to fold. */
  readonly folded?: boolean | undefined
  /** Counts after the name. */
  readonly count?: string | undefined
  /** Id of the note that describes the group. */
  readonly describedBy?: string | undefined
  /** What follows the name, such as a {@link SelectionListNote} or a button. */
  readonly children?: ReactNode
}

/**
 * Render a group's header.
 * @param props - the group's text, selection, and fold state, and what follows its name.
 * @returns the header as a level-one tree item.
 */
export function SelectionListHeader({
  id, name, label, state, folded, count, describedBy, tabbable, ranged, children,
}: SelectionListHeaderProps): ReactNode {
  const Chevron = folded === true ? IconChevronRightOutlineRegular : IconChevronDownOutlineRegular
  return (
    <div role="treeitem" className={css.head} data-item={id} data-ranged={ranged || undefined} aria-level={1} aria-selected={false}
      {...state === undefined ? {} : { 'aria-checked': CHECKED[state] }} {...folded === undefined ? {} : { 'aria-expanded': !folded }}
      tabIndex={tabbable ? 0 : -1} aria-label={label} aria-describedby={describedBy}
    >
      <span className={css.check} data-check="">{state === undefined ? null : <CheckboxMark checked={CHECKED[state]} />}</span>
      <span className={css.title}>
        <span className={css.groupName} title={name}>{name}</span>
        {count === undefined ? null : <span className={css.count}>{count}</span>}
        {folded === undefined ? null : <Chevron size={14} className={css.chevron} aria-hidden="true" />}
      </span>
      {children}
    </div>
  )
}

/**
 * Render the text beside a header's name.
 * @param props.kind - `summary` names what a folded group holds and leaves a narrow list; `explain` says what the group
 * means; `failure` reports an error.
 * @param props.id - id for the header's `describedBy`.
 * @returns the note.
 */
export function SelectionListNote({ kind, id, children }: {
  readonly kind: 'summary' | 'explain' | 'failure'
  readonly id?: string | undefined
  readonly children: ReactNode
}): ReactNode {
  return <span id={id} className={css[kind]}>{children}</span>
}

/** Props of {@link SelectionListRow}. */
export interface SelectionListRowProps extends SelectionLineState {
  /** Key of the item. */
  readonly id: string
  readonly name: string
  /** Accessible name: everything the row shows. */
  readonly label: string
  readonly checked: boolean
  /** Tags after the name. */
  readonly tags?: readonly ReactNode[]
  /** Identifying text of the item, such as an id or a path. */
  readonly detail: string
  /** Text that opens where the detail stands cut; the detail itself without one. */
  readonly detailTitle?: string | undefined
  /** Who the item belongs to, in a column of its own. */
  readonly owner?: string | undefined
  /** {@link SelectionListMark}s at the end of the row. */
  readonly children?: ReactNode
}

/**
 * Render one item.
 * @param props - the item's text and selection.
 * @returns the row as a level-two tree item.
 */
export function SelectionListRow({
  id, name, label, checked, tags = [], detail, detailTitle = detail, owner, tabbable, ranged, children,
}: SelectionListRowProps): ReactNode {
  return (
    <div role="treeitem" className={css.row} data-item={id} data-ranged={ranged || undefined}
      aria-level={2} aria-checked={checked} aria-selected={false} aria-label={label} tabIndex={tabbable ? 0 : -1}
    >
      <span className={css.check}><CheckboxMark checked={checked} /></span>
      <span className={css.main}>
        <span className={css.name}>
          <span className={css.nameText} title={name}>{name}</span>
          {tags.map((tag, at) => <span key={at} className={css.tag}>{tag}</span>)}
        </span>
        <span className={css.detail} title={detailTitle}>{detail}</span>
        {owner === undefined ? null : <span className={css.owner} title={owner}>{owner}</span>}
      </span>
      {children}
    </div>
  )
}

/**
 * Render a short fact at the end of a line.
 * @param props.hidden - keep the space without showing the fact, so equal marks of all rows form a column.
 * @returns the mark.
 */
export function SelectionListMark({ hidden = false, children }: { readonly hidden?: boolean; readonly children: ReactNode }): ReactNode {
  return <span className={css.mark} data-off={hidden || undefined}>{children}</span>
}
