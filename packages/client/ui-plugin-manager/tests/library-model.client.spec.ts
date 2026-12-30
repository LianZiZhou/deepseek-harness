import { describe, expect, it } from 'vitest'
import {
  callsOf, filterItems, groupByProject, groupBySource, installAddress, invertSelection, itemKey, itemSwitch, orderGroups, overrideFor,
  projectOverride, rangeOf, selectAll, selectedItems, sortItems, sourceAvatar, sourceIdentity, sourcePage, toggleItems,
  type LibraryItemKey, type UsageIndex,
} from '../src/client/library-model.ts'
import { installed, item } from './library-fixture.client.ts'

const LABELS = { unknown: 'Unknown source', bundled: 'Included with DSH' }

const anthropic = { kind: 'git', root: '/home/u/skills-repo', url: 'https://github.com/acme/skills.git' } as const

describe('library origins', () => {
  it('names repositories, packages, endpoints, executables, and folders', () => {
    expect(sourceIdentity(anthropic)).toEqual({ key: 'git:https://github.com/acme/skills.git', label: 'acme/skills', detail: 'https://github.com/acme/skills.git' })
    expect(sourceIdentity({ kind: 'git', root: '/work/tools', url: 'git@github.com:acme/tools.git' }).label).toBe('acme/tools')
    expect(sourceIdentity({ kind: 'git', root: '/work/tools' })).toEqual({ key: 'git:/work/tools', label: 'tools', detail: '/work/tools' })
    expect(sourceIdentity({ kind: 'npm', package: '@acme/mcp' })).toEqual({ key: 'npm:@acme/mcp', label: '@acme/mcp' })
    expect(sourceIdentity({ kind: 'url', url: 'https://mcp.example.com' }).label).toBe('mcp.example.com')
    expect(sourceIdentity({ kind: 'directory', path: '/home/u/.dsh/skills/pdf' })).toEqual({
      key: 'directory:/home/u/.dsh/skills', label: '.dsh/skills', detail: '/home/u/.dsh/skills',
    })
    expect(sourceIdentity({ kind: 'unknown' }).label).toBeUndefined()
  })

  it('groups items of one origin together in first-listed order and applies user names', () => {
    const items = [
      item('skill', 'a', { source: anthropic }),
      item('skill', 'b', { source: { kind: 'npm', package: 'pkg' } }),
      item('skill', 'c', { source: anthropic }),
      item('skill', 'd'),
    ]
    const groups = groupBySource(items, { 'source:npm:pkg': 'My package' }, LABELS)
    expect(groups.map(group => [group.label, group.items.map(entry => entry.name)])).toEqual([
      ['acme/skills', ['a', 'c']], ['My package', ['b']], ['Unknown source', ['d']],
    ])
    expect(groups.every(group => group.renamable)).toBe(true)
  })

  it('joins every address of one repository, keeps a name given to its remote URL, and puts what ships with DSH last', () => {
    const items = [
      item('skill', 'office', { bundled: true, source: { kind: 'npm', package: '@acme/office' } }),
      item('skill', 'shipped-too', { bundled: true, source: { kind: 'git', root: '/dsh', url: 'https://github.com/acme/dsh' } }),
      installed('a', 'github.com/acme/skills'),
      item('skill', 'b', { source: { kind: 'git', root: '/b', url: 'git@github.com:acme/skills.git', repository: 'github.com/acme/skills' } }),
    ]
    const groups = orderGroups(groupBySource(items, { 'source:git:https://github.com/acme/skills': 'Team skills' }, LABELS))
    expect(groups.map(group => [group.label, group.bundled, group.items.map(entry => entry.name)])).toEqual([
      ['Team skills', undefined, ['a', 'b']], ['Included with DSH', true, ['office', 'shipped-too']],
    ])
  })

  it('links a repository to its page and its owner\'s picture, and nothing else', () => {
    const { source } = installed('a', 'github.com/acme/skills')
    expect(sourceAvatar(source)).toBe('https://github.com/acme.png?size=96')
    expect(sourcePage(source)).toMatch(/^https:\/\/github\.com\/acme\/skills/)
    expect(sourceAvatar({ kind: 'directory', path: '/skills/a' })).toBeUndefined()
    expect(sourcePage({ kind: 'directory', path: '/skills/a' })).toBeUndefined()
  })
})

