/** The estimated task as a line: how large each request is, with the default beside the current choice. */

import { useCallback } from 'react'
import type { ReactNode } from 'react'
import { ESTIMATED_STEPS, type RunEstimate } from '@deepseek-ai/dsh-compaction-insights/estimate'
import { LinePlot, plotLines, type PlotReading } from '../LinePlot.tsx'
import type { CompactionSettingsTranslate } from '../locales.ts'
import { tokenLabel } from '../sizes.ts'
import { runPath, SummaryDots } from './figures.tsx'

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
  const top = Math.max(thresholdTokens, run.largest, usual?.largest ?? 0) * 1.08
  const readingAt = useCallback((share: number): PlotReading => {
    const at = Math.round(share * (ESTIMATED_STEPS - 1))
    const line = (label: string, size: number | undefined): string[] => size === undefined ? [] : [`${label} ${tokenLabel(size)}`]
    return {
      share: at / (ESTIMATED_STEPS - 1),
      lines: [
        t('estimate.step', { step: at + 1 }),
        ...line(t('estimate.current'), run.sizes[at]),
        ...line(t('estimate.usual'), usual?.sizes[at]),
      ],
    }
  }, [run, t, usual])
  return (
    <LinePlot
      summary={summary}
      reference={{ share: thresholdTokens / top, label: t('estimate.threshold', { size: tokenLabel(thresholdTokens) }), labelSide: 'left' }}
      width={ESTIMATED_STEPS - 1}
      readingAt={readingAt}
      axis={[1, ESTIMATED_STEPS / 2, ESTIMATED_STEPS].map(step => t('estimate.step', { step }))}
      legend={[
        { key: 'current', text: t('estimate.current') },
        ...usual === undefined ? [] : [{ key: 'usual' as const, text: t('estimate.usual') }],
        { key: 'dot', text: t('estimate.summaryMark') },
      ]}
      marks={<SummaryDots run={run} top={top} />}
    >
      {usual === undefined ? null : <path className={plotLines.usual} d={runPath(usual.sizes, top)} />}
      <path className={plotLines.current} d={runPath(run.sizes, top)} />
    </LinePlot>
  )
}
