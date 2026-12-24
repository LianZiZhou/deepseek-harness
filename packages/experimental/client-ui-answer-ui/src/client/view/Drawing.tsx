/** Diagrams made of SVG shapes. The page reads each attribute itself, sizes text and lines in pixels, and reports drags. */
import { useMemo, useRef, type KeyboardEvent, type PointerEvent, type ReactNode, type SVGProps } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS } from '../locales.ts'
import type { UiElement, UiNode } from '../runtime/protocol.ts'
import type { Fire } from './controls.tsx'
import { placed } from './flow.ts'
import { handlerOf, numberOf, textOf, toneOf, type Attributes, type Tone } from './props.ts'
import { useWidth } from './use-width.ts'
import css from './AnswerUi.module.css'

const MAX_HEIGHT = 360
/** Pixels around a draggable shape that also react, so a small point suits a finger. */
const REACH = 16
const ARROW = 9
/** Arrow keys cross the drawing in this many presses. */
const KEY_STEPS = 40

interface Point { readonly x: number; readonly y: number }
interface Box extends Point { readonly width: number; readonly height: number }

/** Colors that a group gives to the shapes inside it. */
type Paints = Readonly<Partial<Record<'tone' | 'fill' | 'stroke', string>>>

/** What the shapes of one drawing share. */
interface Canvas {
  readonly box: Box
  /** Pixels per drawing unit. */
  readonly scale: number
  readonly group: Paints
  readonly fire: Fire
  readonly t: PropsLocale<typeof NS>['t']
}

