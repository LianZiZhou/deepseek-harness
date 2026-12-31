import { describe, expect, it } from 'vitest'
import {
  callsOf, decidingLayer, filterItems, groupByProject, groupBySource, installAddress, invertSelection, itemKey, itemSwitch, orderGroups,
  overrideFor, rangeOf, selectAll, selectedItems, sortItems, sourceAvatar, sourceIdentity, sourcePage, toggleItems,
  type LibraryItemKey, type ProjectGroup, type ProjectScope, type UsageIndex,
} from '../src/client/library-model.ts'
import { installed, item } from './library-fixture.client.ts'

const group = (aboveProject: boolean): NonNullable<ProjectGroup> => ({ id: 'g' as NonNullable<ProjectGroup>['id'], title: 'Clients', aboveProject })
/** The private or shared layer of a project whose group ranks below or above the project; without a rank it has no group. */
const scope = (layer: ProjectScope['layer'], above?: boolean): ProjectScope => ({ layer, group: above === undefined ? undefined : group(above) })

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
  const names = (sort: Parameters<typeof sortItems>[1]) => sortItems(items, sort, { usage, window: 'week', scope: undefined }).map(entry => entry.name)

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
    expect(overrideFor(entry, scope('private'), false)).toBe('off')
    expect(overrideFor({ ...entry, overrides: { private: 'off' } }, scope('private'), true)).toBe('inherit')
    expect(itemSwitch({ ...entry, overrides: { shared: 'off' } }, scope('shared')).on).toBe(false)
  })

  it('takes the switch of a group below the project as what the project inherits', () => {
    const entry = item('skill', 'pdf', { overrides: { group: 'off' } })
    const below = scope('private', false)
    expect(itemSwitch(entry, below)).toEqual({ on: false })
    expect(overrideFor(entry, below, true)).toBe('on')
    const own = { ...entry, overrides: { group: 'off', private: 'on' } } as const
    expect(itemSwitch(own, below)).toEqual({ on: true })
    expect(overrideFor(own, below, false)).toBe('inherit')
    const shared = { ...entry, overrides: { group: 'off', shared: 'on' } } as const
    expect(itemSwitch(shared, below).on).toBe(true)
    expect(overrideFor(shared, below, false)).toBe('off')
    expect(overrideFor(shared, scope('shared', false), false)).toBe('inherit')
    expect(itemSwitch(entry, undefined)).toEqual({ on: true })
  })

  it('locks what a group above the project decides and leaves the other items to the project', () => {
    const above = scope('private', true)
    expect(itemSwitch(item('skill', 'pdf', { overrides: { group: 'off', private: 'on' } }), above)).toEqual({ on: false, locked: 'group' })
    expect(itemSwitch(item('skill', 'pdf', { overrides: { private: 'off' } }), above)).toEqual({ on: false })
    const server = item('mcp', 'github', { globalSwitch: 'mcp-manager', globalEnabled: false, overrides: { group: 'on' } })
    expect(itemSwitch(server, above)).toEqual({ on: false, locked: 'disconnected' })
  })
})

describe('project groups and badges', () => {
  it('splits project-provided, overridden, group, and inherited items and leaves empty groups out', () => {
    const items = [
      item('skill', 'own', { scope: 'project' }),
      item('skill', 'set', { overrides: { shared: 'off' } }),
      item('skill', 'grouped', { overrides: { group: 'off' } }),
      item('skill', 'both', { overrides: { group: 'off', private: 'on' } }),
      item('skill', 'plain'),
    ]
    const labels = { provided: 'Project skills', overridden: 'Set in app', group: 'Decided by group Clients', inherited: 'Following all projects' }
    const split = (above: boolean) =>
      groupByProject(items, labels, group(above)).map(entry => [entry.label, entry.items.map(({ name }) => name)])
    expect(split(false)).toEqual([
      ['Project skills', ['own']], ['Set in app', ['set', 'both']], ['Decided by group Clients', ['grouped']], ['Following all projects', ['plain']],
    ])
    expect(split(true)).toEqual([
      ['Project skills', ['own']], ['Set in app', ['set']], ['Decided by group Clients', ['grouped', 'both']], ['Following all projects', ['plain']],
    ])
    expect(groupByProject([item('skill', 'plain')], labels, undefined).map(({ id }) => id)).toEqual(['project:inherited'])
  })

  it('names the layer that decides an item', () => {
    const every = item('mcp', 'x', { overrides: { private: 'on', shared: 'off', group: 'off' } })
    expect(decidingLayer(every, group(false))).toBe('private')
    expect(decidingLayer(every, group(true))).toBe('group')
    expect(decidingLayer(item('mcp', 'x', { overrides: { shared: 'off', group: 'on' } }), group(false))).toBe('shared')
    expect(decidingLayer(item('mcp', 'x'), undefined)).toBeUndefined()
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
