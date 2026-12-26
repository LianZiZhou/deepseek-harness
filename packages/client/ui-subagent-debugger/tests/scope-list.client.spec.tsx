// @vitest-environment jsdom
/** The list of groups and workspaces the debugger is active in: what it offers, how it narrows, and what a tick stores. */

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { ScopeList, type ScopeListProps } from '../src/client/ScopeList.tsx'
import {
  sameActivity, scopeActivity, scopeEntries, selectionOf, startsFolded, type ScopeGroup, type ScopeSelectionSettings,
} from '../src/client/scope-list.ts'
import { t } from './locale.client.ts'

// jsdom has no layout to scroll.
beforeAll(() => { Element.prototype.scrollIntoView = vi.fn() })
afterEach(cleanup)

const DAY = 86_400_000
const NONE: ScopeSelectionSettings = { scopeGroupIds: [], scopeWorkspaceIds: [], scopeOutsideWorkspaces: false }

const workspace = (id: string, title: string, path: string, sessionIds: readonly string[] = []) => (
  { workspaceId: id, title, path, sessionIds }
)
const WORKSPACES = [
  workspace('w1', 'Web app', '/home/u/code/web', ['s1', 's2']),
  workspace('w2', 'Server', '/home/u/code/api', ['s3']),
  workspace('w3', 'Docs', '/srv/docs'),
  workspace('w4', 'default-workspace', '/home/u/Documents/default-workspace', ['s4']),
]
const GROUPS = [
  { id: 'g1', title: 'Product', workspaceIds: ['w1', 'w2'], sessionIds: [] },
  { id: 'g2', title: 'Archive', workspaceIds: [], sessionIds: [] },
]

/** Render the list over a store that accepts every write. */
function renderList(rest: Partial<Record<keyof ScopeListProps, unknown>> = {}) {
  const now = Date.now()
  const props = {
    groups: GROUPS, workspaces: { items: WORKSPACES, phase: 'ready' }, home: '/home/u', locale: 'en', disabled: false, t,
    activity: new Map([
      ['workspace:w1', { usedAt: now - 10 * DAY, running: false }], ['workspace:w2', { usedAt: now, running: false }],
      ['workspace:w4', { usedAt: now - 3 * DAY, running: true }], ['outside', { usedAt: now - 2 * DAY, running: false }],
    ]), ...rest,
  } as never as Omit<ScopeListProps, 'value' | 'write'>
  const write = vi.fn<ScopeListProps['write']>()
  function List() {
    const [value, setValue] = useState<ScopeSelectionSettings>((rest.value as ScopeSelectionSettings | undefined) ?? NONE)
    return <ScopeList {...props} value={value} write={(next) => { write(next); setValue(next) }} />
  }
  render(<List />)
  return {
    write,
    /** The keys the last write stored, or none before the first write. */
    stored: () => [...selectionOf(write.mock.lastCall?.[0] ?? NONE)].toSorted(),
  }
}

