/** The estimated task as a line: how large each request is, with the default beside the current choice. */

import { useCallback, useState } from 'react'
import type { PointerEvent, ReactNode } from 'react'
import type { CompactionSettingsTranslate } from '../locales.ts'
import { tokenLabel } from '../sizes.ts'
import { ESTIMATED_STEPS, type RunEstimate } from './estimate.ts'
import { runPath, SummaryDots } from './figures.tsx'
import css from './RunChart.module.css'

/** Props of {@link RunChart}. */
export interface RunChartProps {
  readonly run: RunEstimate
  /** Where the current choice compacts. */
  readonly thresholdTokens: number
  /** The default's run; absent while the choice is the default. */
  readonly usual: RunEstimate | undefined
  /** Text alternative of the chart. */
  readonly summary: string
  readonly t: CompactionSettingsTranslate
}

/**
 * Render the chart. Pointing at it reads one request; the figures below the chart hold the totals.
 * @param props - the runs and the copy.
 * @returns the chart with its legend.
 */
export function RunChart({ run, thresholdTokens, usual, summary, t }: RunChartProps): ReactNode {
  const [at, setAt] = useState<number | undefined>(undefined)
  const top = Math.max(thresholdTokens, run.largest, usual?.largest ?? 0) * 1.08
  const height = (tokens: number): string => `${String(100 - tokens / top * 100)}%`
  const point = useCallback((event: PointerEvent<HTMLDivElement>): void => {
    const box = event.currentTarget.getBoundingClientRect()
    if (box.width === 0) return
    const step = Math.round((event.clientX - box.left) / box.width * (ESTIMATED_STEPS - 1))
    setAt(Math.min(ESTIMATED_STEPS - 1, Math.max(0, step)))
  }, [])
  const leave = useCallback((): void => { setAt(undefined) }, [])
  const size = at === undefined ? undefined : run.sizes[at]
  const usualSize = at === undefined ? undefined : usual?.sizes[at]
  return (
    <div className={css.chart}>
      <div className={css.plot} role="img" aria-label={summary} onPointerMove={point} onPointerLeave={leave}>
        <span className={css.threshold} style={{ top: height(thresholdTokens) }}>
          <span className={css.thresholdLabel}>{t('estimate.threshold', { size: tokenLabel(thresholdTokens) })}</span>
        </span>
        <svg className={css.lines} viewBox={`0 0 ${String(ESTIMATED_STEPS - 1)} 100`} preserveAspectRatio="none">
          {usual === undefined ? null : <path className={css.usual} d={runPath(usual.sizes, top)} />}
          <path className={css.current} d={runPath(run.sizes, top)} />
        </svg>
        <SummaryDots run={run} top={top} />
        {at === undefined || size === undefined
          ? null
          : (
            <span className={css.reading} data-side={at > ESTIMATED_STEPS / 2 ? 'left' : 'right'} style={{ left: `${String(at / (ESTIMATED_STEPS - 1) * 100)}%` }}>
              <span className={css.readingText}>
                <span>{t('estimate.step', { step: at + 1 })}</span>
                <span>{`${t('estimate.current')} ${tokenLabel(size)}`}</span>
                {usualSize === undefined ? null : <span>{`${t('estimate.usual')} ${tokenLabel(usualSize)}`}</span>}
              </span>
            </span>
          )}
      </div>
      <div className={css.axis} aria-hidden="true">
        <span>{t('estimate.step', { step: 1 })}</span>
        <span>{t('estimate.step', { step: ESTIMATED_STEPS / 2 })}</span>
        <span>{t('estimate.step', { step: ESTIMATED_STEPS })}</span>
      </div>
      <div className={css.legend} aria-hidden="true">
        <span className={css.key} data-key="current">{t('estimate.current')}</span>
        {usual === undefined ? null : <span className={css.key} data-key="usual">{t('estimate.usual')}</span>}
        <span className={css.key} data-key="summary">{t('estimate.summaryMark')}</span>
      </div>
    </div>
  )
}
