// @vitest-environment jsdom
/** The parts of a page that lists named entries and opens one page per entry. */

import { act, cleanup, createEvent, fireEvent, render, screen, within } from '@testing-library/react'
import { useMemo } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ActionMenu, ChoiceMenu, GlyphButton, HintMark, OrderedRow, PageBlank, PageColumns, PageCrumb, PageField, PageHeading, PageNotice,
  PageRoot, PageRow, PageRows, PageRowsSkeleton, PageSaveBar, PageSection, useRowOrder,
} from '../src/client/index.ts'

afterEach(cleanup)

/** Three named rows whose order the test follows. */
function Rows({ enabled = true, inline = false, onMove }: {
  readonly enabled?: boolean
  readonly inline?: boolean
  readonly onMove: (id: string, to: number) => void
}) {
  const ids = useMemo(() => ['a', 'b', 'c'], [])
  const order = useRowOrder(ids, enabled, onMove)
  return (
    <ul>
      {ids.map(id => (
        <OrderedRow key={id} id={id} label={id} order={order} inline={inline} gripLabel={`Move ${id}`} gripHint="Drag">{id}</OrderedRow>
      ))}
    </ul>
  )
}

const row = (id: string): HTMLElement => screen.getByRole('listitem', { name: id })
const grip = (id: string): HTMLElement => screen.getByRole('button', { name: `Move ${id}` })

/** Drag events with a pointer position, which jsdom's own drag events do not carry. */
function pointer(target: HTMLElement, kind: 'dragOver' | 'drop', clientY: number, clientX = 0): Event {
  const event = createEvent[kind](target)
  Object.defineProperties(event, { clientX: { value: clientX }, clientY: { value: clientY }, dataTransfer: { value: { dropEffect: '' } } })
  fireEvent(target, event)
  return event
}

function pickUp(id: string): void {
  fireEvent.dragStart(grip(id), { dataTransfer: { setData: vi.fn(), setDragImage: vi.fn(), effectAllowed: '' } })
}

