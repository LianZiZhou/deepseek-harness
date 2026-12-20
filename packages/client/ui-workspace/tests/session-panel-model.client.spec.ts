import { describe, expect, it } from 'vitest'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import {
  contentSearchScope, invertSelection, panelRows, pruneSelection, workspaceSessions, type PanelRowsInput,
} from '../src/client/session-panel/model.ts'

const sid = (id: string) => id as SessionId
const summary = (id: string, updatedAt: number, overrides: Partial<SessionSummary> = {}): SessionSummary => ({
  id: sid(id), title: id, displayTitle: id, running: false, blank: false, updatedAt, retainedBy: {}, ...overrides,
})
const untitled = (id: string, updatedAt: number, createdAt: number): SessionSummary => ({
  id: sid(id), displayTitle: id, running: false, blank: false, updatedAt, createdAt, retainedBy: {},
})
const listOf = (items: readonly SessionSummary[]): SessionListState => ({
  ids: items.map(item => item.id),
  byId: Object.fromEntries(items.map(item => [item.id, item])),
  phase: 'ready',
  projectionsBySession: {},
})

const list = listOf([
  summary('alpha', 30, { title: 'Alpha notes', createdAt: 5 }),
  summary('beta', 10, { title: 'Beta plan', createdAt: 20 }),
  untitled('gamma', 20, 1),
  summary('blank', 40, { blank: true }),
  summary('child', 50, { origin: 'subagent' }),
])
const ids = ['alpha', 'beta', 'gamma', 'blank', 'child', 'missing'].map(sid)

function input(overrides: Partial<PanelRowsInput> = {}): PanelRowsInput {
  return {
    sessionIds: ids, list, archived: new Set([sid('beta')]), filter: 'all',
    sortKey: 'updated', direction: 'desc', query: '', contentHits: [], ...overrides,
  }
}
const order = (value: PanelRowsInput): string[] => panelRows(value).map(row => row.id)

describe('Workspace Sessions page model', () => {
  it('lists the Workspace Sessions a person started, skipping blanks, subagents, and unknown ids', () => {
    expect(workspaceSessions(ids, list).map(row => row.id)).toEqual(['alpha', 'beta', 'gamma'])
  })

  it.each([
    ['unarchived', ['alpha', 'gamma']],
    ['archived', ['beta']],
    ['all', ['alpha', 'gamma', 'beta']],
  ] as const)('applies the %s filter', (filter, expected) => {
    expect(order(input({ filter }))).toEqual(expected)
  })

  it('orders by update, creation, or title in either direction', () => {
    expect(order(input({ direction: 'asc' }))).toEqual(['beta', 'gamma', 'alpha'])
    expect(order(input({ sortKey: 'created' }))).toEqual(['beta', 'alpha', 'gamma'])
    expect(order(input({ sortKey: 'created', direction: 'asc' }))).toEqual(['gamma', 'alpha', 'beta'])
    expect(order(input({ sortKey: 'title', direction: 'asc' }))).toEqual(['alpha', 'beta', 'gamma'])
    // Untitled Sessions follow titled ones in ascending order and lead in descending order.
    expect(order(input({ sortKey: 'title' }))).toEqual(['gamma', 'beta', 'alpha'])
  })

  it('uses the update time when the Host listed no creation time', () => {
    const rows = panelRows(input({ list: listOf([summary('alpha', 30)]), sessionIds: [sid('alpha')] }))
    expect(rows[0]).toMatchObject({ createdAt: 30, updatedAt: 30 })
  })

  it('matches titles and ids locally and adds content hits with their excerpt', () => {
    expect(order(input({ query: 'plan' }))).toEqual(['beta'])
    expect(order(input({ query: 'gamma' }))).toEqual(['gamma'])
    const rows = panelRows(input({
      query: 'deploy',
      contentHits: [{ sessionId: sid('alpha'), snippet: 'how to deploy' }, { sessionId: sid('alpha'), snippet: 'later hit' }],
    }))
    expect(rows.map(row => [row.id, row.snippet])).toEqual([['alpha', 'how to deploy']])
  })

  it('scopes a content search to the filtered Sessions, newest first, up to the Host maximum', () => {
    expect(contentSearchScope(input({ filter: 'all' }), 2)).toEqual(['alpha', 'gamma'])
    expect(contentSearchScope(input({ filter: 'archived' }), 10)).toEqual(['beta'])
  })

  it('drops unlisted ids from a selection and inverts within the listed rows', () => {
    const rows = panelRows(input())
    const selected = new Set([sid('alpha'), sid('gone')])
    expect([...pruneSelection(selected, rows)]).toEqual(['alpha'])
    const kept = new Set([sid('alpha')])
    expect(pruneSelection(kept, rows)).toBe(kept)
    expect([...invertSelection(kept, rows)].sort()).toEqual(['beta', 'gamma'])
  })
})
