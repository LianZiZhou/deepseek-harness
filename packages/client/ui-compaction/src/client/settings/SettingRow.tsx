/** One row of a settings card: what is set on the left, its control on the right. */

import type { ReactNode } from 'react'
import css from './SettingRow.module.css'

/** Props of {@link SettingRow}. */
export interface SettingRowProps {
  readonly title: string
  /** Id of the hint, for the control's description. */
  readonly hintId: string
  readonly hint: string
  /** The control. */
  readonly children: ReactNode
}

/**
 * Render the row.
 * @param props - title, hint, and control.
 * @returns the row; on a narrow page the control wraps below the text.
 */
export function SettingRow({ title, hintId, hint, children }: SettingRowProps): ReactNode {
  return (
    <div className={css.row}>
      <div className={css.text}>
        <div className={css.title}>{title}</div>
        <p id={hintId} className={css.hint}>{hint}</p>
      </div>
      <div className={css.control}>{children}</div>
    </div>
  )
}