describe('rows the user orders', () => {
  it('moves a row to either side of the one under the pointer', () => {
    const onMove = vi.fn()
    render(<Rows onMove={onMove} />)
    for (const id of ['a', 'b', 'c']) row(id).getBoundingClientRect = () => ({ top: 0, height: 40 }) as DOMRect
    pickUp('a')
    pointer(row('c'), 'dragOver', 10)
    expect(row('c').getAttribute('data-drop-target')).toBe('before')
    pointer(row('c'), 'dragOver', 30)
    expect(row('c').getAttribute('data-drop-target')).toBe('after')
    pointer(row('c'), 'drop', 30)
    expect(onMove).toHaveBeenLastCalledWith('a', 2)
    expect(row('c').getAttribute('data-drop-target')).toBeNull()

    pickUp('c')
    pointer(row('b'), 'drop', 10)
    expect(onMove).toHaveBeenLastCalledWith('c', 1)
  })

  it('orders rows that follow each other in a line by the horizontal position and all arrow keys', () => {
    const onMove = vi.fn()
    render(<Rows inline onMove={onMove} />)
    row('c').getBoundingClientRect = () => ({ left: 100, width: 40, top: 0, height: 20 }) as DOMRect
    pickUp('a')
    pointer(row('c'), 'dragOver', 19, 110)
    expect(row('c').getAttribute('data-drop-target')).toBe('before')
    pointer(row('c'), 'drop', 1, 130)
    expect(onMove).toHaveBeenLastCalledWith('a', 2)
    fireEvent.keyDown(grip('b'), { key: 'ArrowLeft' })
    expect(onMove).toHaveBeenLastCalledWith('b', 0)
    fireEvent.keyDown(grip('b'), { key: 'ArrowRight' })
    expect(onMove).toHaveBeenLastCalledWith('b', 2)
    fireEvent.keyDown(grip('b'), { key: 'ArrowUp' })
    expect(onMove).toHaveBeenLastCalledWith('b', 0)
  })

  it('reports no move for a drop that changes nothing, a cancelled drag, or a foreign one', () => {
    const onMove = vi.fn()
    render(<Rows onMove={onMove} />)
    for (const id of ['a', 'b', 'c']) row(id).getBoundingClientRect = () => ({ top: 0, height: 40 }) as DOMRect
    pickUp('a')
    pointer(row('b'), 'drop', 10)
    pickUp('a')
    pointer(row('a'), 'drop', 30)
    pickUp('a')
    pointer(row('b'), 'dragOver', 30)
    fireEvent.dragLeave(row('b'))
    expect(row('b').getAttribute('data-drop-target')).toBeNull()
    fireEvent.dragEnd(grip('a'))
    expect(row('a').getAttribute('data-dragging')).toBeNull()
    // A file dragged in from the desktop is not a row of this list.
    expect(pointer(row('b'), 'dragOver', 30).defaultPrevented).toBe(false)
    pointer(row('b'), 'drop', 30)
    expect(onMove).not.toHaveBeenCalled()
  })

  it('moves the row whose grip has focus with the arrow keys, up to either end', () => {
    const onMove = vi.fn()
    render(<Rows onMove={onMove} />)
    fireEvent.keyDown(grip('b'), { key: 'ArrowUp' })
    fireEvent.keyDown(grip('b'), { key: 'ArrowDown' })
    expect(onMove.mock.calls).toEqual([['b', 0], ['b', 2]])
    fireEvent.keyDown(grip('a'), { key: 'ArrowUp' })
    fireEvent.keyDown(grip('c'), { key: 'ArrowDown' })
    fireEvent.keyDown(grip('b'), { key: 'Enter' })
    expect(onMove).toHaveBeenCalledTimes(2)
  })

  it('keeps the grips and refuses moves while the order is locked', () => {
    const onMove = vi.fn()
    render(<Rows enabled={false} onMove={onMove} />)
    expect(grip('b').getAttribute('aria-disabled')).toBe('true')
    expect(grip('b').getAttribute('draggable')).toBe('false')
    fireEvent.keyDown(grip('b'), { key: 'ArrowUp' })
    expect(onMove).not.toHaveBeenCalled()
  })
})

