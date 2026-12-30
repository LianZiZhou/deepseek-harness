/** Figures in a row, each with its name above and a note below. */

import type { ReactNode } from 'react'
import css from './FactList.module.css'

/**
 * Render one figure.
 * @param props.label - its name.
 * @param props.value - the figure.
 * @param props.note - what it is compared with or made of.
 * @returns the figure.
 */
export function Fact({ label, value, note }: { readonly label: string; readonly value: string; readonly note: string }): ReactNode {
  return (
    <div className={css.fact}>
      <dt className={css.label}>{label}</dt>
      <dd className={css.value}>{value}</dd>
      <dd className={css.note}>{note}</dd>
    </div>
  )
}

/**
 * Lay figures out in a row that wraps.
 * @param props.children - the figures.
 * @returns the list.
 */
export function FactList({ children }: { readonly children: ReactNode }): ReactNode {
  return <dl className={css.facts}>{children}</dl>
}
