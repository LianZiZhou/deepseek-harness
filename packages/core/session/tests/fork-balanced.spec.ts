/** Balanced fork-boundary selection over hand-built source logs. */
import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createMessage, createToolResultMessage, createUserMessage, type ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionSeq, TOOL_NOT_STARTED, TOOL_OUTCOME_UNKNOWN } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { balancedForkBoundary, buildForkSeed } from '@deepseek-ai/dsh-session/fork'

const id = (value: string): ToolCallId => brandString<ToolCallId>(value)

type Entry =
  | { readonly kind: 'turn/start' | 'turn/end' | 'step/start' | 'step/end' | 'user' }
  | { readonly kind: 'assistant'; readonly calls: readonly string[] }
  | { readonly kind: 'call' | 'result'; readonly callId: string }

/** Build one contiguous log for turn 1, step 1 from compact entries. */
function log(entries: readonly Entry[]): SessionEvent[] {
  return entries.map((entry, index): SessionEvent => {
    const seq = SessionSeq(index)
    const time = index + 1
    switch (entry.kind) {
      case 'turn/start': return { type: 'turn/start', seq, time, data: { turn: 1 } }
      case 'turn/end': return { type: 'turn/end', seq, time, data: { turn: 1, reason: { kind: 'completed' } } }
      case 'step/start': return { type: 'step/start', seq, time, data: { turn: 1, step: 1 } }
      case 'step/end': return { type: 'step/end', seq, time, data: { turn: 1, step: 1 } }
      case 'user': return {
        type: 'user/message', seq, time, surfaceOp: 'append',
        data: createUserMessage({ content: [{ type: 'text', text: 'work' }], source: { kind: 'user' } }),
      }
      case 'assistant': return {
        type: 'assistant/message', seq, time, surfaceOp: 'append',
        data: {
          stream: [], turn: 1, step: 1,
          message: createMessage({
            role: 'assistant',
            content: entry.calls.map(callId => ({ type: 'tool-call' as const, id: id(callId), name: 'read', arguments: '{}' })),
            source: { kind: 'model', provider: 'mock', model: 'mock' },
          }),
        },
      }
      case 'call': return {
        type: 'tool/call', seq, time, data: { turn: 1, step: 1, callId: id(entry.callId), name: 'read', arguments: '{}' },
      }
      case 'result': return {
        type: 'tool/result', seq, time, surfaceOp: 'append',
        data: {
          turn: 1, step: 1,
          message: createToolResultMessage({ callId: id(entry.callId), content: [{ type: 'text', text: 'ok' }], isError: false }),
        },
      }
    }
  })
}

/** Error codes of synthetic tool results the fork seed appends after its marker. */
function syntheticErrorCodes(events: readonly SessionEvent[], boundary: SessionSeq): string[] {
  return buildForkSeed(events, boundary).slice(boundary + 2)
    .flatMap(event => event.type === 'tool/result' && event.data.error !== undefined ? [event.data.error.code] : [])
}

// turn/start(0) step/start(1) user(2) assistant[a,b](3) call a(4) result a(5) call b(6) result b(7) step/end(8) turn/end(9)
const completedBatch = log([
  { kind: 'turn/start' }, { kind: 'step/start' }, { kind: 'user' },
  { kind: 'assistant', calls: ['a', 'b'] },
  { kind: 'call', callId: 'a' }, { kind: 'result', callId: 'a' },
  { kind: 'call', callId: 'b' }, { kind: 'result', callId: 'b' },
  { kind: 'step/end' }, { kind: 'turn/end' },
])

