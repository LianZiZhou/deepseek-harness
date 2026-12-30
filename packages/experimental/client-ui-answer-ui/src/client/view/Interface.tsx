/** Draws an interface tree with DSH components. Unknown elements show their content. */
import { useCallback, useId, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import {
  IconCheckCircleOutlineRegular, IconChevronRightOutlineRegular, IconInfoOutlineRegular, IconWarningOutlineRegular, SegmentedControl, Tag,
  type TagTone,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { HarnessFace } from '../harness.ts'
import type { NS } from '../locales.ts'
import type { UiElement, UiNode } from '../runtime/protocol.ts'
import { Chart } from './Chart.tsx'
import {
  ButtonControl, NumberControl, SegmentedChoice, SelectControl, SliderControl, TextControl, ToggleControl, type Fire,
} from './controls.tsx'
import { Drawing } from './Drawing.tsx'
import { grouped, isDivided, isElement, placed, roleOf, type Placed } from './flow.ts'
import { PluginCard } from './PluginCard.tsx'
import { columnsOf, fieldOf, handlerOf, listOf, numberOf, textOf, toneOf, type Attributes, type Tone } from './props.ts'
import css from './AnswerUi.module.css'

const TAGS: Readonly<Record<Tone, TagTone>> = { muted: 'neutral', accent: 'info', success: 'success', warning: 'warning', danger: 'danger' }

/** Inherited settings of the drawing functions. */
interface Surroundings {
  readonly fire: Fire
  readonly harness: HarnessFace
  readonly t: PropsLocale<typeof NS>['t']
}

/** Draw elements one after another, without a layout. */
function drawEach(members: readonly Placed[], drawing: Surroundings): ReactNode[] {
  return members.map(({ key, node }) => typeof node === 'string' ? node : <Element key={key} element={node} drawing={drawing} />)
}

/** Read the text of a subtree, for components that take text only. */
function plainText(nodes: readonly UiNode[]): string {
  return nodes.map(node => node === null ? '' : typeof node === 'string' ? node : plainText(isElement(node) ? node.c : node)).join('')
}

/** Lay out nodes from top to bottom. `zones` draws the line between inputs and results. */
function Flow({ nodes, drawing, zones = false }: {
  readonly nodes: readonly UiNode[]
  readonly drawing: Surroundings
  readonly zones?: boolean
}) {
  const groups = grouped(placed(nodes))
  return groups.map(({ key, role, members }, index) => {
    const only = members[0]?.node
    const lone = zones && groups.length === 1 && typeof only === 'object'
    return <Region key={key} divided={zones && isDivided(groups, index)}>
      {role === 'control' ? <div className={css.controls}>{drawEach(members, drawing)}</div>
        : role === 'stat' ? <div className={css.stats}>{drawEach(members, drawing)}</div>
          : role === 'item' || role === 'plugin' ? <div className={css.items} data-kind={role}>{drawEach(members, drawing)}</div>
            : role === 'action' ? <div className={css.actions}>{drawEach(members, drawing)}</div>
              : role === 'inline' ? <p className={css.text}>{drawEach(members, drawing)}</p>
                : lone ? <Element element={only} drawing={drawing} lone /> : drawEach(members, drawing)}
    </Region>
  })
}

function Region({ divided, children }: { readonly divided: boolean; readonly children: ReactNode }) {
  return <>{divided && <hr className={css.divider} />}{children}</>
}

function Element({ element, drawing, lone = false }: {
  readonly element: UiElement
  readonly drawing: Surroundings
  readonly lone?: boolean
}) {
  const { t: type, p: attributes, c: nodes } = element
  const { fire } = drawing
  const members = placed(nodes)
  const inline = members.length === 0 ? undefined : drawEach(members, drawing)
  const tone = toneOf(attributes.tone ?? attributes.color ?? attributes.variant)
  switch (type) {
    // A lone card would draw a second frame inside the first.
    case 'Card': return <section className={css.card} data-lone={lone || undefined}>
      <Title text={attributes.title} /><Flow nodes={nodes} drawing={drawing} zones={lone} /></section>
    case 'Row': return <RowLayout members={members} drawing={drawing} />
    case 'Column': case 'div': case 'section': return <div className={css.column}><Flow nodes={nodes} drawing={drawing} /></div>
    case 'Grid': return <GridLayout columns={attributes.columns} members={members} drawing={drawing} />
    case 'Tabs': return listOf(attributes.options).length > 0
      ? <><SegmentedChoice attributes={attributes} fire={fire} /><Flow nodes={nodes} drawing={drawing} /></>
      : <TabPanels nodes={nodes} drawing={drawing} />
    case 'Divider': case 'hr': return <hr className={css.divider} />
    case 'Heading': case 'h1': case 'h2': case 'h3': case 'h4': return <h4 className={css.heading}>{inline ?? textOf(attributes.text)}</h4>
    case 'Text': case 'p': return <p className={css.text} data-tone={tone}>{inline ?? textOf(attributes.text)}</p>
    case 'Badge': return <Tag tone={TAGS[tone ?? 'muted']}>{inline ?? textOf(attributes.label)}</Tag>
    case 'Callout': return <aside className={css.callout} data-tone={tone}><CalloutIcon tone={tone} />
      <div className={css.calloutBody}><Title text={attributes.title} /><Flow nodes={nodes} drawing={drawing} /></div></aside>
    case 'Code': case 'pre': return <pre className={css.code}>{plainText(nodes)}</pre>
    case 'Button': case 'button': return <ButtonControl attributes={attributes} fire={fire}>{inline}</ButtonControl>
    case 'Slider': return <SliderControl attributes={attributes} fire={fire} t={drawing.t} />
    case 'NumberInput': return <NumberControl attributes={attributes} fire={fire} />
    case 'TextInput': return <TextControl attributes={attributes} fire={fire} />
    case 'Select': return <SelectControl attributes={attributes} fire={fire} />
    case 'Segmented': return <SegmentedChoice attributes={attributes} fire={fire} />
    case 'Switch': return <ToggleControl attributes={attributes} fire={fire} box={false} />
    case 'Checkbox': return <ToggleControl attributes={attributes} fire={fire} box />
    case 'Stat': return <Stat attributes={attributes} tone={tone} />
    case 'Progress': return <Progress attributes={attributes} />
    case 'Item': return <Item attributes={attributes} fire={fire}>{inline}</Item>
    case 'Table': return <DataTable attributes={attributes} emptyLabel={drawing.t('noData')} />
    case 'LineChart': return <Chart attributes={attributes} fire={fire} kind="line" emptyLabel={drawing.t('noData')} />
    case 'Drawing': case 'svg': return <Drawing attributes={attributes} nodes={nodes} fire={fire} t={drawing.t} />
    case 'BarChart': return <Chart attributes={attributes} fire={fire} kind="bar" emptyLabel={drawing.t('noData')} />
    case 'PluginCard': return <PluginCard attributes={attributes} harness={drawing.harness} t={drawing.t} />
    case 'strong': case 'b': return <strong>{inline}</strong>
    case 'em': case 'i': return <em>{inline}</em>
    case 'code': return <code>{inline}</code>
    case 'br': return <br />
    case 'span': case 'a': case 'small': return inline
    case 'ul': return <ul className={css.list}>{inline}</ul>
    case 'ol': return <ol className={css.list}>{inline}</ol>
    case 'li': return <li>{inline}</li>
    default: return <Flow nodes={nodes} drawing={drawing} />
  }
}

function Title({ text }: { readonly text: unknown }) {
  const title = textOf(text)
  return title === '' ? null : <h4 className={css.heading}>{title}</h4>
}

function CalloutIcon({ tone }: { readonly tone: Tone | undefined }) {
  if (tone === 'success') return <IconCheckCircleOutlineRegular size={16} />
  return tone === 'warning' || tone === 'danger' ? <IconWarningOutlineRegular size={16} /> : <IconInfoOutlineRegular size={16} />
}

const isRole = (role: ReturnType<typeof roleOf>) => ({ node }: Placed): boolean => roleOf(node) === role
const isPrimaryButton = ({ node }: Placed): boolean => typeof node === 'object' && roleOf(node) === 'action' && node.p.variant === 'primary'

/** Elements side by side. Figures share columns, and a primary button with a note becomes the closing line of the interface. */
function RowLayout({ members, drawing }: { readonly members: readonly Placed[]; readonly drawing: Surroundings }) {
  if (members.length > 0 && members.every(isRole('stat'))) return <div className={css.stats}>{drawEach(members, drawing)}</div>
  const buttons = members.filter(isRole('action'))
  const notes = members.filter(member => !buttons.includes(member))
  if (buttons.some(isPrimaryButton) && notes.every(({ node }) => ['text', 'inline'].includes(roleOf(node)))) {
    return <div className={css.actions}>
      {notes.length > 0 && <div className={css.actionNote}>{drawEach(notes, drawing)}</div>}{drawEach(buttons, drawing)}</div>
  }
  return <div className={css.row}>{drawEach(members, drawing)}</div>
}

function GridLayout({ columns, members, drawing }: {
  readonly columns: unknown
  readonly members: readonly Placed[]
  readonly drawing: Surroundings
}) {
  const count = Math.min(6, Math.max(1, Math.round(numberOf(columns) ?? 2)))
  const style = useMemo(() => ({ '--answer-ui-columns': count }) as CSSProperties, [count])
  return <div className={css.grid} style={style}>{drawEach(members, drawing)}</div>
}

/** Panels written as `<Tab label>` children; the page keeps the selected one. */
function TabPanels({ nodes, drawing }: { readonly nodes: readonly UiNode[]; readonly drawing: Surroundings }) {
  const id = useId()
  const [selected, setSelected] = useState('0')
  const panels = placed(nodes).map(({ node }) => node).filter(node => typeof node === 'object').filter(node => node.t === 'Tab')
  const labels = panels.map((panel, index) => textOf(panel.p.label ?? panel.p.title) || String(index + 1)).join('\n')
  const options = useMemo(() => labels.split('\n').map((label, index) => ({ value: String(index), label })), [labels])
  const panel = panels[Number(selected)] ?? panels[0]
  if (panel === undefined) return <Flow nodes={nodes} drawing={drawing} />
  return <div className={css.column}>
    {options.length > 1 && <SegmentedControl id={id} className={css.segments} label={labels.replaceAll('\n', ', ')}
      value={selected} options={options} onChange={setSelected} />}
    <Flow nodes={panel.c} drawing={drawing} />
  </div>
}

/** A labeled figure. The number keeps the text color, and the tone colors its change. */
function Stat({ attributes, tone }: { readonly attributes: Attributes; readonly tone: Tone | undefined }) {
  const delta = textOf(attributes.delta)
  const value = attributes.value
  return <dl className={css.stat}>
    <dt>{textOf(attributes.label ?? attributes.title)}</dt>
    <dd><span>{typeof value === 'number' ? value.toLocaleString(undefined, { maximumFractionDigits: 2 }) : textOf(value)}</span>
      {delta !== '' && <Tag tone={TAGS[tone ?? 'muted']}>{delta}</Tag>}</dd>
  </dl>
}

function Progress({ attributes }: { readonly attributes: Attributes }) {
  const max = numberOf(attributes.max) ?? 100
  const value = Math.min(max, Math.max(0, numberOf(attributes.value) ?? 0))
  const label = textOf(attributes.label)
  const share = max === 0 ? 0 : value / max
  const text = share.toLocaleString(undefined, { style: 'percent', maximumFractionDigits: 0 })
  const style = useMemo(() => ({ '--answer-ui-fill': `${share * 100}%` }) as CSSProperties, [share])
  return <div className={css.field}>
    <span className={css.fieldLabel}>{label}</span><span className={css.fieldValue}>{text}</span>
    <div className={css.progress} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} style={style} />
  </div>
}

/** One row of a list: a title, an optional second line, and a fact at the end. A row with `onClick` is a button. */
function Item({ attributes, fire, children }: { readonly attributes: Attributes; readonly fire: Fire; readonly children: ReactNode }) {
  const handler = handlerOf(attributes.onClick)
  /* v8 ignore next -- a row without a handler is not a button */
  const onClick = useCallback((): void => { if (handler !== undefined) void fire(handler) }, [fire, handler])
  const meta = textOf(attributes.meta)
  const detail = children ?? textOf(attributes.description)
  const content = <>
    <span className={css.itemMain}><span className={css.itemTitle}>{textOf(attributes.title ?? attributes.label)}</span>
      {detail !== '' && <span className={css.itemDetail}>{detail}</span>}</span>
    {meta !== '' && <span className={css.itemMeta}>{meta}</span>}
  </>
  return handler === undefined ? <div className={css.item}>{content}</div>
    : <button type="button" className={css.item} onClick={onClick}>{content}<IconChevronRightOutlineRegular size={14} /></button>
}

/** A figure with an optional sign, currency, and short unit. */
const NUMERIC = /^[-+]?\p{Sc}?[-+]?[\d.,]*\d\s?\S{0,3}$/u

function DataTable({ attributes, emptyLabel }: { readonly attributes: Attributes; readonly emptyLabel: string }) {
  const rows = listOf(attributes.rows ?? attributes.data)
  const columns = columnsOf(attributes.columns, rows)
  if (rows.length === 0 || columns.length === 0) return <p className={css.text} data-tone="muted">{emptyLabel}</p>
  // The first column names the row. In the others, a dash or a word among figures does not change the alignment.
  const numeric = columns.map((column, index) => {
    const filled = rows.map(row => cellText(fieldOf(row, column.key, index)).trim()).filter(text => /[\p{L}\p{N}]/u.test(text))
    return index > 0 && filled.filter(text => NUMERIC.test(text)).length * 2 > filled.length
  })
  return <div className={css.tableScroll}>
    <table className={css.table}>
      <thead><tr>{columns.map((column, index) => <th key={column.key} scope="col" data-numeric={numeric[index] || undefined}>{column.label}</th>)}</tr></thead>
      <tbody>{rows.map((row, position) => <tr key={position}>
        {columns.map((column, index) => <td key={column.key} data-numeric={numeric[index] || undefined}>
          {cellText(fieldOf(row, column.key, index))}</td>)}
      </tr>)}</tbody>
    </table>
  </div>
}

const cellText = (value: unknown): string => typeof value === 'number'
  ? value.toLocaleString(undefined, { maximumFractionDigits: 2, useGrouping: Math.abs(value) >= 10_000 })
  : Array.isArray(value) ? value.map(textOf).join(', ') : textOf(value)

/**
 * Draw one program's interface.
 * @param props.roots - top-level nodes in source order.
 * @param props.fire - delivers a control event to the program.
 * @param props.harness - plugin facts and actions for `PluginCard`.
 * @param props.t - translator of this plugin's copy.
 * @returns the interface.
 */
export function Interface({ roots, fire, harness, t }: { readonly roots: readonly UiNode[] } & Surroundings) {
  const drawing = useMemo<Surroundings>(() => ({ fire, harness, t }), [fire, harness, t])
  return <Flow nodes={roots} drawing={drawing} zones />
}