describe('the rows of a list page', () => {
  it('opens an entry by its name and shows its facts beside its controls', () => {
    const onOpen = vi.fn()
    render(
      <PageRows label="Presets">
        <PageRow id="shout" name="Shout" onOpen={onOpen} icon={<svg />} tags={<em>Default</em>} meta={['Loud', 'Rules: 1']}
          column={{ text: 'Claude' }} end={<button type="button">More</button>} off />
        <PageRow id="plain" name="Plain" onOpen={onOpen} column={{ text: '' }} />
      </PageRows>,
    )
    const [shout, plain] = within(screen.getByRole('list', { name: 'Presets' })).getAllByRole('listitem')
    fireEvent.click(within(shout!).getByRole('button', { name: 'Shout' }))
    expect(onOpen).toHaveBeenCalledOnce()
    expect(shout!.getAttribute('data-off')).toBe('true')
    for (const text of ['Default', 'Loud', 'Rules: 1', 'More']) expect(within(shout!).getByText(text)).toBeTruthy()
    // The column's text also follows the facts, for a list too narrow for the column.
    expect(within(shout!).getAllByText('Claude')).toHaveLength(2)
    expect(within(shout!).getByRole('button', { name: 'Shout' }).title).toBe('Shout\nLoud\nRules: 1\nClaude')
    expect(within(plain!).getByRole('button').title).toBe('Plain')
    // An entry without a place to change has no grip.
    expect(within(plain!).getAllByRole('button')).toHaveLength(1)
  })

  it('keeps the marks of a row beside its column', () => {
    render(
      <PageRows label="Presets">
        <PageRow id="shout" name="Shout" meta={['Loud', 'Rules: 1']} column={{ text: 'Claude' }} marks={<b>Global</b>} />
        <PageRow id="plain" name="Plain" marks={<b>Notes</b>} />
      </PageRows>,
    )
    const [shout, plain] = screen.getAllByRole('listitem')
    expect(within(shout!).getByText('Global').parentElement?.previousElementSibling?.textContent).toBe('Claude')
    expect(within(plain!).getByText('Notes')).toBeTruthy()
    // In a narrow list, marks take the place of the facts between the first one and the column's text.
    expect(within(shout!).getByText('Loud').hasAttribute('data-middle')).toBe(false)
    expect(within(shout!).getByText('Rules: 1').hasAttribute('data-middle')).toBe(true)
  })

  it('shows an entry without a page as plain text', () => {
    render(<PageRows label="Jobs"><PageRow id="job" name="Shared job" meta={['No session']} /></PageRows>)
    const job = screen.getByRole('listitem')
    expect(within(job).queryByRole('button')).toBeNull()
    expect(within(job).getByText('Shared job').title).toBe('Shared job\nNo session')
  })

  it('names the loading state and the empty one', () => {
    render(<PageRowsSkeleton label="Loading presets" rows={2} />)
    const loading = screen.getByRole('status', { name: 'Loading presets' })
    expect(loading.children).toHaveLength(2)
    cleanup()
    render(<PageBlank icon={<svg />} title="No presets yet" hint="Create one"><button type="button">New</button></PageBlank>)
    expect(screen.getByText('No presets yet')).toBeTruthy()
    expect(screen.getByText('Create one')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'New' })).toBeTruthy()
  })
})

describe('the headings and cards of a page', () => {
  it('shows a count, a meta line, and actions only when they are given', () => {
    render(<PageHeading title="Presets" count={3} meta="shout"><button type="button">New</button></PageHeading>)
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Presets3')
    expect(screen.getByText('shout')).toBeTruthy()
    cleanup()
    render(<PageHeading title="Presets" />)
    expect(screen.getByRole('banner').textContent).toBe('Presets')
  })

  it('returns to the page above', () => {
    const onOpen = vi.fn()
    render(<PageCrumb label="Presets" onOpen={onOpen} />)
    fireEvent.click(screen.getByRole('button', { name: 'Presets' }))
    expect(onOpen).toHaveBeenCalledOnce()
  })

  it('names a section by its heading and leaves out an empty card', () => {
    render(<PageSection title="Rules" count={2} hint="Applied in order" actions={<button type="button">Add</button>}><p>row</p></PageSection>)
    const section = within(screen.getByRole('region', { name: 'Rules' }))
    expect(section.getByRole('heading', { level: 3 }).textContent).toBe('Rules2')
    expect(section.getByRole('button', { name: 'Rules', description: 'Applied in order' })).toBeTruthy()
    expect(section.getByText('row')).toBeTruthy()
    cleanup()
    render(<PageSection title="Rules" />)
    expect(screen.getByRole('region', { name: 'Rules' }).children).toHaveLength(1)
  })

  it('labels a native field directly, and a group of controls as a group', () => {
    render(<PageField label="Name" error="Taken"><input /></PageField>)
    expect(screen.getByRole('textbox', { name: /Name/ })).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe('Taken')
    cleanup()
    render(<PageField group label="Icon"><button type="button">Code</button></PageField>)
    expect(within(screen.getByRole('group', { name: 'Icon' })).getByRole('button', { name: 'Code' })).toBeTruthy()
    cleanup()
    // The mark is a button, which a label element would name instead of the field.
    render(<PageField label="Alone" hint="Turns the others off"><input /></PageField>)
    expect(within(screen.getByRole('group', { name: 'Alone' })).getByRole('button', { name: 'Alone', description: 'Turns the others off' })).toBeTruthy()
  })

  it('shows a mark\'s text on a press', () => {
    render(<HintMark warning label="Missing: 1" text="Missing Skill git" />)
    const mark = screen.getByRole('button', { name: 'Missing: 1' })
    expect(mark.textContent).toBe('Missing: 1')
    fireEvent.click(mark)
    expect(screen.getByRole('tooltip').textContent).toBe('Missing Skill git')
  })
})