describe('balancedForkBoundary', () => {
  it('keeps a requested cut that leaves no tool request unanswered', () => {
    for (const requested of [2, 7, 8, 9]) {
      expect(balancedForkBoundary(completedBatch, SessionSeq(requested))).toBe(requested)
    }
  })

  it('extends a cut at an assistant tool-call message through the last recorded result of its batch', () => {
    const exact = SessionSeq(3)
    expect(syntheticErrorCodes(completedBatch, exact)).toEqual([TOOL_NOT_STARTED, TOOL_NOT_STARTED])

    const balanced = balancedForkBoundary(completedBatch, exact)

    expect(balanced).toBe(7)
    expect(syntheticErrorCodes(completedBatch, balanced!)).toEqual([])
    expect(buildForkSeed(completedBatch, balanced!).slice(balanced! + 1).map(event => event.type))
      .toEqual(['session/end-seed', 'step/end', 'turn/end'])
  })

  it('extends a cut at one result of a parallel batch through its sibling results', () => {
    expect(balancedForkBoundary(completedBatch, SessionSeq(5))).toBe(7)
    expect(balancedForkBoundary(completedBatch, SessionSeq(6))).toBe(7)
  })

  it('retreats before the requesting assistant message while a call is still running', () => {
    const running = log([
      { kind: 'turn/start' }, { kind: 'step/start' }, { kind: 'user' },
      { kind: 'assistant', calls: ['a', 'b'] },
      { kind: 'call', callId: 'a' }, { kind: 'result', callId: 'a' },
      { kind: 'call', callId: 'b' },
    ])
    expect(syntheticErrorCodes(running, SessionSeq(6))).toEqual([TOOL_OUTCOME_UNKNOWN])

    for (const requested of [3, 5, 6]) {
      const balanced = balancedForkBoundary(running, SessionSeq(requested))
      expect(balanced).toBe(2)
      expect(syntheticErrorCodes(running, balanced!)).toEqual([])
    }
  })

  it('does not extend through a step end that closed with a request unanswered', () => {
    const closedUnanswered = log([
      { kind: 'turn/start' }, { kind: 'step/start' }, { kind: 'user' },
      { kind: 'assistant', calls: ['a'] },
      { kind: 'step/end' },
      { kind: 'result', callId: 'a' },
    ])
    expect(balancedForkBoundary(closedUnanswered, SessionSeq(3))).toBe(2)
  })

  it('rechecks a retreat that drops a result answering an older request', () => {
    const twoRequests = log([
      { kind: 'turn/start' }, { kind: 'step/start' }, { kind: 'user' },
      { kind: 'assistant', calls: ['a'] },
      { kind: 'assistant', calls: ['b'] },
      { kind: 'result', callId: 'a' },
    ])
    expect(balancedForkBoundary(twoRequests, SessionSeq(5))).toBe(2)
  })

  it('retreats instead of extending through the synthetic results of a fork seed', () => {
    const exact = SessionSeq(3)
    const seed = buildForkSeed(completedBatch, exact)
    expect(syntheticErrorCodes(seed, exact)).toEqual([TOOL_NOT_STARTED, TOOL_NOT_STARTED])

    const balanced = balancedForkBoundary(seed, exact)

    expect(balanced).toBe(2)
    const copied = buildForkSeed(seed, balanced!).slice(0, balanced! + 1)
    expect(copied.filter(event => event.type === 'tool/result')).toEqual([])
    expect(syntheticErrorCodes(seed, balanced!)).toEqual([])
  })

  it('retreats instead of extending through a crash-recovery result', () => {
    const recovered = log([
      { kind: 'turn/start' }, { kind: 'step/start' }, { kind: 'user' },
      { kind: 'assistant', calls: ['a'] },
      { kind: 'call', callId: 'a' }, { kind: 'result', callId: 'a' },
    ])
    const result = recovered[5]!
    if (result.type !== 'tool/result') throw new Error('expected the recovery result at seq 5')
    recovered[5] = { ...result, data: { ...result.data, error: { name: 'ToolOutcomeUnknownError', code: TOOL_OUTCOME_UNKNOWN } } }

    expect(balancedForkBoundary(recovered, SessionSeq(4))).toBe(2)
  })

  it('reports no balanced cut when the unanswered request is the first event', () => {
    const [request] = log([{ kind: 'turn/start' }, { kind: 'step/start' }, { kind: 'assistant', calls: ['a'] }]).slice(2)
    expect(balancedForkBoundary([{ ...request!, seq: SessionSeq(0) }], SessionSeq(0))).toBeUndefined()
  })
})