const PAINTS: Readonly<Record<Tone, string>> = {
  muted: 'var(--dsw-alias-label-tertiary)', accent: 'var(--dsw-alias-state-business-primary)', success: 'var(--dsw-alias-state-success-primary)',
  warning: 'var(--dsw-alias-state-warn-primary)', danger: 'var(--dsw-alias-state-error-primary)',
}
/** Color names, hex colors, and numeric color functions; nothing that could name a resource or a variable. */
const COLOR = /^(?:#[\da-f]{3,8}|[a-z]{3,20}|(?:rgb|hsl)a?\([\d.,%\s/]+\))$/i
const PATH = /^[-+\d.,\seMmLlHhVvCcSsQqTtAaZz]*$/
const POINTS = /^[-+\d.,\se]*$/
const TRANSFORM = /^(?:(?:translate|rotate|scale)\([-+\d.,\se]*\)\s*)+$/
/** Shapes that are lines unless the program fills them. */
const LINES: ReadonlySet<string> = new Set(['line', 'polyline', 'path'])
const NUMBERS = ['x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'width', 'height', 'opacity'] as const

function paintOf(value: unknown): string | undefined {
  const tone = toneOf(value)
  if (tone !== undefined) return PAINTS[tone]
  return typeof value === 'string' && COLOR.test(value) ? value : undefined
}

const matching = (value: unknown, pattern: RegExp): string | undefined => typeof value === 'string' && pattern.test(value) ? value : undefined

/** Read the drawing's coordinates from `viewBox` or `width` and `height`. */
function boxOf(attributes: Attributes): Box {
  const [x = 0, y = 0, width, height] = textOf(attributes.viewBox).split(/[\s,]+/).filter(Boolean).map(Number)
  const size = { x, y, width: width ?? numberOf(attributes.width) ?? 320, height: height ?? numberOf(attributes.height) ?? 180 }
  return Object.values(size).every(Number.isFinite) && size.width > 0 && size.height > 0 ? size : { x: 0, y: 0, width: 320, height: 180 }
}

/** Read the colors of an element; those it does not set come from its group. */
function paintsOf({ p: attributes }: UiElement, group: Paints): Paints {
  const own = { tone: paintOf(attributes.tone ?? attributes.color), fill: paintOf(attributes.fill), stroke: paintOf(attributes.stroke) }
  return { ...group, ...Object.fromEntries(Object.entries(own).filter(([, paint]) => paint !== undefined)) }
}

/** Read what one shape looks like. */
function looksOf(element: UiElement, { scale, group }: Canvas): SVGProps<never> {
  const { t: type, p: attributes } = element
  const looks: Record<string, string | number | undefined> = {}
  for (const name of NUMBERS) looks[name] = numberOf(attributes[name])
  const isLine = LINES.has(type)
  const { tone, fill, stroke } = paintsOf(element, group)
  const width = Math.min(24, Math.max(0, numberOf(attributes.strokeWidth) ?? (isLine ? 2 : 1.5)))
  const dash = attributes.dashed === true || textOf(attributes.strokeDasharray) !== ''
  return {
    ...looks,
    d: matching(attributes.d, PATH), points: matching(attributes.points, POINTS), transform: matching(attributes.transform, TRANSFORM),
    fill: fill ?? (isLine || stroke !== undefined ? 'none' : tone ?? 'var(--dsw-alias-border-l3)'),
    stroke: stroke ?? (isLine && fill === undefined ? tone ?? 'var(--dsw-alias-label-secondary)' : undefined),
    strokeWidth: width / scale, strokeLinecap: dash ? 'butt' : 'round', strokeLinejoin: 'round',
    strokeDasharray: dash ? `${4 / scale} ${4 / scale}` : undefined,
  }
}

/** A line whose end carries an arrowhead; the line stops inside the head, so its round end does not show. */
function Arrow({ looks, scale }: { readonly looks: SVGProps<never>; readonly scale: number }) {
  const [x1, y1, x2, y2] = [looks.x1, looks.y1, looks.x2, looks.y2].map(value => Number(value ?? 0)) as [number, number, number, number]
  const length = Math.hypot(x2 - x1, y2 - y1)
  if (length === 0) return null
  const size = Math.min(ARROW / scale, length)
  const [dx, dy] = [(x2 - x1) / length * size, (y2 - y1) / length * size]
  const head = [[x2, y2], [x2 - dx - dy / 2, y2 - dy + dx / 2], [x2 - dx + dy / 2, y2 - dy - dx / 2]].map(point => point.join(',')).join(' ')
  return <g opacity={looks.opacity} transform={looks.transform}>
    <line {...looks} opacity={undefined} transform={undefined} x2={x2 - dx * 0.7} y2={y2 - dy * 0.7} />
    <polygon points={head} fill={looks.stroke} /></g>
}

function shapeOf(element: UiElement, canvas: Canvas): ReactNode {
  const { t: type, p: attributes, c: nodes } = element
  const { scale, group } = canvas
  const looks = looksOf(element, canvas)
  switch (type) {
    case 'line': return attributes.arrow === true || textOf(attributes.markerEnd) !== '' ? <Arrow looks={looks} scale={scale} />
      : <line {...looks} />
    case 'polyline': return <polyline {...looks} />
    case 'polygon': return <polygon {...looks} />
    case 'path': return <path {...looks} />
    case 'rect': return <rect {...looks} />
    case 'ellipse': return <ellipse {...looks} />
    case 'circle': return <circle {...looks} />
    case 'text': {
      const anchor = textOf(attributes.textAnchor ?? attributes.anchor)
      const size = Math.min(24, Math.max(10, numberOf(attributes.fontSize ?? attributes.size) ?? 12))
      const { fill, tone = 'var(--dsw-alias-label-secondary)' } = paintsOf(element, group)
      return <text x={looks.x} y={looks.y} opacity={looks.opacity} transform={looks.transform} fontSize={size / scale}
        textAnchor={anchor === 'middle' || anchor === 'end' ? anchor : 'start'}
        fontWeight={['bold', '500', '600', '700'].includes(textOf(attributes.fontWeight)) ? 500 : undefined} fill={fill ?? tone}>
        {placed(nodes).map(({ node }) => typeof node === 'string' ? node : '').join('')}</text>
    }
    case 'g': return <g opacity={looks.opacity} transform={looks.transform}>
      <Shapes nodes={nodes} canvas={{ ...canvas, group: paintsOf(element, group) }} /></g>
    default: return null
  }
}

function Shapes({ nodes, canvas }: { readonly nodes: readonly UiNode[]; readonly canvas: Canvas }) {
  return placed(nodes).map(({ key, node }) => typeof node === 'string' ? null : <Shape key={key} element={node} canvas={canvas} />)
}

/** One shape; with `onDrag` or `onClick` it also reacts to the pointer and the keyboard. */
function Shape({ element, canvas }: { readonly element: UiElement; readonly canvas: Canvas }) {
  const { p: attributes } = element
  const { box, scale, fire, t } = canvas
  const grip = useRef<Point>(undefined)
  const drag = handlerOf(attributes.onDrag)
  const click = handlerOf(attributes.onClick)
  const shape = shapeOf(element, canvas)
  if (drag === undefined && click === undefined) return shape

  const at: Point = { x: numberOf(attributes.cx ?? attributes.x) ?? 0, y: numberOf(attributes.cy ?? attributes.y) ?? 0 }
  const moveTo = ({ x, y }: Point): void => {
    /* v8 ignore next -- only draggable shapes are moved */
    if (drag === undefined) return
    const within = (value: number, start: number, size: number): number => Number(Math.min(start + size, Math.max(start, value)).toFixed(3))
    void fire(drag, { x: within(x, box.x, box.width), y: within(y, box.y, box.height) })
  }
  const pointOf = (event: PointerEvent<SVGGElement>): Point => {
    const { left = 0, top = 0 } = event.currentTarget.ownerSVGElement?.getBoundingClientRect() ?? {}
    return { x: box.x + (event.clientX - left) / scale, y: box.y + (event.clientY - top) / scale }
  }
  const press = (event: PointerEvent<SVGGElement>): void => {
    if (drag === undefined || event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const point = pointOf(event)
    // The shape keeps its place under the pointer instead of jumping to it.
    grip.current = { x: at.x - point.x, y: at.y - point.y }
  }
  const move = (event: PointerEvent<SVGGElement>): void => {
    if (grip.current === undefined) return
    const point = pointOf(event)
    moveTo({ x: point.x + grip.current.x, y: point.y + grip.current.y })
  }
  const release = (): void => { grip.current = undefined }
  const activate = (): void => { if (click !== undefined) void fire(click) }
  const step = (event: KeyboardEvent<SVGGElement>): void => {
    if (click !== undefined && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault()
      activate()
    }
    const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key]
    if (drag === undefined || direction === undefined) return
    event.preventDefault()
    const [dx = 0, dy = 0] = direction
    moveTo({ x: at.x + dx * box.width / KEY_STEPS, y: at.y + dy * box.height / KEY_STEPS })
  }
  const isRound = element.t === 'circle' || element.t === 'ellipse'
  const label = textOf(attributes.label ?? attributes.title) || (drag === undefined ? '' : t('drag'))
  return <g className={css.handle} data-drag={drag !== undefined || undefined} role="button" tabIndex={0} aria-label={label || undefined}
    onPointerDown={press} onPointerMove={move} onPointerUp={release} onPointerCancel={release} onClick={activate} onKeyDown={step}>
    {drag !== undefined && isRound && <circle cx={at.x} cy={at.y} r={Math.max(numberOf(attributes.r) ?? 0, REACH / scale)} fill="transparent" />}
    {shape}
  </g>
}

/**
 * Draw a diagram at the measured width.
 * @param props.attributes - `width` and `height`, or `viewBox`, in drawing units, and an optional `title`.
 * @param props.nodes - SVG shapes; other elements are left out.
 * @param props.fire - delivers drags and clicks to the program.
 * @param props.t - translator of this plugin's copy.
 * @returns the figure.
 */
export function Drawing({ attributes, nodes, fire, t }: {
  readonly attributes: Attributes
  readonly nodes: readonly UiNode[]
  readonly fire: Fire
  readonly t: PropsLocale<typeof NS>['t']
}) {
  const [figure, available] = useWidth()
  const box = boxOf(attributes)
  const scale = Math.min(available / box.width, MAX_HEIGHT / box.height)
  const { x, y, width, height } = box
  const canvas = useMemo<Canvas>(() => ({ box: { x, y, width, height }, scale, group: {}, fire, t }), [x, y, width, height, scale, fire, t])
  const title = textOf(attributes.title ?? attributes.label)
  return <figure className={css.figure} ref={figure}>
    {title !== '' && <figcaption className={css.figureHead}><span>{title}</span></figcaption>}
    {scale > 0 && <div className={css.drawing}>
      <svg width={width * scale} height={height * scale} viewBox={`${x} ${y} ${width} ${height}`} role="group" aria-label={title || undefined}>
        <Shapes nodes={nodes} canvas={canvas} />
      </svg>
    </div>}
  </figure>
}
