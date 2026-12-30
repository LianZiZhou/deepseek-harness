/** History rows that slide into one checkpoint while the summary is written. */

import type { CSSProperties, ReactNode } from 'react'
import { IconApiOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { foldShare, formatEstimate } from './facts.ts'
import type { DisplayProps } from './parts.tsx'
import css from './progress.module.css'

/** Drawn messages: the side a message sits on and its width in percent. */
const HISTORY_ROWS = [
  { side: 'user', width: 34 }, { side: 'assistant', width: 88 }, { side: 'assistant', width: 62 },
  { side: 'user', width: 46 }, { side: 'assistant', width: 94 }, { side: 'assistant', width: 74 },
  { side: 'user', width: 28 }, { side: 'assistant', width: 82 },
] as const

/** Messages that stay after the checkpoint. */
const KEPT_ROWS = [{ side: 'user', width: 40 }, { side: 'assistant', width: 70 }] as const

/**
 * Render the folding history.
 * @param props - run facts.
 * @returns the checkpoint and the rows that move into it.
 */
export function FoldDisplay({ run, split, t }: DisplayProps): ReactNode {
  const share = foldShare(run, split.summary)
  const rows = HISTORY_ROWS.slice(0, Math.max(1, run.shadowedItems))
  const folded = share * rows.length
  return (
    <div className={css.fold}>
      <div className={css.checkpoint}>
        <IconApiOutlineRegular size={14} aria-hidden="true" />
        <span className={css.checkpointName}>{t('fold.checkpoint')}</span>
        <span className={css.checkpointSize}>
          {t('fold.items', { items: run.shadowedItems })}
          <span className={css.windowArrow}>→</span>
          {t('fold.size', { tokens: formatEstimate(split.summary, run.usage.exact, t) })}
        </span>
      </div>
      <div className={css.foldClip} aria-hidden="true">
        <div className={css.foldRows} style={{ '--fold-rows': folded } as CSSProperties}>
          {rows.map((row, index) => (
            <span key={index} className={css.foldRow} data-side={row.side} data-folded={index < Math.floor(folded) || undefined}
              style={{ width: `${row.width}%` }} />
          ))}
          {KEPT_ROWS.map(row => (
            <span key={row.side} className={css.foldRow} data-side={row.side} data-kept="" style={{ width: `${row.width}%` }} />
          ))}
        </div>
      </div>
    </div>
  )
}
