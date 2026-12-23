/** The context window as one bar: what stays, the summary, and the part the summary replaces. */

import type { ReactNode } from 'react'
import { foldShare, formatEstimate, formatTokens, percentOf, windowSizes } from './facts.ts'
import type { DisplayProps } from './parts.tsx'
import css from './progress.module.css'

/** Meaning of one bar part or mark. */
type WindowTone = 'kept' | 'summary' | 'replaced' | 'threshold'

function Legend({ tone, name, value }: { tone: WindowTone; name: string; value: string }): ReactNode {
  return (
    <span className={css.legend}>
      <span className={css.swatch} data-tone={tone} aria-hidden="true" />
      {name}
      <span className={css.legendValue}>{value}</span>
    </span>
  )
}

/**
 * Render the context window before and after the compaction.
 * @param props - run facts.
 * @returns the sizes, the bar, and its legend.
 */
export function WindowDisplay({ run, split, t }: DisplayProps): ReactNode {
  const sizes = windowSizes(run, split.summary)
  const width = (tokens: number): string => `${tokens / sizes.scale * 100}%`
  const threshold = run.thresholdTokens
  const tickAt = width(Math.min(sizes.scale, threshold ?? 0))
  const done = run.contextTokensAfter !== undefined
  const remaining = sizes.replaced * (1 - foldShare(run, split.summary))
  const saved = percentOf(sizes.before - sizes.after, sizes.before)
  return (
    <div className={css.window}>
      <div className={css.windowSizes}>
        <span className={css.windowChange}>
          {formatTokens(sizes.before, t)}
          <span className={css.windowArrow}>→</span>
          {formatEstimate(sizes.after, done, t)}
        </span>
        <span>{t('window.saved', { percent: done ? saved : `~${saved}` })}</span>
        {run.contextWindow !== undefined && (
          <span className={css.windowScale}>{t('window.size', { tokens: formatTokens(run.contextWindow, t) })}</span>
        )}
      </div>
      <div className={css.windowBar} aria-hidden="true">
        <div className={css.windowParts}>
          <span className={css.windowPart} data-tone="kept" style={{ width: width(sizes.kept) }} />
          <span className={css.windowPart} data-tone="summary" style={{ width: width(sizes.summary) }} />
          <span className={css.windowPart} data-tone="replaced" style={{ width: width(remaining) }} />
        </div>
        {threshold !== undefined && <span className={css.windowTick} style={{ insetInlineStart: tickAt }} />}
      </div>
      <div className={css.legends}>
        <Legend tone="kept" name={t('window.kept')} value={formatTokens(sizes.kept, t)} />
        <Legend tone="summary" name={t('window.summary')} value={formatEstimate(sizes.summary, done, t)} />
        <Legend tone="replaced" name={t(done ? 'window.replacedDone' : 'window.replaced')} value={formatTokens(sizes.replaced, t)} />
        {threshold !== undefined && <Legend tone="threshold" name={t('window.threshold')} value={formatTokens(threshold, t)} />}
      </div>
    </div>
  )
}
