/** The score of one model and the parts it adds up from. */

import type { ReactNode } from 'react'
import type { ModelInsight } from '@deepseek-ai/dsh-compaction-insights/types'
import type { CompactionSettingsTranslate } from '../locales.ts'
import { partFigure, scoreLevel, scoreTip } from './score.ts'
import css from './UsageSection.module.css'

/**
 * Render the score.
 * @param props.insight - figures of the model.
 * @param props.score - its score.
 * @param props.t - copy.
 * @returns the total, one meter for each part, and a tip for the lowest one.
 */
export function ScoreMeters({ insight, score, t }: {
  readonly insight: ModelInsight
  readonly score: NonNullable<ModelInsight['score']>
  readonly t: CompactionSettingsTranslate
}): ReactNode {
  const tip = scoreTip(t, score.parts)
  return (
    <>
      <div className={css.score}>
        <div className={css.total}>
          <span className={css.totalValue}>{score.total}</span>
          <span className={css.totalLevel}>{scoreLevel(t, score.total)}</span>
        </div>
        <ul className={css.parts}>
          {score.parts.map(({ kind, points, max }) => {
            const label = t(`usage.${kind}`)
            const figure = partFigure(t, kind, insight)
            return (
              <li key={kind} className={css.part}>
                <span className={css.partHead}>
                  <span className={css.partLabel}>{label}</span>
                  <span className={css.partPoints}>{`${String(points)}/${String(max)}`}</span>
                </span>
                <span
                  className={css.meter} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={points}
                  aria-valuetext={figure}
                >
                  <span className={css.meterFill} style={{ width: `${String(points / max * 100)}%` }} />
                </span>
                <span className={css.partFigure} aria-hidden="true">{figure}</span>
              </li>
            )
          })}
        </ul>
      </div>
      {tip === undefined ? null : <p className={css.tip}>{tip}</p>}
    </>
  )
}
