/** Pictures of what a compaction setting causes. Each is hidden from assistive technology; the text beside it says the same. */

import type { ReactNode } from 'react'
import { ESTIMATED_STEPS, type KeptTokens, type RunEstimate } from '@deepseek-ai/dsh-compaction-insights/estimate'
import css from './figures.module.css'

/** Parts of a request after a compaction, in the order in which they stand in it. */
const KEPT_PARTS = ['fixed', 'summary', 'words', 'recent'] as const

/**
 * Draw the sizes of a run as one line.
 * @param sizes - size of each request.
 * @param top - size at the upper edge.
 * @returns the path in a box of {@link ESTIMATED_STEPS} - 1 by 100.
 */
export function runPath(sizes: readonly number[], top: number): string {
  return sizes.map((size, step) => `${step === 0 ? 'M' : 'L'}${String(step)} ${(100 - size / top * 100).toFixed(1)}`).join('')
}

/**
 * Show how much of the size is full again right after a compaction.
 * @param props.kept - the parts that stay.
 * @param props.of - size at which the next compaction starts.
 * @param props.part - the part that the setting decides.
 * @returns the bar.
 */
export function KeptBar({ kept, of, part }: {
  readonly kept: KeptTokens
  readonly of: number
  readonly part: 'words' | 'recent'
}): ReactNode {
  return (
    <span className={css.bar}>
      {KEPT_PARTS.map(name => kept[name] === 0
        ? null
        : <span key={name} className={css.segment} data-part={name === part ? 'own' : 'other'} style={{ width: `${String(kept[name] / of * 100)}%` }} />)}
    </span>
  )
}

/**
 * Show a run as a small line, with a dot at each summary.
 * @param props.run - the estimate.
 * @param props.top - size at the upper edge, the same for the cards of one row.
 * @returns the line.
 */
export function RunSpark({ run, top }: { readonly run: RunEstimate; readonly top: number }): ReactNode {
  return (
    <span className={css.spark}>
      <svg className={css.sparkLine} viewBox={`0 0 ${String(ESTIMATED_STEPS - 1)} 100`} preserveAspectRatio="none">
        <path d={runPath(run.sizes, top)} />
      </svg>
      <SummaryDots run={run} top={top} />
    </span>
  )
}

/** Runs with more summaries than this show none of them, because the dots would cover the line. */
const MOST_DOTS = 30

/**
 * Mark the requests before which a summary was written, at the size that led to it.
 * @param props.run - the estimate.
 * @param props.top - size at the upper edge of the plot.
 * @returns the dots, positioned inside the plot.
 */
export function SummaryDots({ run, top }: { readonly run: RunEstimate; readonly top: number }): ReactNode {
  if (run.summaries.length > MOST_DOTS) return null
  return run.summaries.map((step) => {
    const index = step - 1
    return run.sizes.slice(index, step).map(size => (
      <span
        key={step}
        className={css.dot}
        style={{ left: `${String(index / (ESTIMATED_STEPS - 1) * 100)}%`, top: `${String(100 - size / top * 100)}%` }}
      />
    ))
  })
}

/**
 * Show whether the conversation goes on while a summary is written.
 * @param props.background - whether it does.
 * @returns two tracks: the conversation above, the summary below.
 */
export function WaitTracks({ background }: { readonly background: boolean }): ReactNode {
  return (
    <span className={css.tracks} data-background={background || undefined}>
      <span className={css.track} data-track="work" />
      {background ? null : <span className={css.track} data-track="work-after" />}
      <span className={css.track} data-track="summary" />
    </span>
  )
}
