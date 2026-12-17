/**
 * Context view arrangement helpers: message-type and origin facets, model
 * order, turn grouping, and tool call/result links over one snapshot's messages.
 */
import { describe, expect, it } from 'vitest'
import type { SessionContextMessage } from '@deepseek-ai/dsh-api-session-controller/types'
import { editSnapshot } from '../src/client/model.ts'
import {
  arrangeContextRows, contextKind, contextToolLinks, contextTurns, currentSeqs, matchesContextFilter, NO_FILTER,
  toggled, turnOf,
} from '../src/client/context-filter.ts'

function message(
  seq: number, role: SessionContextMessage['role'], fields: Partial<SessionContextMessage> = {},
): SessionContextMessage {
  return { seq, event: `${role}/message`, time: seq * 10, role, sourceKind: role, origin: 'main', content: [], ...fields }
}

// A rewritten system prompt (seq 9) sits at surface index 0 with the newest time.
const MESSAGES: SessionContextMessage[] = [
  message(9, 'system', { time: 900 }),
  message(1, 'developer'),
  message(2, 'user'),
  message(3, 'assistant', { content: [{ type: 'tool-call', id: 'a', name: 'bash', arguments: '{}' }] }),
  message(4, 'tool', { toolCallId: 'a' }),
  message(5, 'user', { sourceKind: 'subagent-settled', origin: 'subagent' }),
  message(6, 'assistant', { time: 50 }),
  message(7, 'user'),
  message(8, 'assistant'),
]
const rows = (messages: SessionContextMessage[]) => editSnapshot({ cursor: 10, messages }).messages
const ROWS = rows(MESSAGES)

describe('context arrangement', () => {
  it('names the developer role as context and keeps other roles', () => {
    expect(MESSAGES.map(item => contextKind(item.role)))
      .toEqual(['system', 'context', 'user', 'assistant', 'tool', 'user', 'assistant', 'user', 'assistant'])
  })

  it('matches each facet when selected or empty, by the Host-attributed origin', () => {
    const user = message(2, 'user')
    expect(matchesContextFilter(user, NO_FILTER)).toBe(true)
    expect(matchesContextFilter(user, { kinds: new Set(['user']), origins: new Set(['main']) })).toBe(true)
    expect(matchesContextFilter(user, { kinds: new Set(['tool']), origins: new Set() })).toBe(false)
    expect(matchesContextFilter(user, { kinds: new Set(), origins: new Set(['subagent']) })).toBe(false)
    // An Agent message from a subagent sibling carries the sender's origin, whatever its source kind.
    const relayed = message(3, 'user', { sourceKind: 'agent-message', origin: 'subagent' })
    expect(matchesContextFilter(relayed, { kinds: new Set(), origins: new Set(['subagent']) })).toBe(true)
    const { origin, ...unattributed } = relayed
    expect(origin).toBe('subagent')
    expect(matchesContextFilter(unattributed, NO_FILTER)).toBe(true)
    expect(matchesContextFilter(unattributed, { kinds: new Set(), origins: new Set(['main', 'subagent']) })).toBe(false)
  })

  it('starts turns only at human prompts, keeping user-role notices inside the current turn', () => {
    const turns = contextTurns(ROWS)
    expect([...turns]).toEqual([[2, [3, 4, 5, 6]], [7, [8]]])
    expect(turnOf(turns, 5)).toBe(2)
    expect(turnOf(turns, 2)).toBeUndefined()
    expect(turnOf(turns, 9)).toBeUndefined()
  })

  it('ends a turn at a staged insert, whose unapplied turn has no foldable head', () => {
    expect([...contextTurns(ROWS, new Set([4]))]).toEqual([[2, [3, 4]], [7, [8]]])
  })

  it('filters, hides folded turns, and keeps model order or its exact reverse regardless of time', () => {
    const turns = contextTurns(ROWS)
    const seqs = (arrangement: Partial<Parameters<typeof arrangeContextRows>[2]>) => arrangeContextRows(ROWS, turns, {
      order: 'model', filter: NO_FILTER, foldedTurns: new Set(), ...arrangement,
    }).map(row => row.seq)
    expect(seqs({})).toEqual([9, 1, 2, 3, 4, 5, 6, 7, 8])
    expect(seqs({ order: 'reversed' })).toEqual([8, 7, 6, 5, 4, 3, 2, 1, 9])
    expect(seqs({ foldedTurns: new Set([2, 99]) })).toEqual([9, 1, 2, 7, 8])
    expect(seqs({ filter: { kinds: new Set(['assistant']), origins: new Set() } })).toEqual([3, 6, 8])
    expect(seqs({ filter: { kinds: new Set(), origins: new Set(['subagent']) } })).toEqual([5])
  })

  it('drops seqs that are no longer rows and keeps a current set unchanged', () => {
    const current = new Set([1, 2])
    expect(currentSeqs(current, new Set([1, 2, 3]))).toBe(current)
    expect([...currentSeqs(new Set([1, 4]), new Set([1, 2]))]).toEqual([1])
  })

  it('links each tool call id to its call and result', () => {
    const links = contextToolLinks(rows([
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
