/**
 * Context view arrangement helpers: message-type and origin facets, time
 * order, turn grouping, and tool call/result links over one snapshot's rows.
 */
import { describe, expect, it } from 'vitest'
import type { SessionContextMessage } from '@deepseek-ai/dsh-api-session-controller/types'
import { contextRows } from '../src/client/context-content.ts'
import {
  arrangeContextRows, contextKind, contextOrigin, contextToolLinks, contextTurns, matchesContextFilter, NO_FILTER,
  toggled, turnOf,
} from '../src/client/context-filter.ts'

function message(
  seq: number, role: SessionContextMessage['role'], fields: Partial<SessionContextMessage> = {},
): SessionContextMessage {
  return { seq, event: `${role}/message`, time: seq * 10, role, sourceKind: role, content: [], ...fields }
}

const MESSAGES: SessionContextMessage[] = [
  message(0, 'system'),
  message(1, 'developer'),
  message(2, 'user'),
  message(3, 'assistant', { content: [{ type: 'tool-call', id: 'a', name: 'bash', arguments: '{}' }] }),
  message(4, 'tool', { toolCallId: 'a' }),
  message(5, 'user', { sourceKind: 'subagent-settled' }),
  message(6, 'assistant', { time: 50 }),
]
const ROWS = contextRows(MESSAGES)

describe('context arrangement', () => {
  it('names the developer role as context and keeps other roles', () => {
    expect(MESSAGES.map(item => contextKind(item.role))).toEqual(['system', 'context', 'user', 'assistant', 'tool', 'user', 'assistant'])
  })

  it('classifies origins from the source kind and the Session origin', () => {
    const of = (sourceKind: string, origin?: 'subagent' | 'side') => contextOrigin(message(1, 'user', { sourceKind }), origin)
    expect([of('user'), of('subagent-settled'), of('team-message'), of('agent-message'), of('plugin-kind', 'side')])
      .toEqual(['main', 'subagent', 'subagent', 'subagent', 'main'])
    expect([of('user', 'subagent'), of('agent-message', 'subagent'), of('subagent-settled', 'subagent')])
      .toEqual(['subagent', 'main', 'subagent'])
  })

  it('matches each facet when selected or empty', () => {
    const user = message(2, 'user')
    expect(matchesContextFilter(user, NO_FILTER, undefined)).toBe(true)
    expect(matchesContextFilter(user, { kinds: new Set(['user']), origins: new Set(['main']) }, undefined)).toBe(true)
    expect(matchesContextFilter(user, { kinds: new Set(['tool']), origins: new Set() }, undefined)).toBe(false)
    expect(matchesContextFilter(user, { kinds: new Set(), origins: new Set(['subagent']) }, undefined)).toBe(false)
  })

  it('groups each user message with the messages up to the next one', () => {
    const turns = contextTurns(ROWS)
    expect([...turns]).toEqual([[2, [3, 4]], [5, [6]]])
    expect(turnOf(turns, 4)).toBe(2)
    expect(turnOf(turns, 2)).toBeUndefined()
    expect(turnOf(turns, 0)).toBeUndefined()
  })

  it('filters, hides folded turns, and sorts by time with seq breaking ties', () => {
    const turns = contextTurns(ROWS)
    const seqs = (arrangement: Partial<Parameters<typeof arrangeContextRows>[2]>) => arrangeContextRows(ROWS, turns, {
      order: 'ascending', filter: NO_FILTER, foldedTurns: new Set(), sessionOrigin: undefined, ...arrangement,
    }).map(row => row.message.seq)
    expect(seqs({})).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(seqs({ order: 'descending' })).toEqual([6, 5, 4, 3, 2, 1, 0])
    expect(seqs({ foldedTurns: new Set([2, 99]) })).toEqual([0, 1, 2, 5, 6])
    expect(seqs({ filter: { kinds: new Set(['assistant']), origins: new Set() } })).toEqual([3, 6])
  })

  it('links each tool call id to its call and result', () => {
    const links = contextToolLinks(contextRows([
      ...MESSAGES,
      message(7, 'tool', { toolCallId: 'orphan' }),
      message(8, 'assistant', { content: [{ type: 'tool-call', id: 'a', name: 'bash', arguments: '{}' }] }),
    ]))
    expect(links.get('a')).toEqual({ call: 8, result: 4 })
    expect(links.get('orphan')).toEqual({ result: 7 })
  })

  it('toggles set members without changing the input', () => {
    const set = new Set([1])
    expect([...toggled(set, 1)]).toEqual([])
    expect([...toggled(set, 2)]).toEqual([1, 2])
    expect([...set]).toEqual([1])
  })
})