/** The line whose accessible name starts with a title. */
const line = (name: string): HTMLElement => screen.getByRole('treeitem', { name: new RegExp(`^${name}\\b`) })
const names = (): string[] => screen.queryAllByRole('treeitem').map(item => item.getAttribute('aria-label')!.split(', ')[0]!)
const check = (name: string): void => { fireEvent.click(line(name).querySelector('[data-check]') ?? line(name)) }
const state = (name: string): string | null => line(name).getAttribute('aria-checked')
const search = (query: string): void => {
  fireEvent.change(screen.getByRole('searchbox', { name: t('scope.search') }), { target: { value: query } })
}
const choose = (button: string, entry: string): void => {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${button}`) }))
  fireEvent.click(within(screen.getByRole('menu')).getByText(entry))
}
const EVERYTHING = [
  'Product', 'Web app', 'Server', 'Archive', 'Ungrouped workspaces', 'Docs', 'Default workspace', 'Sessions outside every workspace',
]

describe('scope list selection', () => {
  it('lists groups in sidebar order, then other workspaces and the sessions outside them', () => {
    renderList()
    expect(names()).toEqual(EVERYTHING)
    expect(line('Web app').textContent).toContain('~/code/web')
    expect(line('Web app').textContent).toContain('10 days ago')
    expect(line('Server').textContent).toContain('now')
    expect(line('Default workspace').textContent).toContain(t('scope.runningNow'))
    expect(line('Archive').textContent).toContain(t('scope.emptyGroup'))
    expect(line('Archive').hasAttribute('aria-expanded')).toBe(false)
  })

  it('selects a group as a whole and keeps the others when one workspace is cleared', () => {
    const { stored } = renderList()
    check('Web app')
    expect(state('Product')).toBe('mixed')
    check('Product')
    expect(stored()).toEqual(['group:g1'])
    expect([state('Product'), state('Web app'), state('Server')]).toEqual(['true', 'true', 'true'])
    expect(line('Product').textContent).toContain(t('scope.wholeGroup'))
    check('Web app')
    expect(stored()).toEqual(['workspace:w2'])
    // Ticking every workspace one by one leaves out what the group gets later, so the group stays partly selected.
    check('Web app')
    expect(state('Product')).toBe('mixed')
    expect(line('Product').textContent).toContain('2')
    check('Product')
    check('Product')
    expect(stored()).toEqual([])
  })

  it('selects an empty group and the outside sessions from their one line', () => {
    const { stored } = renderList()
    fireEvent.click(line('Archive'))
    fireEvent.click(line('Sessions outside'))
    expect(stored()).toEqual(['group:g2', 'outside'])
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' })
    expect(stored()).toEqual(['group:g2'])
  })

  it('selects, inverts, and clears everything', () => {
    const { stored } = renderList()
    const all = screen.getByRole('checkbox', { name: t('scope.selectAll') })
    fireEvent.click(all)
    expect(stored()).toEqual(['group:g1', 'group:g2', 'outside', 'workspace:w3', 'workspace:w4'])
    expect(all).toHaveProperty('checked', true)
    check('Server')
    fireEvent.click(screen.getByRole('button', { name: t('scope.invert') }))
    expect(stored()).toEqual(['workspace:w2'])
    fireEvent.click(screen.getByRole('button', { name: t('scope.invert') }))
    expect(stored()).toEqual(['group:g2', 'outside', 'workspace:w1', 'workspace:w3', 'workspace:w4'])
    fireEvent.click(screen.getByRole('button', { name: t('scope.clear') }))
    expect(stored()).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: t('scope.invert') }))
    expect(stored()).toEqual(['group:g1', 'group:g2', 'outside', 'workspace:w3', 'workspace:w4'])
  })

  it('takes a Shift+click range over groups and undoes it', () => {
    const { stored } = renderList()
    fireEvent.click(line('Server'))
    fireEvent.click(line('Docs'), { shiftKey: true })
    expect(stored()).toEqual(['group:g2', 'workspace:w2', 'workspace:w3'])
    fireEvent.keyDown(document.activeElement!, { key: 'z', ctrlKey: true })
    expect(stored()).toEqual(['workspace:w2'])
  })

  it('writes nothing while it is disabled', () => {
    const { write } = renderList({ disabled: true })
    check('Product')
    check('Docs')
    expect(write).not.toHaveBeenCalled()
  })
})

describe('scope list conditions', () => {
  it('searches titles, groups, and paths', () => {
    const { stored } = renderList()
    search('docs')
    expect(names()).toEqual(['Ungrouped workspaces', 'Docs'])
    search('code/api')
    expect(names()).toEqual(['Product', 'Server'])
    // Only one workspace of the group is shown, so its header stands for that one.
    check('Product')
    expect(stored()).toEqual(['workspace:w2'])
    search('product')
    expect(names()).toEqual(['Product', 'Web app', 'Server'])
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all results (2)' }))
    expect(stored()).toEqual(['group:g1'])
    search('nothing like it')
    fireEvent.click(screen.getByRole('button', { name: t('scope.clearConditions') }))
    expect(names()).toEqual(EVERYTHING)
  })

  it('filters by use and by membership', () => {
    renderList()
    choose(t('scope.filter'), t('scope.recent'))
    expect(names()).toEqual(['Product', 'Server', 'Ungrouped workspaces', 'Default workspace', 'Sessions outside every workspace'])
    choose(t('scope.filter'), t('scope.running'))
    expect(names()).toEqual(['Ungrouped workspaces', 'Default workspace'])
    choose(t('scope.filter'), t('scope.running'))
    choose(t('scope.filter'), t('scope.recent'))
    choose(t('scope.filter'), t('scope.ungrouped'))
    expect(names()).toEqual(['Ungrouped workspaces', 'Docs', 'Default workspace'])
  })

  it('shows what is selected, members of a selected group included', () => {
    renderList({ value: { ...NONE, scopeGroupIds: ['g1'], scopeWorkspaceIds: ['w3'] } })
    const selected = screen.getByRole('radio', { name: /^Selected/ })
    expect(selected.textContent).toContain('3')
    fireEvent.click(selected)
    expect(names()).toEqual(['Product', 'Web app', 'Server', 'Ungrouped workspaces', 'Docs'])
    check('Docs')
    // A cleared row stays until the conditions change.
    expect(names()).toContain('Docs')
    fireEvent.click(screen.getByRole('radio', { name: /^All/ }))
    fireEvent.click(selected)
    expect(names()).not.toContain('Docs')
  })

  it('orders by the last use and by name', () => {
    renderList()
    choose(t('scope.order'), t('scope.order.recent'))
    expect(names()).toEqual([
      'Product', 'Server', 'Web app', 'Archive', 'Ungrouped workspaces', 'Default workspace', 'Docs', 'Sessions outside every workspace',
    ])
    choose(t('scope.order'), t('scope.order.name'))
    expect(names()).toEqual([
      'Archive', 'Product', 'Server', 'Web app', 'Ungrouped workspaces', 'Default workspace', 'Docs', 'Sessions outside every workspace',
    ])
  })

  it('names the selected workspaces of a folded group', () => {
    renderList({ value: { ...NONE, scopeWorkspaceIds: ['w2'] } })
    fireEvent.click(line('Product'))
    expect(line('Product').textContent).toBe('Product1 / 2Server')
  })

  it('has no headers to filter by without groups', () => {
    renderList({ groups: [] })
    expect(names()[0]).toBe(t('scope.workspaces'))
    fireEvent.click(screen.getByRole('button', { name: t('scope.filter') }))
    expect(within(screen.getByRole('menu')).queryByText(t('scope.ungrouped'))).toBeNull()
  })
})

describe('scope list entries that are gone', () => {
  const value = { ...NONE, scopeGroupIds: ['g9'], scopeWorkspaceIds: ['w9'] }

  it('keeps them removable and never adds them back in bulk', () => {
    const { stored } = renderList({ value })
    expect(names().slice(-3)).toEqual([t('scope.missing'), 'g9', 'w9'])
    fireEvent.click(line('w9'))
    expect(stored()).toEqual(['group:g9'])
    // The cleared row stays for a second thought.
    expect(state('w9')).toBe('false')
    fireEvent.click(screen.getByRole('button', { name: t('scope.invert') }))
    expect(stored()).toEqual(['group:g1', 'group:g2', 'outside', 'workspace:w3', 'workspace:w4'])
    fireEvent.click(line('w9'))
    expect(stored()).toContain('workspace:w9')
  })

  it('waits for the workspaces before calling anything gone', () => {
    renderList({ value, workspaces: { items: [], phase: 'pending' } })
    expect(screen.queryByRole('tree')).toBeNull()
    expect(screen.getByLabelText(t('loading'))).toBeTruthy()
    const entries = scopeEntries(selectionOf(value), [], { items: [], phase: 'pending' }, { defaultWorkspace: '', outside: '' })
    expect(entries.map(entry => entry.key)).toEqual(['outside'])
  })
})

describe('scope activity', () => {
  const session = (updatedAt: number, rest: object = {}) => ({ updatedAt, running: false, blank: false, ...rest })
  const list = (byId: object) => ({ ids: Object.keys(byId), byId }) as never as Parameters<typeof scopeActivity>[0]
  const workspaces = { items: WORKSPACES } as never as Parameters<typeof scopeActivity>[1]

  it('takes the last use of a workspace from its own used sessions', () => {
    const activity = scopeActivity(list({
      s1: session(61_000), s2: session(185_000, { running: true }), s3: session(9e6, { blank: true }),
      s4: session(9e6, { origin: 'subagent' }), loose: session(60_000),
    }), workspaces)
    expect([...activity]).toEqual([
      ['workspace:w1', { usedAt: 185_000, running: true }], ['outside', { usedAt: 60_000, running: false }],
    ])
  })

  it('tells summaries apart by what the list shows', () => {
    const one = scopeActivity(list({ s1: session(61_000) }), workspaces)
    expect(sameActivity(one, scopeActivity(list({ s1: session(62_000) }), workspaces))).toBe(true)
    expect(sameActivity(one, scopeActivity(list({ s1: session(62_000, { running: true }) }), workspaces))).toBe(false)
    expect(sameActivity(one, scopeActivity(list({ s3: session(61_000) }), workspaces))).toBe(false)
    expect(sameActivity(one, new Map())).toBe(false)
  })

  it('starts groups folded once the list is long', () => {
    const group = { kind: 'group' } as ScopeGroup
    expect([startsFolded(group, 24), startsFolded(group, 25), startsFolded({ ...group, kind: 'workspaces' }, 25)]).toEqual([false, true, false])
  })
})