describe('the save bar', () => {
  const labels = { status: 'Unsaved changes', cancelLabel: 'Cancel', saveLabel: 'Save' }

  it('saves, cancels, and shows a refusal', () => {
    const onCancel = vi.fn()
    const onSave = vi.fn()
    render(<PageSaveBar {...labels} error="Refused" busy={false} saveDisabled={false} onCancel={onCancel} onSave={onSave} />)
    expect(screen.getByRole('status').textContent).toBe('Unsaved changes')
    expect(screen.getByRole('alert').textContent).toBe('Refused')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect([onSave.mock.calls.length, onCancel.mock.calls.length]).toEqual([1, 1])
  })

  it('locks the save while the values are unusable', () => {
    render(<PageSaveBar {...labels} busy={false} saveDisabled onCancel={vi.fn()} onSave={vi.fn()} />)
    expect(['Cancel', 'Save'].map(name => screen.getByRole<HTMLButtonElement>('button', { name }).disabled)).toEqual([false, true])
  })

  it('ignores both actions during a write, and keeps focus on the pressed one', () => {
    const press = vi.fn()
    const bar = (busy: boolean) => <PageSaveBar {...labels} busy={busy} saveDisabled={false} onCancel={press} onSave={press} />
    const { rerender } = render(bar(false))
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save' })
    save.focus()
    rerender(bar(true))
    for (const name of ['Cancel', 'Save']) {
      const button = screen.getByRole<HTMLButtonElement>('button', { name })
      expect([button.disabled, button.getAttribute('aria-disabled')]).toEqual([false, 'true'])
      fireEvent.click(button)
    }
    expect(press).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(save)
  })
})

describe('the two halves of an entry page', () => {
  it('chooses the half that a narrow page shows', () => {
    const { container } = render(
      <PageColumns labels={{ choice: 'Page view', settings: 'Edit', result: 'Result' }} settings={<p>fields</p>} saveBar={<p>bar</p>}
        result={<p>outcome</p>} />,
    )
    expect(container.querySelector('[data-half]')?.getAttribute('data-half')).toBe('settings')
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Page view' })).getByRole('radio', { name: 'Result' }))
    expect(container.querySelector('[data-half]')?.getAttribute('data-half')).toBe('result')
    // Both halves stay mounted, so a wide page shows them together.
    for (const text of ['fields', 'bar', 'outcome']) expect(screen.getByText(text)).toBeTruthy()
  })
})

