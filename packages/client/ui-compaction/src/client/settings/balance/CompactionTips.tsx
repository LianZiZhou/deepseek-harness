/** Habits that help more than any setting, each with the page that explains it. */

import type { ReactNode } from 'react'
import type { CompactionSettingsTranslate } from '../locales.ts'
import { SourceLink } from './SourceLink.tsx'
import css from './CompactionTips.module.css'

const TIPS = [
  { id: 'break', source: 'https://code.claude.com/docs/en/prompt-caching.md' },
  { id: 'focus', source: 'https://claude.com/resources/articles/using-claude-code-session-management-and-1m-context' },
  { id: 'rules', source: 'https://arxiv.org/pdf/2608.11242' },
  { id: 'task', source: 'https://learn.chatgpt.com/guides/best-practices.md' },
  { id: 'model', source: 'https://code.claude.com/docs/en/prompt-caching.md' },
] as const

/**
 * Render the tips.
 * @param props.t - copy.
 * @returns the list.
 */
export function CompactionTips({ t }: { readonly t: CompactionSettingsTranslate }): ReactNode {
  return (
    <ul className={css.tips}>
      {TIPS.map(({ id, source }) => (
        <li key={id} className={css.tip}>
          <span className={css.title}>{t(`tips.${id}`)}</span>
          <span className={css.text}>
            {t(`tips.${id}.text`)}
            {' '}
            <SourceLink url={source} t={t} />
          </span>
        </li>
      ))}
    </ul>
  )
}
