/**
 * The parts only a provider's own page uses around the editor's fields: titled groups in cards, and the save bar that
 * floats over them while a change is staged.
 */

import type { ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ModelsKey } from './locales.ts'
import styles from './ModelsSection.module.css'

/** Props of {@link EditorPageSection}. */
export interface EditorPageSectionProps {
  /** Heading text, which also names the section for assistive technology. */
  title: string
  /** One line under the heading. */
  hint?: string
  /** Action on the whole group, at the end of the heading line. */
  action?: ReactNode
  /** The card's rows; without any, the section is its heading and hint. */
  children?: ReactNode
}

/**
 * Render one titled group of settings.
 * @param props - heading, hint, action, and rows.
 * @returns the section.
 */
export function EditorPageSection({ title, hint, action, children }: EditorPageSectionProps): ReactNode {
  return (
    <section className={styles['pageSection']} aria-label={title}>
      {action === undefined
        ? <h3 className={styles['pageHeading']}>{title}</h3>
        : (
          <div className={styles['pageHeadingLine']}>
            <h3 className={styles['pageHeading']}>{title}</h3>
            {action}
          </div>
        )}
      {hint === undefined ? null : <p className={styles['pageHint']}>{hint}</p>}
      {children === undefined || children === null ? null : <div className={styles['pageCard']}>{children}</div>}
    </section>
  )
}

/** Props of {@link EditorSaveBar}. */
export interface EditorSaveBarProps {
  /** Section copy. */
  t: (key: ModelsKey) => string
  /** Number of staged changes. */
  changes: number
  /** Whether saving adds the provider, which needs no change. */
  adding: boolean
  /** Whether a save is in flight. */
  busy: boolean
  /** Whether saving is unavailable. */
  submitDisabled: boolean
  /** Drop every staged change. */
  onCancel: () => void
  /** Save the staged changes. */
  onSubmit: () => void
  /** Why the last save was refused. */
  children?: ReactNode
}

/**
 * Render the save bar of a provider page.
 * @param props - staged-change state and the two actions.
 * @returns the bar.
 */
export function EditorSaveBar(props: EditorSaveBarProps): ReactNode {
  const { t, adding, busy } = props
  const status = adding ? t('pageNotAdded') : t('pageUnsaved').replace('{count}', () => String(props.changes))
  const [idle, running] = adding ? ['pageAdd', 'pageAdding'] as const : ['apply', 'applying'] as const
  return (
    <div className={styles['saveBar']}>
      <div className={styles['saveBarText']}>
        <span role="status">{status}</span>
        {props.children}
      </div>
      <Button size="sm" variant="outline" disabled={busy} onClick={props.onCancel}>{t('cancel')}</Button>
      <Button size="sm" variant="primary" disabled={props.submitDisabled} onClick={props.onSubmit}>{t(busy ? running : idle)}</Button>
    </div>
  )
}
