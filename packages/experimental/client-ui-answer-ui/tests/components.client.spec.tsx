// @vitest-environment jsdom
/** Every component as drawn from a tree: what it shows, which value it sends, and how it reads attributes a model got wrong. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HarnessFace } from '../src/client/harness.ts'
import { en } from '../src/client/locales.ts'
import type { UiElement, UiNode } from '../src/client/runtime/protocol.ts'
import css from '../src/client/view/AnswerUi.module.css'
import { Interface } from '../src/client/view/Interface.tsx'
import { choicesOf, columnsOf, fieldOf, numberOf, textOf } from '../src/client/view/props.ts'
import { axisTicks, labelInterval, textWidth } from '../src/client/view/scale.ts'

const t = makeTranslate(en)
const harness: HarnessFace = {
  lists: createSnapshotStore(undefined), openSession: vi.fn(), openPlugin: vi.fn(), reviewInstall: vi.fn(), openSettings: vi.fn(),
}
const on = (id: string) => ({ $f: id })
const ui = (type: string, attributes: Record<string, unknown> = {}, ...children: UiNode[]): UiElement =>
  ({ t: type, p: attributes, c: children })

function show(...roots: UiNode[]) {
  const fire = vi.fn(async () => {})
  const { container } = render(<Interface roots={roots} fire={fire} harness={harness} t={t} />)
  return { fire, container }
}

let observed: (() => void) | undefined
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { observed = callback }
    observe() {}
    unobserve() {}
    disconnect() { observed = undefined }
  })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('inputs', () => {
  it('writes units where readers expect them and keeps a slider within its range', () => {
    show(ui('Slider', { label: 'Budget', min: 0, max: 10, unit: '$', value: 40, onChange: on('a') }),
      ui('Slider', { label: 'Rate', unit: '%', value: '3.5' }), ui('Slider', { label: 'Time', min: 5, max: 1, unit: 'min' }))
    expect(screen.getAllByRole('status').map(value => value.textContent)).toEqual(['$10', '3.5%', '5 min'])
  })

  it('moves a slider by one step from its buttons and stops at the ends', () => {
    const { fire } = show(ui('Slider', { label: 'Rate', min: 0.1, max: 0.4, step: 0.1, value: 0.3, onChange: on('r') }),
      ui('Slider', { label: 'Full', min: 0, max: 10, step: 3, value: 10, onChange: on('f') }))
    fireEvent.click(screen.getByRole('button', { name: 'Decrease Rate' }))
    fireEvent.click(screen.getByRole('button', { name: 'Decrease Full' }))
    expect(fire.mock.calls).toEqual([['r', 0.2], ['f', 9]])
    show(ui('Slider', { label: 'End', min: 0, max: 5, value: 5, onChange: on('e') }))
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Increase End' }).disabled).toBe(true)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Decrease End' }).disabled).toBe(false)
  })

  it('sends numbers from a number box, keeps unfinished text, and restores the value on blur', () => {
    const { fire } = show(ui('NumberInput', { label: 'Price', unit: '€', value: 5, onChange: on('n') }), ui('NumberInput', { label: 'Count', value: 1 }))
    const box = screen.getByRole<HTMLInputElement>('textbox', { name: 'Price' })
    fireEvent.change(box, { target: { value: '1.' } })
    fireEvent.change(box, { target: { value: 'x' } })
    expect(box.value).toBe('x')
    expect(fire.mock.calls).toEqual([['n', 1]])
    fireEvent.blur(box)
    expect(box.value).toBe('5')
    fireEvent.change(screen.getByRole('textbox', { name: 'Count' }), { target: { value: '7' } })
    expect(fire).toHaveBeenCalledOnce()
  })

  it('shows an edit at once and returns to the published value when the program has answered', async () => {
    let answer = (): void => {}
    const fire = vi.fn(() => new Promise<void>((resolve) => { answer = resolve }))
    render(<Interface roots={[ui('TextInput', { label: 'Name', placeholder: 'Any', value: 'a', onChange: on('x') })]} fire={fire} harness={harness} t={t} />)
    const box = screen.getByRole<HTMLInputElement>('textbox', { name: 'Name' })
    fireEvent.change(box, { target: { value: 'ab' } })
    const first = answer
    fireEvent.change(box, { target: { value: 'abc' } })
    await act(async () => { first() })
    expect(box.value).toBe('abc')
    await act(async () => { answer() })
    expect(box.value).toBe('a')
  })

  it('ignores an input without a handler', () => {
    const { fire } = show(ui('TextInput', { value: 'a' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'b' } })
    expect(fire).not.toHaveBeenCalled()
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('a')
  })

  it('switches, checks, and chooses with the option\'s own value', () => {
    const { fire } = show(ui('Switch', { label: 'Live', checked: false, onChange: on('s') }), ui('Checkbox', { label: 'Agree', value: true, onChange: on('c') }),
      ui('Segmented', { label: 'Size', options: [1, 2], value: '2', onChange: on('g') }), ui('Segmented', { label: 'One', options: ['only'] }))
    fireEvent.click(screen.getByRole('switch', { name: 'Live' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Agree' }))
    fireEvent.click(screen.getByText('1'))
    expect(fire.mock.calls).toEqual([['s', true], ['c', false], ['g', 1]])
    expect(screen.queryByText('One')).toBeNull()
  })

  it('closes a menu without a choice', () => {
    const { fire } = show(ui('Select', { label: 'Region', options: ['East', 'West'], value: 'East', onChange: on('r') }))
    const button = screen.getByRole('button', { name: /Region/ })
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    fireEvent.keyDown(document.activeElement ?? button, { key: 'Escape' })
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(fire).not.toHaveBeenCalled()
  })

  it('disables a button that has no handler', () => {
    const { fire } = show(ui('Button', { label: 'Idle' }), ui('Button', { onClick: on('b'), disabled: true }, 'Off'), ui('Button', { onClick: on('go') }, 'Go'))
    expect(screen.getAllByRole<HTMLButtonElement>('button').map(button => button.disabled)).toEqual([true, true, false])
    fireEvent.click(screen.getByRole('button', { name: 'Go' }))
    expect(fire.mock.calls).toEqual([['go']])
  })
})

describe('layout', () => {
  it('puts a primary button and its note on the closing line', () => {
    const { container } = show(ui('Row', {}, ui('Text', {}, 'You can edit it first.'), ui('Button', { variant: 'primary', onClick: on('x') }, 'Continue')),
      ui('Row', {}, ui('Button', { variant: 'primary', onClick: on('y') }, 'Alone')), ui('Row', {}, ui('Badge', {}, 'new'), ui('Text', {}, 'plain')))
    expect(container.querySelectorAll(`.${css.actions}`)).toHaveLength(2)
    expect(container.querySelector(`.${css.actionNote}`)?.textContent).toBe('You can edit it first.')
    expect(container.querySelector(`.${css.row}`)?.textContent).toBe('newplain')
  })

  it('draws a single card without a second frame and separates its inputs from its results', () => {
    const { container } = show(ui('Card', { title: 'Plan' }, ui('Slider', { label: 'A' }), ui('Stat', { title: 'B', value: 1234.567 })))
    expect(container.querySelector(`.${css.card}`)?.getAttribute('data-lone')).toBe('true')
    expect(screen.getAllByRole('separator')).toHaveLength(1)
    expect(screen.getByText('1,234.57')).toBeTruthy()
  })

  it('draws the line again when inputs follow results, but not below an introduction or above a button', () => {
    show(ui('Text', { text: 'Intro' }), ui('Slider', { label: 'A' }), ui('Stat', { label: 'B', value: 1 }), ui('Switch', { label: 'C' }), ui('Button', { label: 'D' }))
    expect(screen.getAllByRole('separator')).toHaveLength(2)
  })

  it('draws no second line beside one the program wrote', () => {
    show(ui('Slider', { label: 'A' }), ui('Divider', {}), ui('Stat', { label: 'B', value: 1 }), ui('hr', {}), ui('Slider', { label: 'C' }))
    expect(screen.getAllByRole('separator')).toHaveLength(2)
  })

  it('keeps buttons with the inputs around them and reads the content of a plain layout', () => {
    const presets = ui('Row', {}, ui('Button', {}, '10%'), ui('Button', {}, '20%'))
    show(ui('Slider', { label: 'Tip' }), presets, ui('Slider', { label: 'People' }))
    expect(screen.queryByRole('separator')).toBeNull()
    cleanup()
    show(ui('Grid', { columns: 2 }, ui('Slider', { label: 'A' }), ui('Slider', { label: 'B' })), presets, ui('Stat', { label: 'C', value: 1 }))
    expect(screen.getAllByRole('separator')).toHaveLength(1)
    cleanup()
    show(ui('Row', {}, ui('Slider', { label: 'A' }), ui('Button', {}, 'Reset')), ui('Row', {}, ui('Stat', { label: 'B', value: 1 }), ui('Text', {}, 'note')))
    expect(screen.getAllByRole('separator')).toHaveLength(1)
  })

  it('leaves out layouts without content and keeps those with a title', () => {
    const { container } = show(ui('Row', {}, ui('Column', {}, ' ')), ui('Card', { title: 'Empty' }), [null, '', ' '])
    expect(container.querySelector(`.${css.row}`)).toBeNull()
    expect(screen.getByText('Empty')).toBeTruthy()
  })

  it('frames each of several cards and names only titled ones', () => {
    const { container } = show(ui('Card', { title: 'A' }, 'one'), ui('Card', {}, 'two'), ui('Item', { label: 'Row' }))
    expect([...container.querySelectorAll('section')].map(card => card.hasAttribute('data-lone'))).toEqual([false, false])
    expect([...container.querySelectorAll('h4')].map(title => title.textContent)).toEqual(['A'])
    expect(screen.getByText('Row')).toBeTruthy()
  })

  it('limits grid columns and switches written panels', () => {
    const { container } = show(ui('Grid', { columns: 40 }, ui('Text', {}, 'x')), ui('Grid', {}, ui('Text', {}, 'y')),
      ui('Tabs', {}, ui('Tab', { label: 'First' }, ui('Text', {}, 'one')), ui('Tab', {}, ui('Text', {}, 'two'))),
      ui('Tabs', {}, ui('Tab', { title: 'Only' }, 'single')), ui('Tabs', {}, 'loose'))
    expect([...container.querySelectorAll<HTMLElement>(`.${css.grid}`)].map(grid => grid.style.getPropertyValue('--answer-ui-columns'))).toEqual(['6', '2'])
    expect(screen.queryByText('two')).toBeNull()
    fireEvent.click(screen.getByText('2'))
    expect(screen.getByText('two')).toBeTruthy()
    expect(screen.getByText('single')).toBeTruthy()
    expect(screen.getByText('loose')).toBeTruthy()
  })

  it('uses choices given to tabs as a control of the program', () => {
    const { fire } = show(ui('Tabs', { options: ['Day', 'Week'], value: 'Day', onChange: on('t') }, ui('Text', {}, 'body')))
    fireEvent.click(screen.getByText('Week'))
    expect(fire.mock.calls).toEqual([['t', 'Week']])
    expect(screen.getByText('body')).toBeTruthy()
  })
})

describe('text and data', () => {
  it('draws the text elements that models write and the content of unknown ones', () => {
    const { container } = show(ui('Heading', { text: 'Title' }), ui('h2', {}, 'Second'), ui('Divider'), ui('p', {}, ui('strong', {}, 'bold'), ' ', ui('em', {}, 'soft'), ui('code', {}, 'x=1'), ui('br')),
      ui('Code', {}, 'line 1\n', ui('span', {}, 'line 2'), [null, '!']), ui('ul', {}, ui('li', {}, 'dot')), ui('ol', {}, ui('li', {}, 'first')),
      ui('Badge', { label: 'beta', tone: 'success' }), ui('Marquee', {}, ui('Text', {}, 'inside')), 'loose text', ui('a', {}, 'a link'), ui('span', {}, '.'), ui('small', {}, '!'))
    expect(container.querySelector('pre')?.textContent).toBe('line 1\nline 2!')
    expect(container.querySelectorAll('h4, strong, em, code, br, ul, ol, hr')).toHaveLength(9)
    for (const text of ['beta', 'inside']) expect(screen.getByText(text)).toBeTruthy()
    expect(container.querySelector('a')).toBeNull()
    expect(container.textContent).toContain('loose texta link.!')
  })

  it.each([['success', 'check-circle'], ['warning', 'warning'], ['error', 'warning'], ['odd', 'info']])('marks a %s notice with an icon', (tone, icon) => {
    const { container } = show(ui('Callout', { title: 'Note', tone }, ui('Text', {}, 'Body')))
    expect(container.querySelector('aside svg')?.getAttribute('data-icon')).toContain(icon)
  })

  it('colors only the change of a figure', () => {
    show(ui('Row', {}, ui('Stat', { label: 'Cost', value: '$5', delta: '-20%', tone: 'success' }), ui('Stat', { label: 'Users', value: 3, delta: 1 })))
    expect(screen.getByText('-20%').getAttribute('data-tone')).toBe('success')
    expect(screen.getByText('$5').getAttribute('data-tone')).toBeNull()
  })

  it.each([[{ value: 3, max: 4 }, '75%'], [{ value: 90 }, '90%'], [{ value: 900 }, '100%'], [{ value: 1, max: 0 }, '0%'], [{}, '0%']])('shows progress for %j', (attributes, text) => {
    show(ui('Progress', { label: 'Load', ...attributes }))
    expect(screen.getByRole('progressbar', { name: 'Load' })).toBeTruthy()
    expect(screen.getByText(text)).toBeTruthy()
  })

  it('aligns columns of figures and keeps the first column as the name of its row', () => {
    show(ui('Table', { columns: ['Name', { field: 'n', header: 'Count' }, { id: 'tags' }], rows: [{ Name: 'a', n: 12000, tags: ['x', 'y'] }, { Name: 'b', n: '$3.5' }] }),
      ui('Table', { data: [['p', 1], ['q', 2]], columns: ['Key', 'Value'] }), ui('Table', { rows: [1] }))
    expect(screen.getByText('Count').getAttribute('data-numeric')).toBe('true')
    expect(screen.getByText('Name').getAttribute('data-numeric')).toBeNull()
    cleanup()
    show(ui('Table', { columns: ['Held', 'Break', 'Verdict'], rows: [['5 yr', '5 min', 'gas'], ['8 yr', '—', '3'], ['9 yr', '6 min', 'electric']] }))
    expect(['Held', 'Break', 'Verdict'].map(name => screen.getByText(name).getAttribute('data-numeric'))).toEqual([null, 'true', null])
  })

  it('writes lists and numbers as text and names an empty table', () => {
    show(ui('Table', { columns: ['Name', { field: 'n', header: 'Count' }, { id: 'tags' }], rows: [{ Name: 'a', n: 12000, tags: ['x', 'y'] }, { Name: 'b', n: '$3.5' }] }),
      ui('Table', { data: [['p', 1], ['q', 2]], columns: ['Key', 'Value'] }), ui('Table', { rows: [1] }))
    for (const text of ['12,000', 'x, y', 'q']) expect(screen.getByText(text)).toBeTruthy()
    expect(screen.getByText(en.noData)).toBeTruthy()
  })
})

describe('charts', () => {
  const rows = [{ m: 'Jan', a: 3, b: 1 }, { m: 'Feb', a: -5, b: 2 }, { m: 'Mar', a: 4 }]
  const sized = (width: number): void => { vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width) }

  it('reads out the pointed category and dims the other bars', () => {
    sized(400)
    const { container } = show(ui('BarChart', { title: 'Cost', data: rows, x: 'm', y: ['a', { key: 'b', label: 'Plan B' }] }))
    const chart = screen.getByRole('img', { name: 'Cost' })
    vi.spyOn(chart, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 184))
    fireEvent.pointerMove(chart, { clientX: 390 })
    expect(container.querySelector(`.${css.readout}`)?.textContent).toBe('Mara4Plan B–')
    expect(container.querySelectorAll(`.${css.bar}[data-dimmed]`)).toHaveLength(4)
    fireEvent.pointerMove(chart, { clientX: 1 })
    expect(container.querySelector(`.${css.readout}`)).toBeNull()
    fireEvent.pointerMove(chart, { clientX: 60 })
    expect(container.querySelector(`.${css.readout}`)?.getAttribute('data-side')).toBe('right')
    fireEvent.pointerLeave(chart)
    expect(container.querySelector(`.${css.readout}`)).toBeNull()
  })

  it('moves the readout with the arrow keys and stops at both ends', () => {
    sized(400)
    const { container } = show(ui('LineChart', { label: 'Trend', data: rows, x: 'm', y: 'a', unit: 'k' }))
    const chart = screen.getByRole('img', { name: 'Trend' })
    const read = (): string | undefined => container.querySelector(`.${css.readout}`)?.textContent ?? undefined
    fireEvent.keyDown(chart, { key: 'Enter' })
    expect(read()).toBeUndefined()
    fireEvent.keyDown(chart, { key: 'ArrowLeft' })
    expect(read()).toBe('Mar4k')
    fireEvent.keyDown(chart, { key: 'ArrowRight' })
    expect(read()).toBe('Mar4k')
    for (let step = 0; step < 4; step += 1) fireEvent.keyDown(chart, { key: 'ArrowLeft' })
    expect(read()).toBe('Jan3k')
    fireEvent.blur(chart)
    fireEvent.keyDown(chart, { key: 'ArrowRight' })
    expect(read()).toBe('Jan3k')
  })

  /** jsdom has no pointer capture; keep which pointer an element holds. */
  function capturePointers(): void {
    const held = new Set<Element>()
    Object.assign(SVGElement.prototype, {
      setPointerCapture(this: Element) { held.add(this) },
      hasPointerCapture(this: Element) { return held.has(this) },
    })
  }

  it('picks a category by click, drag, and arrow keys and marks it', () => {
    sized(400)
    capturePointers()
    const { fire, container } = show(ui('LineChart', { title: 'Profit', data: rows, x: 'm', y: 'a', unit: 'k', value: 'Feb', onSelect: on('pick') }))
    const chart = screen.getByRole('slider', { name: 'Profit' })
    vi.spyOn(chart, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 184))
    expect(chart.getAttribute('aria-valuetext')).toBe('Feb')
    expect(container.querySelector('output')?.textContent).toBe('Feb-5k')
    fireEvent.pointerMove(chart, { clientX: 60 })
    fireEvent.pointerDown(chart, { clientX: 60, button: 2 })
    expect(fire).not.toHaveBeenCalled()
    fireEvent.pointerDown(chart, { clientX: 60, button: 0 })
    fireEvent.pointerMove(chart, { clientX: 62 })
    fireEvent.pointerMove(chart, { clientX: 900 })
    fireEvent.keyDown(chart, { key: 'ArrowLeft' })
    expect(fire.mock.calls).toEqual([['pick', 'Jan'], ['pick', 'Mar'], ['pick', 'Feb']])
  })

  it('marks the nearest point of a numeric axis, and nothing for a value outside a list of names', () => {
    sized(400)
    const seats = [0, 10, 20].map(n => ({ n, a: n }))
    const { container } = show(ui('BarChart', { title: 'Seats', data: seats, x: 'n', y: 'a', value: 12, onSelect: on('s') }),
      ui('BarChart', { title: 'Months', data: rows, x: 'm', y: 'a', value: 'May', onSelect: on('m') }), ui('LineChart', { title: 'Words', data: rows, x: 'm', y: 'a', value: 4 }))
    expect(screen.getByRole('slider', { name: 'Seats' }).getAttribute('aria-valuetext')).toBe('10')
    expect(container.querySelectorAll(`.${css.bar}[data-dimmed]`)).toHaveLength(2)
    expect(screen.getByRole('slider', { name: 'Months' }).getAttribute('aria-valuetext')).toBe('')
  })

  it('fills the area of one complete line and breaks a line at a missing value', () => {
    sized(300)
    const { container } = show(ui('LineChart', { data: rows, x: 'm', y: 'a' }), ui('LineChart', { data: rows.toReversed(), x: 'm', y: ['b'] }), ui('LineChart', { data: [{ m: 'x', a: 1 }], x: 'm', y: 'a' }))
    expect(container.querySelectorAll(`.${css.area}`)).toHaveLength(1)
    expect([...container.querySelectorAll(`.${css.line}`)].map(line => line.getAttribute('d')?.replace(/[^ML]/g, ''))).toEqual(['MLL', 'ML', 'M'])
  })

  it('shortens large axis numbers, labels a few bars, and follows its width', () => {
    sized(500)
    const { container } = show(ui('BarChart', { data: [{ m: 'x', a: 20_000 }, { m: 'y', a: 40_000 }, { m: 'z' }], x: 'm', y: 'a' }))
    expect([...container.querySelectorAll(`.${css.barValue}`)].map(label => label.textContent)).toEqual(['20K', '40K'])
    sized(90)
    act(() => { observed?.() })
    expect(container.querySelector('svg')?.getAttribute('width')).toBe('90')
    expect(container.querySelectorAll(`.${css.barValue}`)).toHaveLength(0)
  })

  it('draws a series without values beside one that has them', () => {
    sized(400)
    const { container } = show(ui('LineChart', { data: rows, x: 'm', y: ['a', 'missing'] }))
    expect(container.querySelectorAll('circle')).toHaveLength(1)
  })

  it('draws at most four series', () => {
    sized(400)
    const { container } = show(ui('BarChart', { data: [{ x: 'n', a: 1, b: 1, c: 1, d: 1, e: 1 }], x: 'x', y: ['a', 'b', 'c', 'd', 'e'] }))
    expect(container.querySelectorAll(`.${css.legend} i`)).toHaveLength(4)
  })

  it.each([
    [[1, 9], false, [0, 2.5, 5, 7.5, 10]], [[90, 100], false, [90, 92.5, 95, 97.5, 100]], [[-5, 5], false, [-5, -2.5, 0, 2.5, 5]],
    [[-9, -8], true, [-10, -7.5, -5, -2.5, 0]], [[0, 28], false, [0, 10, 20, 30]], [[0, 0], true, [0, 0.25]], [[7, 7], false, [6, 8]],
  ])('chooses round axis values for %j', (values, fromZero, ticks) => { expect(axisTicks(values, fromZero)).toEqual(ticks) })

  it('leaves out labels that would overlap and counts full-width characters double', () => {
    expect([labelInterval(4, 400, 20), labelInterval(40, 400, 20), labelInterval(3, 0, 20)]).toEqual([1, 4, 96])
    expect(textWidth('ab')).toBeCloseTo(12.4)
    expect(textWidth('季度')).toBe(22)
  })
})

