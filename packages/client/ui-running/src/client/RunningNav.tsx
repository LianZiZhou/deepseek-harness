/** The sidebar entry of the running page: its glyph and the number of running items. */

import type { ReactNode } from 'react'
import { IconPlayOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { NS } from './locales.ts'
import type { RunningItem } from './running-items.ts'
import css from './RunningNav.module.css'

/**
 * Draw the entry's glyph at the size the sidebar asks for; the sidebar names the row.
 * @param props - the sidebar's icon share.
 * @returns the decorative glyph.
 */
export function RunningNavIcon({ size }: PropsRuntime<'sidebar.panellist'>): ReactNode {
  return <IconPlayOutlineRegular size={size} />
}

/** Business face of the count. */
export interface RunningNavCountInjected {
  readonly hooks: { readonly items: ObservableSnapshot<readonly RunningItem[]> }
}

/** Full props of the count. */
export type RunningNavCountProps = PropsRuntime<'sidebar.panellist.trailing'> & InjectFace<RunningNavCountInjected> & PropsLocale<typeof NS>

/** Largest count the row spells out; larger counts show as this number followed by `+`. */
const MAX_SHOWN = 99

/**
 * Render the number of running items, nothing at zero. The visible number is decorative; the hidden text beside it
 * describes the row's button.
 * @param props - the items hook, the row's width state, and copy.
 * @returns the count, or null.
 */
export function RunningNavCount({ useItems, wide, t }: RunningNavCountProps): ReactNode {
  const count = useItems(items => items.length)
  if (count === 0) return null
  return (
    <span className={css.count} data-wide={wide ? '' : undefined}>
      <span aria-hidden="true">{count > MAX_SHOWN ? `${MAX_SHOWN}+` : count}</span>
      <span className={css.visuallyHidden}>{t('count', { count })}</span>
    </span>
  )
}
