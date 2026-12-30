// @vitest-environment jsdom
/** The parts of a selection list that its owners rely on: ranges over folded groups, one-line groups, and inert headers. */

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  EVERY_ITEM, SelectionList, type SelectionListConditions, type SelectionListCopy, type SelectionListProps,
} from '../src/client/selection-list/SelectionList.tsx'
import { SelectionListHeader, SelectionListMark, SelectionListNote, SelectionListRow } from '../src/client/selection-list/SelectionListLines.tsx'
import {
  linesBetween, selectionLines, type SelectionListGroup, type SelectionListItem, type SelectionListRules,
} from '../src/client/selection-list/selection-lines.ts'

// jsdom has no layout to scroll.
beforeAll(() => { Element.prototype.scrollIntoView = vi.fn() })
afterEach(cleanup)

type Group = SelectionListGroup<SelectionListItem>
const group = (id: string, keys: readonly string[], rest: Partial<Group> = {}): Group => (
  { id, items: keys.map(key => ({ key })), ...rest }
)
const GROUPS = [group('fruit', ['apple', 'pear']), group('broken', [], { inert: true }), group('single', [])]

const COPY = new Proxy({}, {
  get: (_, name) => name === 'selectResults' || name === 'selectedCount' ? (count: number) => `${name} ${String(count)}` : name,
}) as SelectionListCopy

/** A header stands for its items, or for itself without any. */
const keysOf = (line: Parameters<SelectionListRules<SelectionListItem, Group>['state']>[1][number]): readonly string[] =>
  line.item !== undefined ? [line.item.key]
    : line.group.inert === true ? [] : line.group.items.length === 0 ? [line.group.id] : line.group.items.map(item => item.key)
const RULES: SelectionListRules<SelectionListItem, Group> = {
  state: (selected, lines) => {
    const keys = lines.flatMap(keysOf)
    const held = keys.filter(key => selected.has(key)).length
    return held === 0 ? 'none' : held === keys.length ? 'all' : 'some'
  },
  change: (selected, lines, include) => {
    const keys = lines.flatMap(keysOf)
    return new Set(include ? [...selected, ...keys] : [...selected].filter(key => !keys.includes(key)))
  },
  invert: selected => selected,
}

function renderList(rest: Partial<SelectionListProps<SelectionListItem, Group, string>> = {}) {
  const onSelect = vi.fn<(selected: ReadonlySet<string>) => void>()
  function List() {
    const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
    const [conditions, setConditions] = useState<SelectionListConditions>(EVERY_ITEM)
    return (
      <SelectionList label="Food" copy={COPY} groups={GROUPS} rules={RULES} selected={selected} locked={false} conditions={conditions}
        onSelect={(next) => { onSelect(next); setSelected(next) }} result={{ total: 3, selected: selected.size }} startsFolded={() => false}
        onNarrow={(next) => { setConditions(previous => ({ ...previous, ...next })) }}
        renderHeader={(entry, line) => (
          <SelectionListHeader {...line} id={entry.id} name={entry.id} label={entry.id}
            folded={entry.items.length === 0 ? undefined : line.folded}
            state={entry.inert === true ? undefined : RULES.state(selected, [{ id: entry.id, group: entry }])}
          >
            <SelectionListNote kind="explain">note</SelectionListNote>
          </SelectionListHeader>
        )}
        renderRow={(item, _entry, line) => (
          <SelectionListRow key={item.key} {...line} id={item.key} name={item.key} label={item.key} checked={selected.has(item.key)} detail="">
            <SelectionListMark hidden>mark</SelectionListMark>
          </SelectionListRow>
        )} {...rest} />
    )
  }
  render(<List />)
  return { onSelect, selected: () => [...onSelect.mock.lastCall?.[0] ?? []] }
}

const line = (name: string): HTMLElement => screen.getByRole('treeitem', { name })
const press = (key: string, options: object = {}): void => { fireEvent.keyDown(document.activeElement!, { key, ...options }) }

describe('selection list lines', () => {
  it('covers folded groups on the way and open headers only as an end', () => {
    const lines = selectionLines(GROUPS, entry => entry.id !== 'fruit')
    const between = (from: string, to: string): string[] => linesBetween(lines, from, to).map(entry => entry.id)
    expect(lines.map(entry => entry.id)).toEqual(['fruit', 'apple', 'pear', 'broken', 'single'])
    expect(between('single', 'pear')).toEqual(['pear', 'broken', 'single'])
    expect(between('fruit', 'apple')).toEqual(['fruit', 'apple'])
    expect(between('apple', 'gone')).toEqual([])
    const open = selectionLines([group('a', ['a1']), group('b', ['b1'])], () => false)
    expect(linesBetween(open, 'a1', 'b1').map(entry => entry.id)).toEqual(['a1', 'b1'])
  })
})

describe('selection list', () => {
  it('ticks a group without items from its one line and leaves an inert header alone', () => {
    const { onSelect, selected } = renderList()
    fireEvent.click(line('single'))
    expect(selected()).toEqual(['single'])
    expect(line('single').hasAttribute('aria-expanded')).toBe(false)
    press('ArrowLeft')
    press('ArrowRight')
    press('Enter')
    expect(selected()).toEqual([])
    onSelect.mockClear()
    expect(line('broken').hasAttribute('aria-checked')).toBe(false)
    fireEvent.click(line('broken'))
    press(' ')
    press('Enter')
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('extends a range past an inert header onto the next line', () => {
    const { selected } = renderList()
    fireEvent.click(line('pear'))
    press('ArrowDown', { shiftKey: true })
    expect(document.activeElement).toBe(line('single'))
    expect(selected()).toEqual(['pear', 'single'])
  })

  it('shows the notices above a list without a toolbar', () => {
    renderList({ children: <p>notice</p> })
    expect(screen.getByText('notice')).toBeTruthy()
    expect(screen.queryByRole('searchbox')).toBeNull()
  })

  it('narrows from the toolbar and returns to the first line', () => {
    const onNarrow = vi.fn()
    renderList({ onNarrow, toolbar: { total: 3, selected: 0, filters: [{ id: 'ripe', label: 'Ripe' }], order: 'order' } })
    fireEvent.click(screen.getByRole('button', { name: 'filter' }))
    fireEvent.click(screen.getByText('Ripe'))
    expect(onNarrow).toHaveBeenLastCalledWith({ facets: new Set(['ripe']) })
    fireEvent.click(screen.getByRole('radio', { name: /^scopeSelected/ }))
    expect(onNarrow).toHaveBeenLastCalledWith({ scope: 'selected' })
    screen.getByRole('searchbox').focus()
    press('Enter')
    expect(document.activeElement).toBe(line('apple'))
  })
})
