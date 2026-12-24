/** The four load lanes over one time axis, with a shared cursor, stall marks, and drag selection. */
import { useCallback, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import clsx from 'clsx'
import type { Stall, TimelinePoint, TimeRange } from '../types.ts'
import { durationText, memoryText, percentText, timeText, type PerfTranslate } from './format.ts'
import css from './Timeline.module.css'

/** Horizontal drawing units; the picture stretches to the lane. */
const WIDTH = 1_000
const HEIGHT = 100
/** Shortest drag, as a share of the width, that selects; anything shorter is a click. */
const MIN_DRAG = 0.008
/** Share of the span that one arrow key moves the cursor. */
const KEY_STEP = 0.01

interface Series {
  readonly tone: 'primary' | 'secondary'
  readonly label?: string
  readonly read: (point: TimelinePoint) => number | undefined
}

interface Lane {
  readonly id: string
  readonly title: string
  readonly series: readonly [Series, ...Series[]]
  readonly text: (value: number) => string
  /** Fixed top of the scale; the largest value otherwise. */
  readonly top?: number
  /** Which stalls are marked in the lane. */
  readonly stalls?: Stall['source']
  /** Shown when the period has observations but none for this lane. */
  readonly absent?: string
}

/** A series' line and the filled area below it. Observations that are too far apart are not joined. */
function draw(points: readonly TimelinePoint[], range: TimeRange, top: number, read: Series['read']): { line: string; area: string } {
  let line = ''
  let area = ''
  let run: string[] = []
  let first = 0
  let last = 0
  const finish = (): void => {
    if (run.length === 0) return
    line += `M${run.join('L')}`
    area += `M${first.toFixed(1)},${String(HEIGHT)}L${run.join('L')}L${last.toFixed(1)},${String(HEIGHT)}Z`
    run = []
  }
  let previous: number | undefined
  for (const point of points) {
    const value = read(point)
    if (value === undefined) { finish(); previous = undefined; continue }
    const x = (point.at - range.from) / (range.to - range.from) * WIDTH
    // A merged observation covers a longer time; the start of its span shows whether the previous one is adjacent.
    if (previous !== undefined && point.at - point.spanMs - previous > Math.max(point.spanMs, 2_000)) finish()
    if (run.length === 0) {
      first = Math.max(0, x - point.spanMs / (range.to - range.from) * WIDTH)
      run.push(`${first.toFixed(1)},${(HEIGHT - Math.min(1, value / top) * HEIGHT).toFixed(1)}`)
    }
    run.push(`${x.toFixed(1)},${(HEIGHT - Math.min(1, value / top) * HEIGHT).toFixed(1)}`)
    last = x
    previous = point.at
  }
  finish()
  return { line, area }
}

function nearest(points: readonly TimelinePoint[], at: number): TimelinePoint | undefined {
  let best: TimelinePoint | undefined
  for (const point of points) if (best === undefined || Math.abs(point.at - at) < Math.abs(best.at - at)) best = point
  // An observation stands for its own span, so a time inside a gap has no value.
  return best !== undefined && Math.abs(best.at - at) <= Math.max(best.spanMs, 2_000) ? best : undefined
}

function LaneRow({ lane, points, stalls, shown, focus, t }: {
  readonly lane: Lane
  readonly points: readonly TimelinePoint[]
  readonly stalls: readonly Stall[]
  readonly shown: TimeRange
  readonly focus: TimelinePoint | undefined
  readonly t: PerfTranslate
}) {
  const { series } = lane
  const values = points.flatMap(point => series.flatMap(({ read }) => read(point) ?? []))
  const peak = values.reduce((left, right) => Math.max(left, right), 0)
  const top = lane.top ?? (peak * 1.1 || 1)
  const span = shown.to - shown.from
  const marked = stalls.filter(stall => stall.source === lane.stalls && stall.at <= shown.to && stall.at + stall.durationMs >= shown.from)
  return (
    <div className={css.lane} data-lane={lane.id}>
      <div className={css.head}>
        <span className={css.title}>{lane.title}</span>
        <span className={css.values}>
          {series.map(({ tone, label, read }) => {
            const value = focus === undefined ? undefined : read(focus)
            return (
              <span key={tone} className={css.value}>
                {label !== undefined && <><span className={css.key} data-tone={tone} />{label}</>}
                <span className={css.number}>{value === undefined ? '–' : lane.text(value)}</span>
              </span>
            )
          })}
          <span className={css.peak}>{t('peak', { value: values.length === 0 ? '–' : lane.text(peak) })}</span>
        </span>
      </div>
      <div className={css.plot}>
        <svg viewBox={`0 0 ${String(WIDTH)} ${String(HEIGHT)}`} preserveAspectRatio="none" aria-hidden="true">
          {series.map(({ tone, read }) => {
            const { line, area } = draw(points, shown, top, read)
            return (
              <g key={tone} data-tone={tone}>
                <path className={css.area} d={area} />
                <path className={css.line} d={line} />
              </g>
            )
          })}
        </svg>
        {marked.map(stall => (
          <span key={stall.id} className={css.stall} style={{
            '--at': Math.max(0, (stall.at - shown.from) / span), '--span': stall.durationMs / span,
          } as CSSProperties} />
        ))}
        {values.length === 0 && points.length > 0 && lane.absent !== undefined && <span className={css.absent}>{lane.absent}</span>}
      </div>
    </div>
  )
}

/**
 * Draw the timeline. Moving the pointer reads every lane at that time, dragging selects a period, and a click clears
 * the selection. From the keyboard the arrow keys move the cursor, Shift with them selects, and Escape clears.
 * @param props - observations and stalls of the span, the selection, and the translator.
 * @returns the lanes and their time axis.
 */
export function Timeline({ points, stalls, shown, selection, onSelect, t }: {
  readonly points: readonly TimelinePoint[]
  readonly stalls: readonly Stall[]
  readonly shown: TimeRange
  readonly selection: TimeRange | undefined
  readonly onSelect: (range: TimeRange | undefined) => void
  readonly t: PerfTranslate
}) {
  const hint = useId()
  const box = useRef<HTMLDivElement>(null)
  /** Cursor position as a share of the width, so it stays under the pointer while the live tail moves. */
  const [cursor, setCursor] = useState<number>()
  const [drag, setDrag] = useState<{ readonly from: number; readonly to: number }>()
  const span = shown.to - shown.from
  const timeAt = (share: number): number => shown.from + share * span
  const shareOf = (event: PointerEvent<HTMLDivElement>): number => {
    const area = event.currentTarget.getBoundingClientRect()
    return area.width === 0 ? 0 : Math.min(1, Math.max(0, (event.clientX - area.left) / area.width))
  }
  const onDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    // The drag is kept in time, because the live tail moves under the pointer.
    const at = timeAt(shareOf(event))
    setDrag({ from: at, to: at })
  }
  const onMove = (event: PointerEvent<HTMLDivElement>): void => {
    const share = shareOf(event)
    setCursor(share)
    if (drag !== undefined) setDrag({ from: drag.from, to: timeAt(share) })
  }
  const onUp = (): void => {
    if (drag === undefined) return
    setDrag(undefined)
    const range = ordered(drag)
    onSelect(range.to - range.from >= span * MIN_DRAG ? range : undefined)
  }
  const onLeave = useCallback((): void => { setCursor(undefined) }, [])
  const onCancel = useCallback((): void => { setDrag(undefined); setCursor(undefined) }, [])
  const onKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      if (selection === undefined && cursor === undefined) return
      event.stopPropagation()
      setCursor(undefined)
      onSelect(undefined)
      return
    }
    const from = cursor ?? 1
    const next = { ArrowLeft: from - KEY_STEP, ArrowRight: from + KEY_STEP, Home: 0, End: 1 }[event.key]
    if (next === undefined) return
    event.preventDefault()
    const share = Math.min(1, Math.max(0, next))
    setCursor(share)
    if (!event.shiftKey) return
    // Shift extends the edge the cursor stands on, or starts a selection there.
    const [here, there] = [timeAt(from), timeAt(share)]
    const near = (edge: number): boolean => Math.abs(edge - here) < span * KEY_STEP / 2
    if (selection !== undefined && near(selection.to)) onSelect(ordered({ from: selection.from, to: there }))
    else if (selection !== undefined && near(selection.from)) onSelect(ordered({ from: there, to: selection.to }))
    else onSelect(ordered({ from: here, to: there }))
  }

  const lanes = useMemo((): readonly Lane[] => [
    {
      id: 'window', title: t('lane.window'), text: percentText, top: 100, stalls: 'window', absent: t('lane.windowAbsent'),
      series: [{ tone: 'primary', read: point => point.windowBusyPercent }],
    },
    { id: 'host', title: t('lane.host'), text: percentText, top: 100, stalls: 'host', series: [{ tone: 'primary', read: point => point.hostBusyPercent }] },
    { id: 'cpu', title: t('lane.cpu'), text: percentText, series: [{ tone: 'primary', read: point => point.cpuPercent }] },
    {
      id: 'memory', title: t('lane.memory'), text: memoryText,
      series: [
        { tone: 'primary', label: t('lane.total'), read: point => point.rssBytes },
        { tone: 'secondary', label: t('lane.heap'), read: point => point.heapBytes },
      ],
    },
  ], [t])

  const at = cursor === undefined ? shown.to : timeAt(cursor)
  const focus = cursor === undefined ? points.at(-1) : nearest(points, at)
  const marked = drag === undefined ? selection : ordered(drag)
  const delay = focus?.inputDelayMs
  return (
    <div className={css.timeline}>
      <div ref={box} className={css.lanes} role="slider" tabIndex={0} aria-label={t('timeline')} aria-describedby={hint}
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((cursor ?? 1) * 100)}
        aria-valuetext={`${timeText(at, t)}${delay === undefined ? '' : ` · ${t('inputDelay', { value: durationText(delay, t) })}`}`}
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onCancel} onPointerLeave={onLeave}
        onKeyDown={onKey} onBlur={onLeave}>
        {lanes.map(lane => <LaneRow key={lane.id} lane={lane} points={points} stalls={stalls} shown={shown} focus={focus} t={t} />)}
        {marked !== undefined && marked.to >= shown.from && marked.from <= shown.to && (
          <span className={css.selection} data-selection="" style={{
            '--from': Math.max(0, (marked.from - shown.from) / span), '--to': Math.min(1, (marked.to - shown.from) / span),
          } as CSSProperties} />
        )}
        {cursor !== undefined && <span className={css.cursor} style={{ '--at': cursor } as CSSProperties} />}
      </div>
      <div className={css.axis} aria-hidden="true">
        {[0, 0.5, 1].map(share => (
          <span key={share} className={clsx(cursor !== undefined && css.dimmed)}>{timeText(timeAt(share), t, span <= 3_600_000)}</span>
        ))}
        {cursor !== undefined && (
          <span className={css.now} style={{ '--at': cursor } as CSSProperties}>{timeText(at, t)}</span>
        )}
      </div>
      <p id={hint} className={css.hint}>{t('timelineHint')}</p>
    </div>
  )
}

function ordered({ from, to }: TimeRange): TimeRange {
  return from <= to ? { from, to } : { from: to, to: from }
}
