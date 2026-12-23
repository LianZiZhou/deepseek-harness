/** Displays that show the summary itself: its streaming text and its outline. */

import { memo, useMemo, useState, type ReactNode } from 'react'
import clsx from 'clsx'
import { formatEstimate } from './facts.ts'
import type { DisplayProps } from './parts.tsx'
import { inlineRuns, SummaryLineReader, summaryOutline, type SummaryLine } from './summary-lines.ts'
import css from './progress.module.css'

/** Read growing text into lines; finished lines keep their identity, so only the last row renders again. */
function useSummaryLines(text: string): readonly SummaryLine[] {
  const [reader] = useState(() => new SummaryLineReader())
  return useMemo(() => reader.read(text), [reader, text])
}

/** One line's text; code stays literal, other lines show their bold and code parts. */
function lineText(line: SummaryLine): ReactNode {
  if (line.kind === 'code') return line.text
  return inlineRuns(line).map((run, index) => {
    if (run.kind === 'plain') return run.text
    return <span key={index} className={run.kind === 'strong' ? css.strong : css.code}>{run.text}</span>
  })
}

const Line = memo(function Line({ line, oneLine = false }: { line: SummaryLine; oneLine?: boolean }): ReactNode {
  return (
    <div className={clsx(css.line, oneLine && css.oneLine)} data-kind={line.kind} data-depth={line.depth}>
      {line.kind === 'bullet' && <span className={css.marker} aria-hidden={line.marker === undefined || undefined}>{line.marker ?? '•'}</span>}
      <span className={css.lineText}>{lineText(line)}</span>
    </div>
  )
})

/** Row count from which the box certainly overflows, so its upper edge fades. */
const FADE_ROWS = 8

/** Rows that keep the newest one in view until the reader scrolls up; the browser holds the position without script. */
function PinnedRows({ label, lines, dimmed = false, oneLine = false, className }: {
  label: string
  lines: readonly SummaryLine[]
  dimmed?: boolean
  oneLine?: boolean
  className: string | undefined
}): ReactNode {
  return (
    <div className={clsx(css.pinned, className)} data-dimmed={dimmed || undefined} data-fade={lines.length > FADE_ROWS || undefined}
      role="region" aria-label={label} tabIndex={0}>
      <div className={css.rows}>
        {lines.map((line, index) => <Line key={index} line={line} oneLine={oneLine} />)}
      </div>
    </div>
  )
}

/** Widths of the placeholder rows, in percent. */
const PLACEHOLDER_ROWS = [92, 76, 84] as const

/** Placeholder rows until the first text arrives, below what the model reads. */
function Reading({ run, t, className }: Pick<DisplayProps, 'run' | 't'> & { className: string | undefined }): ReactNode {
  const tokens = run.request?.inputTokens ?? run.shadowedTokens
  return (
    <div className={clsx(css.reading, className)}>
      {t('reading', { items: run.shadowedItems, tokens: formatEstimate(tokens, false, t) })}
      {PLACEHOLDER_ROWS.map(width => <span key={width} className={css.placeholder} aria-hidden="true" style={{ width: `${width}%` }} />)}
    </div>
  )
}

/**
 * Render the summary text as it arrives; the reasoning stands in until the first summary text.
 * @param props - run facts and text.
 * @returns the text box.
 */
export function StreamDisplay({ run, text, thinking, t }: DisplayProps): ReactNode {
  const reasoning = text === ''
  const lines = useSummaryLines(reasoning ? thinking : text)
  if (lines.length === 0) return <Reading run={run} t={t} className={css.streamBox} />
  return (
    <PinnedRows
      label={t(reasoning ? 'text.thinking' : 'text.summary')}
      lines={lines}
      dimmed={reasoning}
      className={css.streamBox}
    />
  )
}

/**
 * Render the headings and items of the summary as they appear; the reasoning stands in until the first summary text.
 * @param props - run facts and text.
 * @returns the outline with its counts.
 */
export function OutlineDisplay({ run, text, thinking, t }: DisplayProps): ReactNode {
  const lines = useSummaryLines(text === '' ? thinking : text)
  const outline = useMemo(() => summaryOutline(text === '' ? [] : lines), [lines, text])
  if (lines.length === 0) return <Reading run={run} t={t} className={css.outlineBox} />
  if (text === '') return <PinnedRows label={t('text.thinking')} lines={lines} dimmed className={css.outlineBox} />
  return (
    <div className={css.outlineBox}>
      <div className={css.outlineCount}>{t('outline.count', { sections: outline.sections, items: outline.items })}</div>
      <PinnedRows label={t('display.outline')} lines={outline.entries} oneLine className={css.outlineRows} />
    </div>
  )
}
