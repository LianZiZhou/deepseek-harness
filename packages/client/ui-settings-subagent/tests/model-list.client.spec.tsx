// @vitest-environment jsdom
/** The list of models agents may choose: what it shows, how it groups, and what each click and key selects. */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SubagentModelList, type SubagentModelListProps } from '../src/client/SubagentModelList.tsx'
import {
  groupModels, invertModels, selectionState, selectModels, startsFolded, type ModelListGroup,
} from '../src/client/model-list.ts'
import type { SubagentModelCandidate, SubagentModelSelectionCardState } from '../src/client/subagent-model-selection-card-controller.ts'
import { en } from '../src/client/locales.ts'

// jsdom has no layout to scroll.
beforeAll(() => { Element.prototype.scrollIntoView = vi.fn() })
afterEach(cleanup)

const t = ((key: keyof typeof en, params: Readonly<Record<string, string>> = {}) => (
  en[key].replaceAll(/\{(\w+)\}/g, (_, name: string) => params[name] ?? '')
)) as SubagentModelListProps['t']

/** One catalog row, listed unless a test says otherwise; its key is `<provider>/<model>`. */
function candidate(provider: string, model: string, rest: Partial<SubagentModelCandidate> = {}): SubagentModelCandidate {
  return {
    key: `${provider}/${model}`, provider, model, providerName: provider.toUpperCase(), modelName: model,
    available: true, reasoning: false, images: false, ...rest,
  }
}

const MODELS = [
  candidate('alpha', 'a1', { reasoning: true, vendor: 'zeta' }),
  candidate('alpha', 'a2', { images: true, vendor: 'mira' }),
  candidate('alpha', 'a3', { reasoning: true, images: true }),
  candidate('beta', 'b1', { vendor: 'mira', description: 'Writes long reports' }),
  candidate('beta', 'b2', { vendor: 'mira' }),
  candidate('beta', 'b3', { vendor: 'mira' }),
]

/** Render the list over a draft that takes every staged selection. */
function renderList(rest: Partial<SubagentModelSelectionCardState> = {}) {
  const store = createSnapshotStore<SubagentModelSelectionCardState>({
    available: true, writable: true, dirty: false, invalid: false, saving: false, failed: false,
    enabled: true, allowParentModel: true, candidates: MODELS, selectedKeys: new Set(), savedKeys: new Set(), draftGeneration: 0,
    defaultCandidates: [], defaultKey: undefined, catalogStatus: 'ready', catalogLoaded: true, catalogFailures: [],
    conflicted: false, ...rest,
  })
  const useCard = bindSnapshotSelector(store)
  const change = (next: Partial<SubagentModelSelectionCardState>): void => {
    act(() => { store.set({ ...store.getSnapshot(), ...next }) })
  }
  const selectModels = vi.fn((keys: ReadonlySet<string>) => { store.set({ ...store.getSnapshot(), selectedKeys: keys }) })
  const retryCatalog = vi.fn()
  const List = () => <SubagentModelList state={useCard(state => state)} t={t} selectModels={selectModels} retryCatalog={retryCatalog} />
  render(<List />)
  return {
    change, selectModels, retryCatalog,
    selected: () => [...store.getSnapshot().selectedKeys].map(key => key.split('/')[1]).toSorted().join(' '),
  }
}

/** The line of one model by its name, or of a group by the start of its label. */
function line(name: string): HTMLElement {
  return screen.getByRole('treeitem', { name: new RegExp(`^${name}\\b`) })
}

/** Labels of the lines on screen: a group's with its counts, a model's name alone. */
function lines(): string[] {
  return screen.queryAllByRole('treeitem').map((item) => {
    const label = item.getAttribute('aria-label')!
    return item.getAttribute('aria-level') === '1' ? label : label.split(', ')[0]!
  })
}

function key(name: string, options: object = {}): void {
  fireEvent.keyDown(document.activeElement!, { key: name, ...options })
}

const search = (query: string): void => {
  fireEvent.change(screen.getByRole('searchbox', { name: en.subagentModelListSearch }), { target: { value: query } })
}

