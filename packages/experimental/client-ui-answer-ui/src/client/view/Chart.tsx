/** Line and bar charts drawn as SVG at the measured width. */
import { useCallback, useMemo, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { useEdit, type Fire } from './controls.tsx'
import { fieldOf, handlerOf, listOf, numberOf, textOf, type Attributes } from './props.ts'
import { axisTicks, labelInterval, textWidth } from './scale.ts'
import { useWidth } from './use-width.ts'
import css from './AnswerUi.module.css'

const HEIGHT = 184
const TOP = 12
const BOTTOM = 24
const MAX_BAR = 24
/** Hues that stay distinguishable from their neighbors in both themes; further series are not drawn. */
const MAX_SERIES = 4

interface Series {
  readonly name: string
  readonly values: readonly (number | undefined)[]
}

interface ChartData {
  /** Values of the `x` field, which a selection sends to the program. */
  readonly categories: readonly unknown[]
  readonly labels: readonly string[]
  readonly series: readonly Series[]
}

/** Read `data`, `x`, and `y`; `y` may be one key, several keys, or `{ key, label }` objects. */
function chartData(attributes: Attributes): ChartData {
  const rows = listOf(attributes.data)
  const x = textOf(attributes.x)
  const keys = (Array.isArray(attributes.y) ? listOf(attributes.y) : [attributes.y]).slice(0, MAX_SERIES)
  const categories = rows.map(row => fieldOf(row, x, 0))
  return {
    categories,
    labels: categories.map(textOf),
    series: keys.map((entry, index) => {
      const isNamed = typeof entry === 'object' && entry !== null && 'key' in entry
      const key = textOf(isNamed ? entry.key : entry)
      const name = isNamed && 'label' in entry ? textOf(entry.label) : key
      return { name, values: rows.map(row => numberOf(fieldOf(row, key, index + 1))) }
    }),
  }
}

/** Position of the selected category: the same value, or the nearest one on a numeric axis that skips values. */
function positionOf(categories: readonly unknown[], value: unknown): number | undefined {
  const text = textOf(value)
  const same = categories.findIndex(category => textOf(category) === text)
  if (text === '' || same >= 0) return same < 0 ? undefined : same
  const target = numberOf(value)
  if (target === undefined) return undefined
  const distances = categories.map(category => Math.abs((numberOf(category) ?? Number.POSITIVE_INFINITY) - target))
  const nearest = Math.min(...distances)
  return Number.isFinite(nearest) ? distances.indexOf(nearest) : undefined
}

/**
 * Draw a chart with a legend for several series, a readout for the pointed category, and a table for assistive technology.
 * With `onSelect`, the reader picks a category by click, drag, or arrow keys.
 * @param props.attributes - `title`, `data`, `x`, `y`, an optional `unit`, and `value` with `onSelect` for a selection.
 * @param props.fire - delivers a selection to the program.
 * @param props.kind - lines or grouped bars.
 * @param props.emptyLabel - text shown when nothing can be plotted.
 * @returns the figure.
 */
export function Chart({ attributes, fire, kind, emptyLabel }: {
  readonly attributes: Attributes
  readonly fire: Fire
  readonly kind: 'line' | 'bar'
  readonly emptyLabel: string
}) {
  const { categories, labels, series } = useMemo(() => chartData(attributes), [attributes])
  const { edit, change } = useEdit<number>(attributes, fire, 'onSelect')
  const selectable = handlerOf(attributes.onSelect) !== undefined
  const selected = edit ?? positionOf(categories, attributes.value)
  const [figure, width] = useWidth()
  const [active, setActive] = useState<number>()
  const title = textOf(attributes.title ?? attributes.label)
  const unit = textOf(attributes.unit)
  const numbers = series.flatMap(({ values }) => values.filter(value => value !== undefined))
  const format = useMemo(() => {
    const full = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })
    const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 })
    return { full: (value: number) => full.format(value) + unit, compact: (value: number) => compact.format(value) }
  }, [unit])

  const ticks = numbers.length === 0 ? [0, 1] : axisTicks(numbers, kind === 'bar')
  const low = Math.min(...ticks)
  const high = Math.max(...ticks)
  const tickText = (value: number): string => high >= 10_000 || low <= -10_000 ? format.compact(value) : format.full(value)
  const left = Math.ceil(Math.max(...ticks.map(tick => textWidth(tickText(tick))))) + 10
  const plot = Math.max(1, width - left - 8)
  const band = plot / Math.max(1, labels.length)
  const xOf = (index: number): number => left + band * (index + 0.5)
  const yOf = (value: number): number => TOP + (HEIGHT - TOP - BOTTOM) * (1 - (value - low) / (high - low))
  const interval = labelInterval(labels.length, plot, Math.max(0, ...labels.map(textWidth)))

  const select = useCallback((index: number): void => {
    if (index !== selected) change(index, categories[index])
  }, [selected, change, categories])
  const indexAt = useCallback((event: PointerEvent<SVGSVGElement>): number =>
    Math.floor((event.clientX - event.currentTarget.getBoundingClientRect().left - left) / band), [left, band])
  const clamp = useCallback((index: number): number => Math.min(labels.length - 1, Math.max(0, index)), [labels.length])
  const point = useCallback((event: PointerEvent<SVGSVGElement>): void => {
    const index = indexAt(event)
    const dragged = selectable && event.currentTarget.hasPointerCapture(event.pointerId)
    if (dragged) select(clamp(index))
    const inside = index >= 0 && index < labels.length ? index : undefined
    setActive(dragged ? clamp(index) : inside)
  }, [indexAt, selectable, select, clamp, labels.length])
  const press = useCallback((event: PointerEvent<SVGSVGElement>): void => {
    if (!selectable || event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    select(clamp(indexAt(event)))
  }, [selectable, select, clamp, indexAt])
  const leave = useCallback((): void => { setActive(undefined) }, [])
  const step = useCallback((event: KeyboardEvent<SVGSVGElement>): void => {
    const move = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    if (move === 0) return
    event.preventDefault()
    const start = move > 0 ? -1 : labels.length
    if (selectable) select(clamp((selected ?? start) + move))
    else setActive(current => clamp((current ?? start) + move))
  }, [labels.length, selectable, select, selected, clamp])

  if (numbers.length === 0) return <p className={css.text} data-tone="muted">{emptyLabel}</p>
  const thickness = Math.min(MAX_BAR, Math.max(2, band * 0.7 / series.length - 2))
  const offsetOf = (index: number): number => (index - (series.length - 1) / 2) * (thickness + 2)
  // Values above every bar stay readable only for a few categories of one series.
  const valueLabels = kind === 'bar' && series.length === 1
    && numbers.every(value => textWidth(tickText(value)) + 6 < band)
  const shown = active === undefined || active >= labels.length ? undefined : active
  const marked = shown ?? selected
  const selection = selected === undefined ? undefined : series[0]?.values[selected]
  return (
    <figure className={css.figure} ref={figure}>
      {(title !== '' || series.length > 1 || selection !== undefined) && <figcaption className={css.figureHead}>
        <span>{title}</span>
        {series.length > 1 && <span className={css.legend}>
          {series.map(({ name }, index) => <span key={name} data-series={index}><i data-kind={kind} />{name}</span>)}
        </span>}
        {selected !== undefined && selection !== undefined && series.length === 1
          && <output className={css.selection}>{labels[selected]}<strong>{format.full(selection)}</strong></output>}
      </figcaption>}
      {width > 0 && <svg width={width} height={HEIGHT} aria-label={title} tabIndex={0} className={css.chart}
        {...selectable ? {
          'role': 'slider', 'data-selectable': true, 'aria-valuemin': 0, 'aria-valuemax': labels.length - 1, 'aria-valuenow': selected ?? 0,
          'aria-valuetext': labels[selected ?? -1] ?? '',
        } : { role: 'img' }}
        onPointerDown={press} onPointerMove={point} onPointerLeave={leave} onKeyDown={step} onBlur={leave}>
        {ticks.map(tick => <g key={tick}>
          <line className={css.gridLine} data-zero={tick === 0 || undefined} x1={left} x2={left + plot} y1={yOf(tick)} y2={yOf(tick)} />
          <text x={left - 8} y={yOf(tick)} dy="0.35em" textAnchor="end">{tickText(tick)}</text>
        </g>)}
        {labels.map((label, index) => index % interval === 0
          && <text key={index} x={xOf(index)} y={HEIGHT - 6} textAnchor="middle" data-selected={index === selected || undefined}>{label}</text>)}
        {kind === 'line' && selected !== undefined
          && <line className={css.crosshair} data-selected x1={xOf(selected)} x2={xOf(selected)} y1={TOP} y2={HEIGHT - BOTTOM} />}
        {kind === 'line' && shown !== undefined
          && <line className={css.crosshair} x1={xOf(shown)} x2={xOf(shown)} y1={TOP} y2={HEIGHT - BOTTOM} />}
        {series.map(({ name, values }, index) => <g key={name} data-series={index}>
          {kind === 'line'
            ? lineMarks({ values, xOf, yOf, active: marked, base: series.length === 1 ? yOf(low) : undefined })
            : values.map((value, position) => value !== undefined && <path key={position} className={css.bar}
              data-dimmed={marked !== undefined && marked !== position && selected !== position || undefined}
              d={barPath(xOf(position) + offsetOf(index), thickness, yOf(Math.max(low, 0)), yOf(value))} />)}
        </g>)}
        {valueLabels && series[0]?.values.map((value, index) => value !== undefined
          && <text key={index} className={css.barValue} x={xOf(index)} y={yOf(Math.max(value, 0)) - 5} textAnchor="middle">{tickText(value)}</text>)}
      </svg>}
      {shown !== undefined && <div className={css.readout} data-side={xOf(shown) > width / 2 ? 'left' : 'right'}
        style={{ '--answer-ui-x': `${xOf(shown)}px` } as CSSProperties}>
        <span className={css.readoutLabel}>{labels[shown]}</span>
        {series.map(({ name, values }, index) => {
          const value = values[shown]
          return <span key={name} data-series={index}>{series.length > 1 && <><i data-kind={kind} />{name}</>}
            <strong>{value === undefined ? '–' : format.full(value)}</strong></span>
        })}
      </div>}
      <table className={css.hiddenTable}>
        <thead><tr><th>{textOf(attributes.x)}</th>{series.map(({ name }) => <th key={name}>{name}</th>)}</tr></thead>
        <tbody>{labels.map((label, index) => <tr key={index}><th>{label}</th>
          {series.map(({ name, values }) => <td key={name}>{values[index]}</td>)}</tr>)}</tbody>
      </table>
    </figure>
  )
}

