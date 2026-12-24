/** A line chart with one reference line, a legend, and a reading at the pointer. */

import { useCallback, useState } from 'react'
import type { PointerEvent, ReactNode } from 'react'
import css from './LinePlot.module.css'

/** What the pointer reads. */
export interface PlotReading {
  /** Where it stands, as a share of the width. */
  readonly share: number
  readonly lines: readonly string[]
}

/** Props of {@link LinePlot}. */
export interface LinePlotProps {
  /** Text alternative of the chart. */
  readonly summary: string
  /** A labeled horizontal line; `share` counts from the lower edge. `labelSide` is where the paths stay away from the line. */
  readonly reference: { readonly share: number; readonly label: string; readonly labelSide: 'left' | 'right' }
  /** Width of the path coordinates; their height is 100. */
  readonly width: number
  /** Find the reading nearest to a share of the width. */
  readonly readingAt: (share: number) => PlotReading
  /** Labels of the horizontal axis at equal distances. */
  readonly axis: readonly string[]
  readonly legend: readonly { readonly key: 'current' | 'usual' | 'dot' | 'ring'; readonly text: string }[]
  /** Marks laid over the lines. */
  readonly marks?: ReactNode
  /** Paths, drawn with a class of {@link plotLines}. */
  readonly children: ReactNode
}

/** Classes of the two lines. */
export const plotLines = { current: css.current, usual: css.usual }

/**
 * Render the chart. The figures and texts around it hold what the pointer reads.
 * @param props - the lines, their coordinates, and the copy.
 * @returns the chart with its axis and legend.
 */
export function LinePlot({ summary, reference, width, readingAt, axis, legend, marks, children }: LinePlotProps): ReactNode {
  const [pointed, setPointed] = useState<number | undefined>(undefined)
  const point = useCallback((event: PointerEvent<HTMLDivElement>): void => {
    const box = event.currentTarget.getBoundingClientRect()
    if (box.width > 0) setPointed(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)))
  }, [])
  const leave = useCallback((): void => { setPointed(undefined) }, [])
  const reading = pointed === undefined ? undefined : readingAt(pointed)
  return (
    <div className={css.chart}>
      <div className={css.plot} role="img" aria-label={summary} onPointerMove={point} onPointerLeave={leave}>
        <span className={css.threshold} style={{ top: `${String(100 - reference.share * 100)}%` }}>
          <span className={css.thresholdLabel} data-side={reference.labelSide}>{reference.label}</span>
        </span>
        <svg className={css.lines} viewBox={`0 0 ${String(width)} 100`} preserveAspectRatio="none">{children}</svg>
        {marks}
        {reading === undefined
          ? null
          : (
            <span className={css.reading} data-side={reading.share > 0.5 ? 'left' : 'right'} style={{ left: `${String(reading.share * 100)}%` }}>
              <span className={css.readingText}>{reading.lines.map(line => <span key={line}>{line}</span>)}</span>
            </span>
          )}
      </div>
      <div className={css.axis} aria-hidden="true">{axis.map(label => <span key={label}>{label}</span>)}</div>
      <div className={css.legend} aria-hidden="true">
        {legend.map(({ key, text }) => <span key={key} className={css.key} data-key={key}>{text}</span>)}
      </div>
    </div>
  )
}