describe('arranging and counting', () => {
  const usage: UsageIndex = new Map([
    ['skill:busy', { kind: 'skill', name: 'busy', lastUsedAt: 5, hours: [1, 2], days: [4, 0, 0, 0, 0, 0, 0, 3] }],
    ['skill:latest', { kind: 'skill', name: 'latest', lastUsedAt: 9, hours: [0, 1], days: [0, 0, 0, 0, 0, 0, 0, 1] }],
  ])
  const items = [
    item('skill', 'quiet', { globalEnabled: false }), item('skill', 'latest'), item('skill', 'busy'),
  ]
  const names = (sort: Parameters<typeof sortItems>[1]) => sortItems(items, sort, { usage, window: 'week', layer: undefined }).map(entry => entry.name)

  it('adds up the calls of the chosen window', () => {
    expect((['day', 'week', 'month'] as const).map(window => callsOf(usage, 'skill:busy', window))).toEqual([3, 3, 7])
    expect(callsOf(usage, 'skill:quiet', 'month')).toBe(0)
  })

  it('orders items by name, calls, latest call, and switch', () => {
    expect(names('name')).toEqual(['busy', 'latest', 'quiet'])
    expect(names('name-desc')).toEqual(['quiet', 'latest', 'busy'])
    expect(names('calls')).toEqual(['busy', 'latest', 'quiet'])
    expect(names('recent')).toEqual(['latest', 'busy', 'quiet'])
    expect(names('enabled').at(-1)).toBe('quiet')
  })
})

describe('text the filter field installs from', () => {
  it.each(['acme/skills', 'https://github.com/acme/skills', 'git@gitlab.com:acme/skills.git', 'npx skills add acme/skills', '~/skills'])('offers %s', (text) => {
    expect(installAddress(text)).toBeDefined()
  })

  it.each(['pdf', 'fill forms', ''])('keeps "%s" a filter', (text) => {
    expect(installAddress(text)).toBeUndefined()
  })
})

describe('switches', () => {
  it('writes only what differs from all projects, and locks what the library cannot switch', () => {
    const entry = item('skill', 'pdf')
    expect(itemSwitch(entry, undefined).on).toBe(true)
    expect(overrideFor(entry, 'private', false)).toBe('off')
    expect(overrideFor({ ...entry, overrides: { private: 'off' } }, 'private', true)).toBe('inherit')
    expect(itemSwitch({ ...entry, overrides: { shared: 'off' } }, 'shared').on).toBe(false)
  })
})

describe('project groups and badges', () => {
  it('splits project-provided, overridden, and inherited items and leaves empty groups out', () => {
    const items = [
      item('skill', 'own', { scope: 'project' }),
      item('skill', 'set', { overrides: { shared: 'off' } }),
      item('skill', 'plain'),
    ]
    const labels = { provided: 'Project skills', overridden: 'Set in app', inherited: 'Following all projects' }
    expect(groupByProject(items, labels).map(group => [group.label, group.items.map(entry => entry.name)])).toEqual([
      ['Project skills', ['own']], ['Set in app', ['set']], ['Following all projects', ['plain']],
    ])
    expect(groupByProject([item('skill', 'plain')], labels).map(group => group.id)).toEqual(['project:inherited'])
  })

  it('reports the private override before the shared one', () => {
    expect(projectOverride(item('mcp', 'x', { overrides: { private: 'on', shared: 'off' } }))).toEqual({ value: 'on', layer: 'private' })
    expect(projectOverride(item('mcp', 'x', { overrides: { shared: 'off' } }))).toEqual({ value: 'off', layer: 'shared' })
    expect(projectOverride(item('mcp', 'x'))).toBeUndefined()
  })
})

describe('ranges', () => {
  it('takes every row between two rows in either direction', () => {
    const order: readonly LibraryItemKey[] = ['skill:a', 'skill:b', 'skill:c', 'skill:d']
    expect(rangeOf(order, 'skill:d', 'skill:b')).toEqual(['skill:b', 'skill:c', 'skill:d'])
    expect(rangeOf(order, undefined, 'skill:c')).toEqual(['skill:c'])
  })
})

describe('filter and selection', () => {
  const items = [
    item('skill', 'pdf-tools', { description: 'Read and fill PDF forms' }),
    item('skill', 'spreadsheet', { description: 'Edit workbooks', source: anthropic }),
    item('skill', 'slides'),
  ]

  it('matches names fuzzily and descriptions or origins as text', () => {
    expect(filterItems(items, '', LABELS).map(entry => entry.name)).toEqual(['pdf-tools', 'spreadsheet', 'slides'])
    expect(filterItems(items, 'sprd', LABELS).map(entry => entry.name)).toEqual(['spreadsheet'])
    expect(filterItems(items, 'fill pdf', LABELS).map(entry => entry.name)).toEqual(['pdf-tools'])
    expect(filterItems(items, 'acme', LABELS).map(entry => entry.name)).toEqual(['spreadsheet'])
  })

  it('selects all matching items, inverts within the filter, and keeps keys outside it', () => {
    const matching = filterItems(items, 's', LABELS)
    const outside = itemKey(item('mcp', 'github'))
    const all = selectAll([outside], matching)
    expect([...all].sort()).toEqual([outside, 'skill:pdf-tools', 'skill:slides', 'skill:spreadsheet'].sort())
    const inverted = invertSelection([outside, 'skill:slides'], items)
    expect([...inverted].sort()).toEqual([outside, 'skill:pdf-tools', 'skill:spreadsheet'].sort())
    expect(toggleItems(inverted, [items[0]!], false)).not.toContain('skill:pdf-tools')
    expect(selectedItems(items, ['skill:slides', 'skill:gone']).map(entry => entry.name)).toEqual(['slides'])
  })
})