describe('buttons that open menus', () => {
  const items = [{ id: 'standard', label: 'Standard' }, { id: 'none', label: 'None' }]

  it('names the current choice and reports another', () => {
    const onSelect = vi.fn()
    render(<ChoiceMenu label="Mode" value="Standard" items={items} selected="standard" onSelect={onSelect} />)
    const button = screen.getByRole('button', { name: 'Mode: Standard' })
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(screen.getByRole('menuitem', { name: 'None' }))
    expect(onSelect).toHaveBeenCalledWith('none')
    expect(button.getAttribute('aria-expanded')).toBe('false')
  })

  it('opens the actions of an entry and closes without a choice', () => {
    const onSelect = vi.fn()
    render(<ActionMenu label="More" items={items} active onSelect={onSelect} />)
    const button = screen.getByRole('button', { name: 'More' })
    expect(button.getAttribute('data-active')).toBe('true')
    fireEvent.click(button)
    act(() => { fireEvent.keyDown(document, { key: 'Escape' }) })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('leaves out the menu state of a glyph that opens none', () => {
    const onClick = vi.fn()
    render(<GlyphButton label="Remove" danger onClick={onClick}><svg /></GlyphButton>)
    const button = screen.getByRole('button', { name: 'Remove' })
    expect(button.getAttribute('aria-haspopup')).toBeNull()
    fireEvent.click(button)
    expect(onClick).toHaveBeenCalledOnce()
  })

  it('ignores a press during a write', () => {
    const onSelect = vi.fn()
    render(<ActionMenu label="More" items={items} busy onSelect={onSelect} />)
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'More' })
    expect([button.disabled, button.getAttribute('aria-disabled')]).toEqual([false, 'true'])
    fireEvent.click(button)
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

describe('keyboard focus of a page', () => {
  /** The list, or the page of the open entry. */
  function Page({ entry, saveBar = false, rows = ['a', 'b'], field = false }: {
    readonly entry: string | null
    readonly saveBar?: boolean
    readonly rows?: readonly string[]
    readonly field?: boolean
  }) {
    return (
      <div data-testid="scroller" style={{ overflowY: 'auto' }}>
        <PageRoot entry={entry}>
          <PageHeading title={entry === null ? 'Presets' : `Preset ${entry}`} />
          {entry === null
            ? <PageRows label="Presets">{rows.map(id => <PageRow key={id} id={id} name={`Open ${id}`} onOpen={vi.fn()} />)}</PageRows>
            : null}
          {field ? <input aria-label="ID" autoFocus /> : null}
          {saveBar ? <button type="button">Save</button> : null}
        </PageRoot>
      </div>
    )
  }
  const focused = () => document.activeElement?.textContent
  const scrolled = vi.fn()

  /** A page whose scroller the test watches. */
  function show(entry: string | null) {
    const view = render(<Page entry={entry} />)
    scrolled.mockClear()
    screen.getByTestId('scroller').scrollTo = scrolled
    return view
  }

  it('moves to the title of an entry, and back to its row', () => {
    const { rerender } = show(null)
    expect(document.activeElement).toBe(document.body)
    screen.getByRole('button', { name: 'Open b' }).focus()
    rerender(<Page entry="b" />)
    expect(focused()).toBe('Preset b')
    expect(scrolled).toHaveBeenCalledWith({ top: 0 })
    rerender(<Page entry={null} />)
    expect(focused()).toBe('Open b')
    rerender(<Page entry="b" />)
    // The entry was deleted from its own page.
    rerender(<Page entry={null} rows={['a']} />)
    expect(focused()).toBe('Presets')
  })

  it('leaves focus to a field that takes it, and keeps the place when a new entry is stored', () => {
    const { rerender } = show(null)
    rerender(<Page entry="" field saveBar />)
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'ID' }))
    scrolled.mockClear()
    screen.getByRole('button', { name: 'Save' }).focus()
    rerender(<Page entry="c" />)
    expect(focused()).toBe('Preset c')
    expect(scrolled).not.toHaveBeenCalled()
  })

  it('moves to the title when the focused control leaves the page', () => {
    const { rerender } = render(<Page entry="b" saveBar />)
    screen.getByRole('button', { name: 'Save' }).focus()
    rerender(<Page entry="b" />)
    expect(focused()).toBe('Preset b')
    // Focus outside the page is not taken back.
    screen.getByRole('heading').blur()
    rerender(<Page entry="b" saveBar />)
    expect(document.activeElement).toBe(document.body)
  })
})

describe('a notice beside the page content', () => {
  it('announces its text, and marks a warning', () => {
    render(<PageNotice>View only</PageNotice>)
    expect(screen.getByRole('status').textContent).toBe('View only')
    expect(screen.getByRole('status').getAttribute('data-tone')).toBe('info')
    cleanup()
    render(<PageNotice tone="warning"><button type="button">Reload</button></PageNotice>)
    expect(screen.getByRole('status').getAttribute('data-tone')).toBe('warning')
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy()
  })
})