const filterBy = (label: string): void => {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${en.subagentModelListFilter}`) }))
  fireEvent.click(within(screen.getByRole('menu')).getByText(label))
}

describe('model list selection', () => {
  it('shows the default as selected without counting it as a change', () => {
    renderList({ defaultKey: 'alpha/a1' })
    expect(line('a1').getAttribute('aria-checked')).toBe('true')
    expect(line('ALPHA').getAttribute('aria-label')).toBe('ALPHA, 1 of 3 selected')
    filterBy(en.subagentModelListChanged)
    expect(screen.getByText(en.subagentModelListNoMatch)).toBeTruthy()
  })

  it('selects everything between a click and a Shift+click, and gives models back when the range shrinks', () => {
    const { selected } = renderList({ selectedKeys: new Set(['beta/b2']) })
    fireEvent.click(line('a2'))
    fireEvent.click(line('b3'), { shiftKey: true })
    expect(selected()).toBe('a2 a3 b1 b2 b3')
    // b2 was selected before the range began, so a shorter range keeps it.
    fireEvent.click(line('a3'), { shiftKey: true })
    expect(selected()).toBe('a2 a3 b2')
    // The range turns around its first line.
    fireEvent.click(line('a1'), { shiftKey: true })
    expect(selected()).toBe('a1 a2 b2')
  })

  it('clears a range that starts from a cleared model', () => {
    const { selected } = renderList({ selectedKeys: new Set(MODELS.map(model => model.key)) })
    fireEvent.click(line('a2'))
    fireEvent.click(line('b1'), { shiftKey: true })
    expect(selected()).toBe('a1 b2 b3')
  })

  it('counts a folded group in a range as a whole', () => {
    const { selected } = renderList()
    fireEvent.click(line('BETA'))
    expect(line('BETA').getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(line('a3'))
    fireEvent.click(line('BETA'), { shiftKey: true })
    expect(selected()).toBe('a3 b1 b2 b3')
    expect(line('BETA').getAttribute('aria-checked')).toBe('true')
  })

  it('folds a group from its title and selects it from its checkbox', () => {
    const { selected, selectModels } = renderList()
    fireEvent.click(line('ALPHA'))
    expect(lines()).toEqual(['ALPHA, 0 of 3 selected', 'BETA, 0 of 3 selected', 'b1', 'b2', 'b3'])
    expect(selectModels).not.toHaveBeenCalled()
    fireEvent.click(line('ALPHA').querySelector('[data-check]')!)
    expect(selected()).toBe('a1 a2 a3')
    expect(line('ALPHA').textContent).toContain('a1, a2, a3')
    fireEvent.click(line('ALPHA').querySelector('[data-check]')!)
    expect(selected()).toBe('')
  })

  it('selects, inverts, and clears the search result only, folded groups included', () => {
    const { selected } = renderList({ selectedKeys: new Set(['alpha/a1']) })
    search('beta')
    fireEvent.click(line('BETA'))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all results (3)' }))
    expect(selected()).toBe('a1 b1 b2 b3')
    fireEvent.click(line('BETA'))
    fireEvent.click(line('b2'))
    fireEvent.click(screen.getByRole('button', { name: en.subagentModelListInvert }))
    expect(selected()).toBe('a1 b2')
    fireEvent.click(screen.getByRole('button', { name: en.subagentModelListClear }))
    expect(selected()).toBe('a1')
    expect(screen.getByRole('button', { name: en.subagentModelListClear })).toHaveProperty('disabled', true)
  })

  it('undoes one step at a time and forgets the steps of a dropped draft', () => {
    const { selected, change } = renderList()
    fireEvent.click(line('a1'))
    fireEvent.click(line('a3'), { shiftKey: true })
    fireEvent.click(line('b1'), { shiftKey: true })
    // One range is one step, however often its end moved.
    key('z', { ctrlKey: true })
    expect(selected()).toBe('a1')
    key('z', { metaKey: true })
    expect(selected()).toBe('')
    fireEvent.click(line('a1'))
    change({ selectedKeys: new Set(['beta/b3']), draftGeneration: 1 })
    key('z', { ctrlKey: true })
    expect(selected()).toBe('b3')
  })

  it('changes nothing while the page is read-only or saving, but still folds', () => {
    const { change, selectModels } = renderList({ writable: false })
    fireEvent.click(line('a1'))
    key(' ')
    key('a', { ctrlKey: true })
    change({ writable: true, saving: true })
    fireEvent.click(line('a1'), { shiftKey: true })
    expect(selectModels).not.toHaveBeenCalled()
    expect(screen.getByRole('checkbox', { name: en.subagentModelListSelectAll })).toHaveProperty('disabled', true)
    fireEvent.click(line('ALPHA'))
    expect(line('ALPHA').getAttribute('aria-expanded')).toBe('false')
  })
})

describe('model list pointer feedback', () => {
  const marked = (): string[] => screen.getAllByRole('treeitem').filter(item => item.dataset.ranged === 'true')
    .map(item => item.getAttribute('aria-label')!.split(', ')[0]!)

  it('marks what a Shift+click would reach, from the last click to the pointer', () => {
    renderList()
    fireEvent.mouseMove(line('b1'), { shiftKey: true })
    expect(marked()).toEqual([])
    fireEvent.click(line('a3'))
    fireEvent.mouseMove(line('b1'), { shiftKey: true })
    expect(marked()).toEqual(['a3', 'BETA', 'b1'])
    fireEvent.mouseMove(line('b1'))
    expect(marked()).toEqual([])
    fireEvent.mouseMove(line('b1'), { shiftKey: true })
    fireEvent.mouseLeave(screen.getByRole('tree'))
    expect(marked()).toEqual([])
  })

  it('explains the range after the first click and stops once a range was made', () => {
    renderList()
    expect(screen.queryByText(en.subagentModelListRangeHint)).toBeNull()
    fireEvent.click(line('a1'))
    expect(screen.getByText(en.subagentModelListRangeHint)).toBeTruthy()
    fireEvent.click(line('a2'), { shiftKey: true })
    fireEvent.click(line('b1'))
    expect(screen.queryByText(en.subagentModelListRangeHint)).toBeNull()
  })

  it('ignores a click between the lines', () => {
    const { selectModels } = renderList()
    fireEvent.click(screen.getByRole('tree'))
    expect(selectModels).not.toHaveBeenCalled()
  })

  it.each([['MacIntel', '⌘'], ['Win32', 'Ctrl']])('lists the keys of %s on request', (platform, command) => {
    const spy = vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform)
    try {
      renderList()
      const button = screen.getByRole('button', { name: en.subagentModelListKeys })
      const panel = document.getElementById(button.getAttribute('aria-controls')!)!
      expect(panel.hidden).toBe(true)
      fireEvent.click(button)
      expect(panel.hidden).toBe(false)
      expect(within(panel).getByText(en.subagentModelListKeyAll).nextElementSibling?.textContent).toContain(command)
    } finally { spy.mockRestore() }
  })

  it('names the default, the badge, and the capabilities of a model, and the provider of an unlisted one', () => {
    renderList({
      candidates: [
        candidate('alpha', 'a1', { modelName: 'Alpha One', images: true, badge: { text: 'New', tone: 'info' } }),
        candidate('gone', 'old', { available: false }),
      ],
      defaultKey: 'alpha/a1',
    })
    expect(line('Alpha One').getAttribute('aria-label')).toBe('Alpha One, Default, New, a1, Images')
    expect(line('old').getAttribute('aria-label')).toBe('old, GONE')
    expect(screen.getByText(en.subagentModelListStaleHint)).toBeTruthy()
  })
})

describe('model list keys', () => {
  it('walks, folds, and selects from the one tab stop', () => {
    const { selected } = renderList()
    expect(screen.getAllByRole('treeitem').filter(item => item.tabIndex === 0)).toEqual([line('ALPHA')])
    act(() => { line('ALPHA').focus() })
    key('ArrowLeft')
    expect(line('ALPHA').getAttribute('aria-expanded')).toBe('false')
    key('ArrowRight')
    key('ArrowRight')
    expect(document.activeElement).toBe(line('a1'))
    key(' ')
    key('End')
    expect(document.activeElement).toBe(line('b3'))
    key('Enter')
    expect(selected()).toBe('a1 b3')
    key('ArrowLeft')
    expect(document.activeElement).toBe(line('BETA'))
    key('Home')
    expect(document.activeElement).toBe(line('ALPHA'))
  })

  it('extends the range row by row, passes an open header, and shrinks back', () => {
    const { selected } = renderList()
    act(() => { line('ALPHA').focus() })
    for (const _ of [1, 2]) key('ArrowDown')
    key('ArrowDown', { shiftKey: true })
    expect(selected()).toBe('a2 a3')
    key('ArrowDown', { shiftKey: true })
    expect(document.activeElement).toBe(line('b1'))
    expect(selected()).toBe('a2 a3 b1')
    key('ArrowUp', { shiftKey: true })
    key('ArrowUp', { shiftKey: true })
    expect(selected()).toBe('a2')
  })

  it('selects all, again clears, and inverts', () => {
    const { selected } = renderList()
    fireEvent.click(line('a1'))
    key('a', { ctrlKey: true })
    expect(selected()).toBe('a1 a2 a3 b1 b2 b3')
    key('a', { ctrlKey: true })
    expect(selected()).toBe('')
    fireEvent.click(line('a1'))
    key('I', { ctrlKey: true, shiftKey: true })
    expect(selected()).toBe('a2 a3 b1 b2 b3')
  })

  it('finds the search with a slash and returns to the first match with the arrow', () => {
    renderList()
    fireEvent.keyDown(document.body, { key: '/' })
    const field = screen.getByRole('searchbox', { name: en.subagentModelListSearch })
    expect(document.activeElement).toBe(field)
    search('b')
    key('ArrowDown')
    expect(document.activeElement).toBe(line('b1'))
    act(() => { field.focus() })
    key('Escape')
    expect(field).toHaveProperty('value', '')
  })

  it('types a slash into a field and leaves it to a combination', () => {
    renderList()
    const field = screen.getByRole('searchbox', { name: en.subagentModelListSearch })
    fireEvent.keyDown(document.body, { key: '/', ctrlKey: true })
    expect(document.activeElement).not.toBe(field)
    const typing = document.createElement('textarea')
    document.body.append(typing)
    try {
      typing.focus()
      expect(fireEvent.keyDown(typing, { key: '/' })).toBe(true)
      expect(document.activeElement).toBe(typing)
    } finally { typing.remove() }
  })

  it('leaves the search alone while an input method composes', () => {
    renderList()
    const field = screen.getByRole('searchbox', { name: en.subagentModelListSearch })
    act(() => { field.focus() })
    key('Enter', { isComposing: true })
    expect(document.activeElement).toBe(field)
  })

  it('extends with Shift+Space, folds with Enter, and stops at the ends', () => {
    const { selected } = renderList()
    fireEvent.click(line('a1'))
    key('ArrowDown')
    key('ArrowDown')
    key(' ', { shiftKey: true })
    expect(selected()).toBe('a1 a2 a3')
    key('Home')
    key('ArrowUp')
    expect(document.activeElement).toBe(line('ALPHA'))
    key('ArrowUp', { shiftKey: true })
    expect(selected()).toBe('a1 a2 a3')
    key('Enter')
    expect(line('ALPHA').getAttribute('aria-expanded')).toBe('false')
    // A range that starts on a folded header takes the group with it.
    key('ArrowDown', { shiftKey: true })
    expect(selected()).toBe('a1 a2 a3 b1')
  })

  it('leaves other keys and combinations to the browser', () => {
    const { selected } = renderList()
    fireEvent.click(line('a1'))
    for (const options of [{ key: 'Tab' }, { key: 'c', ctrlKey: true }, { key: 'ArrowDown', altKey: true }]) {
      expect(fireEvent.keyDown(line('a1'), options)).toBe(true)
    }
    key('ArrowRight')
    expect(document.activeElement).toBe(line('a1'))
    key('z', { ctrlKey: true })
    key('z', { ctrlKey: true })
    expect(selected()).toBe('')
  })

  it('leaves the keys of a control inside a line alone', () => {
    const { selectModels, retryCatalog } = renderList({ catalogFailures: [{ id: 'relay', name: 'Relay', message: 'offline' }] })
    const retry = screen.getByRole('button', { name: 'Reload the models of Relay' })
    act(() => { retry.focus() })
    key(' ')
    fireEvent.click(retry)
    expect(retryCatalog).toHaveBeenCalledOnce()
    expect(selectModels).not.toHaveBeenCalled()
  })
})

describe('model list conditions', () => {
  it('searches names, ids, providers, vendors, and descriptions', () => {
    renderList()
    search('alpha')
    expect(lines()).toEqual(['ALPHA, 0 of 3 selected', 'a1', 'a2', 'a3'])
    search('zeta')
    expect(lines()).toEqual(['ALPHA, 0 of 1 selected', 'a1'])
    search('long reports')
    expect(lines()).toEqual(['BETA, 0 of 1 selected', 'b1'])
    search('nothing like it')
    expect(screen.getByText(en.subagentModelListNoMatch)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.subagentModelListClearConditions }))
    expect(lines()).toHaveLength(8)
  })

  it('combines filters', () => {
    renderList()
    filterBy(en.subagentModelListReasoning)
    expect(lines()).toEqual(['ALPHA, 0 of 2 selected', 'a1', 'a3'])
    filterBy(en.subagentModelListImages)
    expect(lines()).toEqual(['ALPHA, 0 of 1 selected', 'a3'])
  })

  it('keeps a cleared model under "Selected" until the conditions change', () => {
    renderList({ selectedKeys: new Set(['alpha/a1', 'beta/b1']) })
    fireEvent.click(screen.getByRole('radio', { name: /^Selected/ }))
    fireEvent.click(line('a1'))
    expect(lines()).toEqual(['ALPHA, 0 of 1 selected', 'a1', 'BETA, 1 of 1 selected', 'b1'])
    fireEvent.click(screen.getByRole('radio', { name: /^All/ }))
    fireEvent.click(screen.getByRole('radio', { name: /^Selected/ }))
    expect(lines()).toEqual(['BETA, 1 of 1 selected', 'b1'])
  })

  it('shows unsaved changes, both added and removed', () => {
    renderList({ selectedKeys: new Set(['alpha/a1', 'beta/b1']), savedKeys: new Set(['beta/b1', 'beta/b2']) })
    filterBy(en.subagentModelListChanged)
    expect(lines()).toEqual(['ALPHA, 1 of 1 selected', 'a1', 'BETA, 0 of 1 selected', 'b2'])
  })

  it('offers the whole list when nothing is selected', () => {
    renderList()
    fireEvent.click(screen.getByRole('radio', { name: /^Selected/ }))
    expect(screen.getByText(en.subagentModelListNoneSelected)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.subagentModelListShowAll }))
    expect(lines()).toHaveLength(8)
  })

  it('groups by vendor and names the provider on each row', () => {
    renderList()
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.subagentModelListGrouping) }))
    fireEvent.click(within(screen.getByRole('menu')).getByText(en['subagentModelListBy.vendor']))
    expect(lines()).toEqual([
      'mira, 0 of 4 selected', 'a2', 'b1', 'b2', 'b3', 'zeta, 0 of 1 selected', 'a1', `${en.subagentModelListUnknownVendor}, 0 of 1 selected`, 'a3',
    ])
    expect(line('a1').getAttribute('aria-label')).toBe('a1, ALPHA, Reasoning')
  })

  it('folds and opens every group at once', () => {
    renderList()
    fireEvent.click(screen.getByRole('button', { name: en.subagentModelListFoldAll }))
    expect(lines()).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: en.subagentModelListOpenAll }))
    expect(lines()).toHaveLength(8)
  })

  it('leaves out the toolbar when a glance covers the list', () => {
    renderList({ candidates: MODELS.slice(0, 4) })
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(screen.getByRole('checkbox', { name: en.subagentModelListSelectAll })).toBeTruthy()
  })
})

describe('groups of a model list', () => {
  const stale = candidate('gone', 'old', { available: false })
  const held = candidate('relay', 'kept', { available: false })
  const failure = { id: 'relay', name: 'Relay', message: 'offline' }
  const labels = { narrowed: false, unknownVendor: '?', stale: 'Stale' }
  const group = (items: readonly SubagentModelCandidate[], kind: ModelListGroup['kind'] = 'listed'): ModelListGroup => (
    { id: 'group', kind, name: 'Group', items }
  )

  it('puts failed providers first with their stored routes and unlisted routes last', () => {
    const candidates = [...MODELS, stale, held]
    const state = { candidates, catalogFailures: [failure], catalogLoaded: true }
    const shown = groupModels(candidates, state, 'provider', labels)
    expect(shown.map(({ id, items }) => [id, items.length])).toEqual([['failed:relay', 1], ['provider:alpha', 3], ['provider:beta', 3], ['stale', 1]])
    // A failed provider without a match has nothing to say about a search.
    expect(groupModels([stale], state, 'provider', { ...labels, narrowed: true }).map(({ id }) => id)).toEqual(['stale'])
    // Stored routes are not called unlisted before the first catalog arrives.
    expect(groupModels([stale], { candidates: [stale], catalogFailures: [], catalogLoaded: false }, 'provider', labels)[0]).toMatchObject({ kind: 'listed' })
  })

  it('selects unlisted routes only when nothing else is named', () => {
    const none = new Set<string>()
    expect([...selectModels(none, [...MODELS.slice(0, 1), stale], true)]).toEqual(['alpha/a1'])
    expect([...selectModels(none, [stale], true)]).toEqual(['gone/old'])
    expect([...invertModels(none, [stale])]).toEqual([])
    expect(selectionState([...MODELS.slice(0, 1), stale], new Set(['alpha/a1']))).toBe('all')
    expect(selectionState([...MODELS.slice(0, 1), stale], new Set(['gone/old']))).toBe('some')
  })

  it('starts large groups folded in a long list and every listed group in a very long one', () => {
    const large = group(Array.from({ length: 9 }, (_, at) => candidate('alpha', `m${String(at)}`)))
    expect([startsFolded(large, 20), startsFolded(large, 21), startsFolded(group(MODELS), 21)]).toEqual([false, true, false])
    expect([startsFolded(group(MODELS), 101), startsFolded(group([stale], 'stale'), 101)]).toEqual([true, false])
  })
})
