import { describe, expect, it } from 'vitest'
import {
  catalogBudget,
  catalogChanges,
  estimateTokens,
  omittedChangeDescriptions,
  omittedDescriptions,
  renderCatalogLines,
  renderChangeLines,
} from '../src/budget.ts'

const entry = (name: string, length: number) => ({ name, description: 'd'.repeat(length) })

describe('catalog budget', () => {
  it('takes the smaller of the window share and the ceiling, and the ceiling without a window', () => {
    expect(catalogBudget(1_000_000, 0.02, 5000)).toBe(5000)
    expect(catalogBudget(128_000, 0.02, 5000)).toBe(2560)
    expect(catalogBudget(undefined, 0.02, 5000)).toBe(5000)
  })

  it('omits nothing when every description fits exactly', () => {
    const entries = [entry('a', 10), entry('b', 10)]
    const exact = entries.reduce((sum, item) => sum + estimateTokens(`- \`${item.name}\`: ${item.description}\n`), 0)
    expect(omittedDescriptions(entries, exact, new Map())).toEqual([])
    expect(omittedDescriptions(entries, exact - 1, new Map())).not.toEqual([])
  })

  it('keeps descriptions in usage order, skipping one that does not fit, and lists every name', () => {
    const entries = [entry('big', 800), entry('small', 40), entry('used', 200)]
    const omitted = omittedDescriptions(entries, 120, new Map([['used', 3]]))
    expect(omitted).toEqual(['big'])
    const lines = renderCatalogLines(entries, new Set(omitted))
    expect(lines.slice(0, 2)).toEqual([`- \`small\`: ${'d'.repeat(40)}`, `- \`used\`: ${'d'.repeat(200)}`])
    expect(lines[2]).toMatch(/: `big`$/)
  })

  it('still lists every name when even the names exceed the budget', () => {
    const entries = [entry('a', 100), entry('b', 100)]
    expect(omittedDescriptions(entries, 1, new Map())).toEqual(['a', 'b'])
    expect(renderCatalogLines(entries, new Set(['a', 'b']))).toHaveLength(1)
  })
})

describe('catalog changes', () => {
  it('reports added, removed, and changed names and renders them', () => {
    const held = [entry('kept', 1), entry('gone', 1), { name: 'edited', description: 'old' }]
    const current = [entry('kept', 1), { name: 'edited', description: 'new' }, { name: 'fresh', description: 'hello <b>' }]
    const changes = catalogChanges(held, current)
    expect(changes).toEqual({ added: ['fresh'], removed: ['gone'], changed: ['edited'] })
    expect(renderChangeLines(changes, current, new Set(['edited']))).toEqual([
      'Added:', '- `fresh`: hello &lt;b&gt;',
      'Description changed:', '- `edited`',
      'Removed, no longer available: `gone`',
    ])
    expect(omittedChangeDescriptions(changes, current, 5000, new Map())).toEqual([])
  })
})