/** Round only the end away from the baseline. */
function barPath(center: number, thickness: number, base: number, end: number): string {
  const x = center - thickness / 2
  const radius = Math.min(4, thickness / 2, Math.abs(base - end))
  const inward = end <= base ? radius : -radius
  const right = x + thickness
  const steps: readonly (readonly [command: string, ...points: number[]])[] = [
    ['M', x, base], ['V', end + inward], ['Q', x, end, x + radius, end],
    ['H', right - radius], ['Q', right, end, right, end + inward], ['V', base], ['Z'],
  ]
  return steps.map(([command, ...points]) => command + points.join(' ')).join('')
}

/** Draw a line with a dot at the pointed or last value; `base` fills the area down to that height. */
function lineMarks({ values, xOf, yOf, active, base }: {
  readonly values: readonly (number | undefined)[]
  readonly xOf: (index: number) => number
  readonly yOf: (value: number) => number
  readonly active: number | undefined
  readonly base: number | undefined
}): ReactNode {
  let path = ''
  let drawing = false
  let last: number | undefined
  values.forEach((value, index) => {
    if (value !== undefined) {
      path += `${drawing ? 'L' : 'M'}${xOf(index)} ${yOf(value)}`
      last = index
    }
    drawing = value !== undefined
  })
  const marked = active ?? last
  const value = marked === undefined ? undefined : values[marked]
  const isComplete = values.length > 1 && values.every(item => item !== undefined)
  return <>
    {base !== undefined && isComplete && <path className={css.area} d={`${path}L${xOf(values.length - 1)} ${base}L${xOf(0)} ${base}Z`} />}
    <path className={css.line} d={path} />
    {marked !== undefined && value !== undefined && <circle className={css.dot} cx={xOf(marked)} cy={yOf(value)} r={4} />}
  </>
}
