/** What the user's own requests would have cost with each compact-at size. */

import { useCallback, useMemo } from 'react'
import type { ReactNode } from 'react'
import type { InsightSize, InsightSizes } from '@deepseek-ai/dsh-compaction-insights/types'
import { costEffect } from '../balance/effects.ts'
import { LinePlot, plotLines, type PlotReading } from '../LinePlot.tsx'
import type { CompactionSettingsTranslate } from '../locales.ts'
import { tokenLabel } from '../sizes.ts'
import css from './UsageSection.module.css'

/** Highest price drawn, against the size in use. The pointer still reads what is above it. */
const HIGHEST_COST = 2

/**
 * Render the curve.
 * @param props.sizes - the compared sizes.
 * @param props.t - copy.
 * @returns the chart, or nothing for sizes that make no line.
 */
export function CostCurve({ sizes, t }: { readonly sizes: InsightSizes; readonly t: CompactionSettingsTranslate }): ReactNode {
  const { compared, currentTokens, betterTokens } = sizes
  const from = compared[0]?.tokens ?? 0
  const to = compared.at(-1)?.tokens ?? 0
  const top = Math.min(HIGHEST_COST, Math.max(...compared.map(size => size.cost))) * 1.08
  const shareOf = useCallback((tokens: number): number => (tokens - from) / (to - from), [from, to])
  const path = useMemo(
    () => compared.map(({ tokens, cost }, index) =>
      `${index === 0 ? 'M' : 'L'}${(shareOf(tokens) * 100).toFixed(2)} ${(100 - cost / top * 100).toFixed(1)}`).join(''),
    [compared, shareOf, top],
  )
  const readingAt = useCallback((share: number): PlotReading => {
    const distance = (tokens: number): number => Math.abs(shareOf(tokens) - share)
    const { tokens, cost, summaries } = compared.reduce((near, size) => distance(size.tokens) < distance(near.tokens) ? size : near)
    return {
      share: shareOf(tokens),
      lines: [t('estimate.threshold', { size: tokenLabel(tokens) }), t('effect.line', { cost: costEffect(t, cost, 1), summaries })],
    }
  }, [compared, shareOf, t])
  if (compared.length < 3) return null
  const mark = ({ tokens, cost }: InsightSize): ReactNode => {
    if (tokens !== currentTokens && tokens !== betterTokens) return null
    return (
      <span
        key={tokens} className={css.mark} data-mark={tokens === currentTokens ? 'now' : 'best'}
        style={{ left: `${String(shareOf(tokens) * 100)}%`, top: `${String(100 - cost / top * 100)}%` }}
      />
    )
  }
  return (
    <LinePlot
      summary={t('usage.curve.alt', { from: tokenLabel(from), to: tokenLabel(to), size: tokenLabel(currentTokens) })}
      reference={{ share: 1 / top, label: t('usage.curve.reference'), labelSide: shareOf(currentTokens) < 0.5 ? 'right' : 'left' }}
      width={100}
      readingAt={readingAt}
      axis={[from, (from + to) / 2, to].map(tokenLabel)}
      legend={[
        { key: 'ring', text: t('usage.now', { size: tokenLabel(currentTokens) }) },
        ...betterTokens === undefined ? [] : [{ key: 'dot' as const, text: t('usage.best', { size: tokenLabel(betterTokens) }) }],
      ]}
      marks={compared.map(mark)}
    >
      <path className={plotLines.current} d={path} />
    </LinePlot>
  )
}