describe('drawings', () => {
  const shapes = (container: HTMLElement, selector: string): Element[] => [...container.querySelectorAll(`.${css.drawing} ${selector}`)]
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(640)
    Object.assign(SVGElement.prototype, { setPointerCapture() {} })
  })

  it('draws shapes in the program\'s coordinates with lines and text in pixels', () => {
    const { container } = show(ui('Drawing', { title: 'Lens', width: 320, height: 160 }, ui('rect', { x: 0, y: 80, width: 320, height: 80, tone: 'accent', opacity: 0.2 }),
      ui('line', { x1: 0, y1: 0, x2: 10, y2: 0, dashed: true }), ui('line', { x1: 0, y1: 0, x2: 100, y2: 0, arrow: true, tone: 'warning' }), ui('line', { arrow: true }),
      ui('g', { transform: 'translate(10, 5)' }, ui('path', { d: 'M0 0L10 10' }), ui('polyline', { points: '0,0 5,5' }), ui('polygon', { points: '0,0 5,5 0,5', stroke: '#123456' }), 'loose'),
      ui('ellipse', { cx: 5, cy: 5, rx: 2, ry: 1, fill: 'rgb(1, 2, 3)' }), ui('text', { x: 10, y: 20, textAnchor: 'middle', size: 14 }, 'Air ', '1.00'), ui('text', { x: 1, y: 1 }, ui('b', {}, 'x'))))
    const svg = container.querySelector('svg')
    expect([svg?.getAttribute('width'), svg?.getAttribute('height'), svg?.getAttribute('viewBox')]).toEqual(['640', '320', '0 0 320 160'])
    expect(shapes(container, 'line').map(line => line.getAttribute('stroke-width'))).toEqual(['1', '1'])
    expect(shapes(container, 'line')[0]?.getAttribute('stroke-dasharray')).toBe('2 2')
    expect(shapes(container, 'polygon')[0]?.getAttribute('points')).toBe('100,0 95.5,2.25 95.5,-2.25')
    expect(shapes(container, 'g[transform] > polygon')[0]?.getAttribute('fill')).toBe('none')
    expect(shapes(container, 'ellipse')[0]?.getAttribute('fill')).toBe('rgb(1, 2, 3)')
    const [label] = shapes(container, 'text')
    expect([label?.textContent, label?.getAttribute('font-size'), label?.getAttribute('text-anchor')]).toEqual(['Air 1.00', '7', 'middle'])
  })

  it('gives the shapes of a group its colors', () => {
    const { container } = show(ui('Drawing', {}, ui('g', { fill: '#fff', tone: 'danger' }, ui('circle', { r: 1 }), ui('g', { fill: 'red' }, ui('rect', {}), ui('text', { fontWeight: 'bold' }, 'a')), ui('line', { fill: 'none' }))))
    expect(['circle', 'rect', 'text'].map(name => shapes(container, name)[0]?.getAttribute('fill'))).toEqual(['#fff', 'red', 'red'])
    expect(shapes(container, 'text')[0]?.getAttribute('font-weight')).toBe('500')
  })

  it('leaves out elements and values that are not part of a drawing', () => {
    const { container } = show(ui('svg', { viewBox: '0 0 0 x' }, ui('image', { href: 'https://example.com/a.png' }), ui('path', { d: 'url(#a)', fill: 'url(https://example.com)', stroke: 'var(--x)' }),
      ui('rect', { transform: 'matrix(1)', fill: 'expression(1)', style: 'color:red', strokeWidth: 99 })), ui('svg', { viewBox: '0 0 100 400' }))
    expect(container.innerHTML).not.toMatch(/example|url\(|var\(--x|matrix|expression|style="color/)
    expect(container.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 320 180')
    expect([...container.querySelectorAll('svg')].at(-1)?.getAttribute('height')).toBe('360')
  })

  it('reports where a shape is dragged, within the drawing, and moves it with the arrow keys', () => {
    const { fire } = show(ui('Drawing', { width: 320, height: 160 },
      ui('circle', { cx: 100, cy: 100, r: 4, onDrag: on('d') }), ui('rect', { x: 10, y: 10, width: 5, height: 5, label: 'Door', onDrag: on('r') })))
    const point = screen.getByRole('button', { name: en.drag })
    fireEvent.pointerMove(point, { clientX: 1, clientY: 1 })
    fireEvent.pointerDown(point, { clientX: 1, clientY: 1, button: 2 })
    fireEvent.pointerDown(point, { clientX: 202, clientY: 200, button: 0 })
    fireEvent.pointerMove(point, { clientX: 242, clientY: 180 })
    fireEvent.pointerMove(point, { clientX: 2_000, clientY: -50 })
    fireEvent.pointerUp(point)
    fireEvent.pointerMove(point, { clientX: 5, clientY: 5 })
    fireEvent.keyDown(point, { key: 'ArrowRight' })
    fireEvent.keyDown(point, { key: 'Enter' })
    fireEvent.keyDown(screen.getByRole('button', { name: 'Door' }), { key: 'ArrowUp' })
    fireEvent.click(point)
    expect(fire.mock.calls).toEqual([['d', { x: 120, y: 90 }], ['d', { x: 320, y: 0 }], ['d', { x: 108, y: 100 }], ['r', { x: 10, y: 6 }]])
  })

  it('reacts to a click and to Enter on a shape with a handler', () => {
    const { fire } = show(ui('Drawing', {}, ui('rect', { width: 5, height: 5, title: 'Seat 1', onClick: on('seat') }), ui('path', { d: 'M0 0', onClick: on('p') })))
    const seat = screen.getByRole('button', { name: 'Seat 1' })
    fireEvent.click(seat)
    fireEvent.pointerDown(seat, { button: 0 })
    fireEvent.keyDown(seat, { key: 'Enter' })
    fireEvent.keyDown(seat, { key: 'ArrowUp' })
    expect(fire.mock.calls).toEqual([['seat'], ['seat']])
  })
})

describe('attributes', () => {
  it('reads text, numbers, choices, fields, and columns of any JSON type', () => {
    expect([true, 5, 'a', null, {}].map(textOf)).toEqual(['true', '5', 'a', '', ''])
    expect(['4', ' ', 'x', 2, null, Infinity].map(numberOf)).toEqual([4, undefined, undefined, 2, undefined, undefined])
    expect(choicesOf(['a', { id: 1, name: 'One' }, { key: 'k' }, { label: 'L' }])).toEqual([
      { id: '0', label: 'a', value: 'a' }, { id: '1', label: 'One', value: 1 }, { id: '2', label: 'k', value: 'k' }, { id: '3', label: 'L', value: 'L' },
    ])
    expect([fieldOf([7, 8], 'x', 1), fieldOf({ x: 1 }, 'x', 0), fieldOf(5, 'x', 0), fieldOf(5, 'x', 1)]).toEqual([8, 1, 5, undefined])
    expect(columnsOf(undefined, [{ a: 1, b: 2 }]).map(({ key }) => key)).toEqual(['a', 'b'])
    expect(columnsOf([{ label: 'A' }, { key: 'b', title: 'B' }], [])).toEqual([{ key: 'A', label: 'A' }, { key: 'b', label: 'B' }])
  })
})
