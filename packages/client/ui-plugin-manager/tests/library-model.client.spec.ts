import { describe, expect, it } from 'vitest'
import {
  filterItems, groupByProject, groupBySource, invertSelection, itemKey, projectOverride, selectAll, selectedItems,
  sourceIdentity, toggleItems,
} from '../src/client/library-model.ts'
import { item } from './library-fixture.client.ts'

const anthropic = { kind: 'git', root: '/home/u/skills-repo', url: 'https://github.com/acme/skills.git' } as const

describe('library origins', () => {
  it('names repositories, packages, endpoints, executables, and folders', () => {
    expect(sourceIdentity(anthropic)).toEqual({ key: 'git:https://github.com/acme/skills.git', label: 'acme/skills', detail: 'https://github.com/acme/skills.git' })
    expect(sourceIdentity({ kind: 'git', root: '/work/tools', url: 'git@github.com:acme/tools.git' }).label).toBe('acme/tools')
    expect(sourceIdentity({ kind: 'git', root: '/work/tools' })).toEqual({ key: 'git:/work/tools', label: 'tools', detail: '/work/tools' })
    expect(sourceIdentity({ kind: 'npm', package: '@acme/mcp' })).toEqual({ key: 'npm:@acme/mcp', label: '@acme/mcp' })
    expect(sourceIdentity({ kind: 'url', url: 'https://mcp.example.com' }).label).toBe('mcp.example.com')
    expect(sourceIdentity({ kind: 'directory', path: '/home/u/.dsh/skills/pdf' })).toEqual({
      key: 'directory:/home/u/.dsh/skills', label: 'skills', detail: '/home/u/.dsh/skills',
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
    const groups = groupBySource(items, { 'source:npm:pkg': 'My package' }, 'Unknown source')
    expect(groups.map(group => [group.label, group.items.map(entry => entry.name)])).toEqual([
      ['acme/skills', ['a', 'c']], ['My package', ['b']], ['Unknown source', ['d']],
    ])
    expect(groups.every(group => group.renamable)).toBe(true)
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

describe('filter and selection', () => {
  const items = [
    item('skill', 'pdf-tools', { description: 'Read and fill PDF forms' }),
    item('skill', 'spreadsheet', { description: 'Edit workbooks', source: anthropic }),
    item('skill', 'slides'),
  ]

  it('matches names fuzzily and descriptions or origins as text', () => {
    expect(filterItems(items, '', 'Unknown').map(entry => entry.name)).toEqual(['pdf-tools', 'spreadsheet', 'slides'])
    expect(filterItems(items, 'sprd', 'Unknown').map(entry => entry.name)).toEqual(['spreadsheet'])
    expect(filterItems(items, 'fill pdf', 'Unknown').map(entry => entry.name)).toEqual(['pdf-tools'])
    expect(filterItems(items, 'acme', 'Unknown').map(entry => entry.name)).toEqual(['spreadsheet'])
  })

  it('selects all matching items, inverts within the filter, and keeps keys outside it', () => {
    const matching = filterItems(items, 's', 'Unknown')
    const outside = itemKey(item('mcp', 'github'))
    const all = selectAll([outside], matching)
    expect([...all].sort()).toEqual([outside, 'skill:pdf-tools', 'skill:slides', 'skill:spreadsheet'].sort())
    const inverted = invertSelection([outside, 'skill:slides'], items)
    expect([...inverted].sort()).toEqual([outside, 'skill:pdf-tools', 'skill:spreadsheet'].sort())
    expect(toggleItems(inverted, [items[0]!], false)).not.toContain('skill:pdf-tools')
    expect(selectedItems(items, ['skill:slides', 'skill:gone']).map(entry => entry.name)).toEqual(['slides'])
  })
})
