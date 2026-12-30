/** A link to the page that a statement was read from. */

import type { ReactNode } from 'react'
import type { CompactionSettingsTranslate } from '../locales.ts'
import css from './SourceLink.module.css'

/**
 * Render the link, named by the site it opens.
 * @param props.url - address of the source.
 * @param props.t - copy.
 * @returns the link.
 */
export function SourceLink({ url, t }: { readonly url: string; readonly t: CompactionSettingsTranslate }): ReactNode {
  return (
    <a className={css.link} href={url} target="_blank" rel="noreferrer noopener">
      {t('source', { site: new URL(url).hostname })}
    </a>
  )
}
