import { describe, expect, it } from 'vitest'
import { createDeveloperMessage, createMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { buildForkSeed } from '@deepseek-ai/dsh-session/fork'
import { buildRewriteLog, SessionRewriteError, type SessionInsertMessage } from '@deepseek-ai/dsh-session/rewrite'
import { checkSessionLog, SESSION_FORMAT_VERSION, SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import { Session } from '@deepseek-ai/dsh-session-store'
import { Context } from '@deepseek-ai/cordis'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    'test/cites-seq': { seq: number }
    'test/step-scoped': { turn: number; step: number }
  }
}

const CALL = ToolCallId('call-1')

/** A context whose Memory `sessionData` service binds detached test data. */
const detachedContext = new Context()
new MemorySessionDataService(detachedContext)

/** A detached writable Session over an in-memory copy of `seed`, validated as Session construction validates it. */
function sessionOf(id: string, seed?: readonly SessionEvent[]): Session {
  return Session.fromData(new ArraySessionData(checkSessionLog(SessionId(id), undefined, seed, undefined, 'snapshot'), detachedContext.sessionData), { mode: 'create' })
}

/** One closed turn with a tool round trip, then a closed second step. */
function toolTurn(): Session {
  const session = sessionOf('rewrite')
  session.append('turn/start', { turn: 1 })
  session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'list files' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('assistant/message', {
    turn: 1, step: 1, stream: [], usage: { inputTokens: 3, outputTokens: 2 },
    message: createMessage({
      role: 'assistant',
      content: [{ type: 'tool-call', id: CALL, name: 'bash', arguments: '{"cmd":"ls"}' }],
      source: { kind: 'model', provider: 'mock', model: 'mock', replayState: { opaque: true } },
    }),
  }, { surfaceOp: 'append' })
  session.append('tool/call', { turn: 1, step: 1, callId: CALL, name: 'bash', arguments: '{"cmd":"ls"}' })
  session.append('tool/result', {
    turn: 1, step: 1,
    message: createMessage({ role: 'tool', toolCallId: CALL, source: { kind: 'tool', callId: CALL }, content: [{ type: 'text', text: 'a.txt' }], isError: true }),
    error: { name: 'E', code: 'E' },
  }, { surfaceOp: 'append', sourceEventSeqs: [SessionSeq(4)] })
  session.append('step/end', { turn: 1, step: 1 })
  session.append('step/start', { turn: 1, step: 2 })
  session.append('assistant/message', {
    turn: 1, step: 2, stream: [],
    message: createMessage({ role: 'assistant', content: [{ type: 'text', text: 'done' }], source: { kind: 'model', provider: 'mock', model: 'mock' } }),
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 1, step: 2 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  return session
}

function events(session: Session): readonly SessionEvent[] {
  return session.snapshotEvents()
}

function rewrite(log: readonly SessionEvent[], plan: Parameters<typeof buildRewriteLog>[2]) {
  return buildRewriteLog(log, SessionLogOffset(0), plan)
}

describe('buildRewriteLog', () => {
  it('truncates a closed log without closers and leaves it valid for restore', () => {
    const log = events(toolTurn())
    const result = rewrite(log, { throughSeq: SessionSeq(log.length - 1), edits: [] })
    expect(result.events).toEqual(log)
    expect(() => sessionOf('copy', result.events)).not.toThrow()
  })

  it('closes a mid-step cut with interrupted closers that answer the open call', () => {
    const log = events(toolTurn())
    const result = rewrite(log, { throughSeq: SessionSeq(4), edits: [] })
    expect(result.events.slice(5).map(e => e.type)).toEqual(['tool/result', 'step/end', 'turn/end'])
    expect(result.events.at(-1)).toMatchObject({ data: { reason: { kind: 'interrupted' } } })
    expect(() => sessionOf('copy', result.events)).not.toThrow()
  })

  it('replaces user content in place and keeps the message identity', () => {
    const log = events(toolTurn())
    const result = rewrite(log, { throughSeq: SessionSeq(log.length - 1), edits: [{ kind: 'replace-content', seq: SessionSeq(1), content: [{ type: 'text', text: 'list hidden files' }] }] })
    const before = log[1] as SessionEvent<'user/message'>
    expect(result.events[1]).toMatchObject({ seq: 1, data: { id: before.data.id, content: [{ type: 'text', text: 'list hidden files' }] } })
    expect(result.events).toHaveLength(log.length)
  })

  it('drops stream, usage, and replay state from an edited assistant message and syncs its tool/call', () => {
    const log = events(toolTurn())
    const result = rewrite(log, {
      throughSeq: SessionSeq(log.length - 1),
      edits: [{ kind: 'replace-content', seq: SessionSeq(3), content: [{ type: 'tool-call', id: CALL, name: 'bash', arguments: '{"cmd":"ls -a"}' }] }],
    })
    const assistant = result.events[3] as SessionEvent<'assistant/message'>
    expect(assistant.data.usage).toBeUndefined()
    expect(assistant.data.stream).toEqual([])
    expect(assistant.data.message.source).toEqual({ kind: 'model', provider: 'mock', model: 'mock' })
    expect(result.events[4]).toMatchObject({ type: 'tool/call', data: { arguments: '{"cmd":"ls -a"}' } })
  })

  it('clears failure identity when a tool result becomes a success', () => {
    const log = events(toolTurn())
    const result = rewrite(log, { throughSeq: SessionSeq(log.length - 1), edits: [{ kind: 'replace-content', seq: SessionSeq(5), content: [{ type: 'text', text: 'b.txt' }], isError: false }] })
    const toolResult = result.events[5] as SessionEvent<'tool/result'>
    expect(toolResult.data.error).toBeUndefined()
    expect(toolResult.data.message).toMatchObject({ isError: false, content: [{ type: 'text', text: 'b.txt' }] })
    expect(() => sessionOf('copy', result.events)).not.toThrow()
  })

  it('deletes and inserts messages while remapping cited seqs', () => {
    const log = events(toolTurn())
    const result = rewrite(log, {
      throughSeq: SessionSeq(log.length - 1),
      edits: [
        { kind: 'insert-user', afterSeq: SessionSeq(1), content: [{ type: 'text', text: 'also count them' }] },
        { kind: 'delete', seq: SessionSeq(8) },
      ],
    })
    expect(result.events.map(e => e.seq)).toEqual(result.events.map((_, index) => index))
    expect(result.events[2]).toMatchObject({ type: 'user/message', data: { content: [{ type: 'text', text: 'also count them' }] } })
    expect(result.events[6]).toMatchObject({ type: 'tool/result', sourceEventSeqs: [5] })
    expect(result.events.filter(e => e.type === 'assistant/message')).toHaveLength(1)
    expect(() => sessionOf('copy', result.events)).not.toThrow()
  })

  it('rejects a deletion that would orphan a tool result', () => {
    const log = events(toolTurn())
    expect(() => rewrite(log, { throughSeq: SessionSeq(log.length - 1), edits: [{ kind: 'delete', seq: SessionSeq(3) }] }))
      .toThrow(expect.objectContaining({ code: 'INVALID_RESULT' }))
  })

  it('rejects a deletion that removes a cited source event', () => {
    const session = toolTurn()
    session.append('turn/start', { turn: 2 })
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'again' }], source: { kind: 'user' } }), { surfaceOp: 'append', sourceEventSeqs: [SessionSeq(1)] })
    const log = events(session)
    expect(() => rewrite(log, { throughSeq: SessionSeq(log.length - 1), edits: [{ kind: 'delete', seq: SessionSeq(1) }] }))
      .toThrow(expect.objectContaining({ code: 'UNMAPPABLE_REFERENCE' }))
  })

  it('rejects renumbering across an event whose data may cite seqs', () => {
    const session = toolTurn()
    session.append('test/cites-seq', { seq: 1 })
    const log = events(session)
    expect(() => rewrite(log, { throughSeq: SessionSeq(log.length - 1), edits: [{ kind: 'delete', seq: SessionSeq(8) }] }))
      .toThrow(expect.objectContaining({ code: 'UNMAPPABLE_REFERENCE', seq: log.length - 1 }))
  })

  it('deletes a titled message and drops it from the title citations', () => {
    const session = toolTurn()
    const prompt = (text: string) => session.append('user/message', createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    session.append('turn/start', { turn: 2 })
    const kept = prompt('again')
    session.append('session/title', { title: 'Files', messageSeqs: [SessionSeq(1), kept.seq], source: { kind: 'fallback' } })
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    const log = events(session)
    const through = SessionSeq(log.length - 1)

    const deleted = rewrite(log, { throughSeq: through, edits: [{ kind: 'delete', seq: SessionSeq(1) }] })
    expect(deleted.events.find(event => event.type === 'session/title')).toMatchObject({ seq: 12, data: { title: 'Files', messageSeqs: [11] } })

    // The move keeps the title at its own position while the messages it cites trade places.
    const moved = rewrite(log, { throughSeq: through, edits: [{ kind: 'move', seq: kept.seq, targetSeq: SessionSeq(1), placement: 'before' }] })
    expect(moved.events.find(event => event.type === 'session/title')).toMatchObject({ seq: 13, data: { messageSeqs: [1, 2] } })

    // Only a user title may cite no message, so a title that loses all of them goes.
    const untitled = rewrite(log, { throughSeq: through, edits: [{ kind: 'delete', seq: SessionSeq(1) }, { kind: 'delete', seq: kept.seq }] })
    expect(untitled.events.some(event => event.type === 'session/title')).toBe(false)
    expect(untitled.events).toHaveLength(log.length - 3)
  })

  it('expires the delivery records that cover an edited event and keeps the earlier ones', () => {
    const session = toolTurn()
    const accept = (throughSeq: number) => session.append('session-log-deepseek/delivery-accepted', {
      sessionId: SessionId('rewrite'), sessionFormatVersion: SESSION_FORMAT_VERSION, throughSeq: SessionSeq(throughSeq),
    })
    accept(3)
    accept(10)
    const log = events(session)
    const markers = (edits: Parameters<typeof rewrite>[1]['edits']) =>
      rewrite(log, { throughSeq: SessionSeq(log.length - 1), edits }).events.slice(-2).map(event => event.data)
    const current = { sessionId: 'rewrite', sessionFormatVersion: SESSION_FORMAT_VERSION }

    expect(markers([])).toEqual([{ ...current, throughSeq: 3 }, { ...current, throughSeq: 10 }])
    expect(markers([{ kind: 'replace-content', seq: SessionSeq(8), content: [{ type: 'text', text: 'edited' }] }]))
      .toEqual([{ ...current, throughSeq: 3 }, { sessionId: 'rewrite', throughSeq: 10 }])
    expect(markers([{ kind: 'delete', seq: SessionSeq(1) }]))
      .toEqual([{ sessionId: 'rewrite', throughSeq: 3 }, { sessionId: 'rewrite', throughSeq: 10 }])
  })

  it('rejects edits outside the kept range and on non-message events', () => {
    const log = events(toolTurn())
    expect(() => rewrite(log, { throughSeq: SessionSeq(log.length), edits: [] })).toThrow(SessionRewriteError)
    expect(() => rewrite(log, { throughSeq: SessionSeq(3), edits: [{ kind: 'delete', seq: SessionSeq(5) }] }))
      .toThrow(expect.objectContaining({ code: 'INVALID_BOUNDARY' }))
    expect(() => rewrite(log, { throughSeq: SessionSeq(5), edits: [{ kind: 'replace-content', seq: SessionSeq(0), content: [] }] }))
      .toThrow(expect.objectContaining({ code: 'NOT_A_MESSAGE' }))
  })

  it('keeps an untouched inherited prefix and unseeds a log edited inside it', () => {
    const parent = events(toolTurn())
    const seed = buildForkSeed(parent, SessionSeq(parent.length - 1))
    const inherited = SessionLogOffset(parent.length)
    const kept = buildRewriteLog(seed, inherited, { throughSeq: SessionSeq(seed.length - 1), edits: [] })
    expect(kept).toMatchObject({ isSeeded: true, inheritedEventCount: inherited })

    const edited = buildRewriteLog(seed, inherited, { throughSeq: SessionSeq(seed.length - 1), edits: [{ kind: 'replace-content', seq: SessionSeq(1), content: [{ type: 'text', text: 'x' }] }] })
    expect(edited).toMatchObject({ isSeeded: false, inheritedEventCount: 0 })
    expect(edited.events.at(-1)).toMatchObject({ type: 'session/end-seed', data: {} })
    expect(() => sessionOf('copy', edited.events)).not.toThrow()
  })
})

describe('buildRewriteLog edge cases', () => {
  it('rejects an edit addressing a message deleted by an earlier edit', () => {
    const log = events(toolTurn())
    expect(() => rewrite(log, { throughSeq: SessionSeq(log.length - 1), edits: [{ kind: 'delete', seq: SessionSeq(8) }, { kind: 'delete', seq: SessionSeq(8) }] }))
      .toThrow(expect.objectContaining({ code: 'INVALID_BOUNDARY', seq: 8 }))
  })

  it('replaces system and developer message content inside the message envelope', () => {
    const session = sessionOf('system')
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('system/message', { turn: 1, step: 1, message: createMessage({
      role: 'system',
      content: [{ type: 'text', text: 'old' }, { type: 'text', text: 'more' }],
      source: { kind: 'system-prompt', complete: true, reset: true, sections: [
        { name: 'old', order: 0, state: 'active', contentIndex: 0 },
        { name: 'more', order: 1, state: 'active', contentIndex: 1 },
      ] },
    }) }, { surfaceOp: 'append' })
    session.append('developer/message', { turn: 1, step: 1, message: createMessage({ role: 'developer', content: [{ type: 'text', text: 'dev' }], source: { kind: 'user' } }) }, { surfaceOp: 'append' })
    const log = events(session)
    const result = rewrite(log, {
      throughSeq: SessionSeq(3),
      edits: [
        { kind: 'replace-content', seq: SessionSeq(2), content: [{ type: 'text', text: 'new' }] },
        { kind: 'replace-content', seq: SessionSeq(3), content: [{ type: 'text', text: 'dev2' }] },
      ],
    })
    const reopened = sessionOf('rewritten-system', result.events)
    const systemMessage = reopened.eventAt(SessionSeq(2))
    expect(systemMessage).toMatchObject({ data: { message: { content: [{ type: 'text', text: 'new' }] } } })
    if (systemMessage?.type !== 'system/message') throw new Error('Expected a system message at seq 2')
    expect(systemMessage.data.message.source).toEqual({ kind: 'system-prompt' })
    expect(result.events[3]).toMatchObject({ data: { message: { content: [{ type: 'text', text: 'dev2' }] } } })
    expect(result.events.slice(4).map(e => e.type)).toEqual(['step/end', 'turn/end'])
  })

  it('keeps failure identity on a failed tool result edited without a new flag', () => {
    const log = events(toolTurn())
    const result = rewrite(log, { throughSeq: SessionSeq(log.length - 1), edits: [{ kind: 'replace-content', seq: SessionSeq(5), content: [{ type: 'text', text: 'b' }] }] })
    expect(result.events[5]).toMatchObject({ data: { error: { code: 'E' }, message: { isError: true } } })
  })

  it('remaps a replacement surface operation across a deletion', () => {
    const session = sessionOf('replace')
    const prompt = (text: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
    session.append('turn/start', { turn: 1 })
    session.append('user/message', prompt('a'), { surfaceOp: 'append' })
    session.append('user/message', prompt('b'), { surfaceOp: 'append' })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    session.append('user/message', prompt('summary'), { surfaceOp: { op: 'replace', startSeq: SessionSeq(2), endSeq: SessionSeq(2) }, sourceEventSeqs: [SessionSeq(2)] })
    const log = events(session)
    const result = rewrite(log, { throughSeq: SessionSeq(4), edits: [{ kind: 'delete', seq: SessionSeq(1) }] })
    expect(result.events[3]).toMatchObject({ surfaceOp: { op: 'replace', startSeq: 1, endSeq: 1 }, sourceEventSeqs: [1] })
    expect(() => sessionOf('copy', result.events)).not.toThrow()
  })

  it('rejects a user message inserted between a tool call and its result', () => {
    const log = events(toolTurn())
    expect(() => rewrite(log, { throughSeq: SessionSeq(log.length - 1), edits: [{ kind: 'insert-user', afterSeq: SessionSeq(4), content: [{ type: 'text', text: 'x' }] }] }))
      .toThrow(expect.objectContaining({ code: 'INVALID_RESULT' }))
  })

  it('rejects an assistant edit that drops a tool call whose result remains', () => {
    const log = events(toolTurn())
    expect(() => rewrite(log, { throughSeq: SessionSeq(log.length - 1), edits: [{ kind: 'replace-content', seq: SessionSeq(3), content: [{ type: 'text', text: 'no tools' }] }] }))
      .toThrow(expect.objectContaining({ code: 'INVALID_RESULT', seq: 5 }))
  })

  it('rejects a deleted tool result whose call step then closes unanswered', () => {
    const log = events(toolTurn())
    expect(() => rewrite(log, { throughSeq: SessionSeq(log.length - 1), edits: [{ kind: 'delete', seq: SessionSeq(5) }] }))
      .toThrow(expect.objectContaining({ code: 'INVALID_RESULT', seq: 3 }))
  })

  it('refuses to delete boundary and system events', () => {
    const log = events(toolTurn())
    expect(() => rewrite(log, { throughSeq: SessionSeq(log.length - 1), edits: [{ kind: 'delete', seq: SessionSeq(0) }] }))
      .toThrow(expect.objectContaining({ code: 'NOT_A_MESSAGE', seq: 0 }))
  })

  it('remaps a developer message request-header reference across an insertion', () => {
    const session = sessionOf('developer')
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    session.append('step/start', { turn: 1, step: 1 })
    const headerSeq = session.append('request/header', {
      reason: 'initial', header: { config: { provider: 'test', model: 'test' }, tools: [{ name: 'search', description: 'Search', parameters: {} }] },
    }).seq
    session.append('developer/message', {
      turn: 1, step: 1, headerSeq,
      message: createDeveloperMessage({ source: { kind: 'test' }, content: [{ type: 'tool-addition', toolName: 'search' }] }),
    }, { surfaceOp: 'append' })
    const log = events(session)
    const result = rewrite(log, { throughSeq: SessionSeq(4), edits: [{ kind: 'insert-user', afterSeq: SessionSeq(1), content: [{ type: 'text', text: 'also' }] }] })
    expect(result.events[5]).toMatchObject({ type: 'developer/message', data: { headerSeq: 4 } })
    expect(() => sessionOf('copy', result.events)).not.toThrow()
  })
})

describe('buildRewriteLog moves', () => {
  /** `toolTurn` followed by a second turn holding two user messages (seqs 12 and 13). */
  function twoPromptTurn(): readonly SessionEvent[] {
    const session = toolTurn()
    session.append('turn/start', { turn: 2 })
    for (const text of ['first', 'second']) {
      session.append('user/message', createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    }
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    return events(session)
  }

  const userTexts = (log: readonly SessionEvent[]): string[] => log.flatMap(event => event.type === 'user/message'
    ? event.data.content.flatMap(block => block.type === 'text' ? [block.text] : [])
    : [])

  it('reorders user messages before or after another message and renumbers the log', () => {
    const log = twoPromptTurn()
    const before = rewrite(log, { throughSeq: SessionSeq(log.length - 1), edits: [{ kind: 'move', seq: SessionSeq(13), targetSeq: SessionSeq(12), placement: 'before' }] })
    expect(userTexts(before.events)).toEqual(['list files', 'second', 'first'])
    const after = rewrite(log, { throughSeq: SessionSeq(log.length - 1), edits: [{ kind: 'move', seq: SessionSeq(12), targetSeq: SessionSeq(13), placement: 'after' }] })
    expect(after.events).toEqual(before.events)
    expect(() => sessionOf('copy', before.events)).not.toThrow()
  })

  it('moves a user message into an earlier turn and remaps the moved tool result citation', () => {
    const log = twoPromptTurn()
    const result = rewrite(log, { throughSeq: SessionSeq(log.length - 1), edits: [{ kind: 'move', seq: SessionSeq(12), targetSeq: SessionSeq(1), placement: 'after' }] })
    expect(result.events[2]).toMatchObject({ type: 'user/message', data: { content: [{ type: 'text', text: 'first' }] } })
    expect(result.events[6]).toMatchObject({ type: 'tool/result', sourceEventSeqs: [5] })
    expect(() => sessionOf('copy', result.events)).not.toThrow()
  })

  it('reorders tool results within their step', () => {
    const first = ToolCallId('first'), second = ToolCallId('second')
    const session = sessionOf('parallel')
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('assistant/message', {
      turn: 1, step: 1, stream: [],
      message: createMessage({
        role: 'assistant',
        content: [first, second].map(id => ({ type: 'tool-call' as const, id, name: 'bash', arguments: '{}' })),
        source: { kind: 'model', provider: 'mock', model: 'mock' },
      }),
    }, { surfaceOp: 'append' })
    for (const id of [first, second]) session.append('tool/call', { turn: 1, step: 1, callId: id, name: 'bash', arguments: '{}' })
    for (const [id, call] of [[first, 4], [second, 5]] as const) {
      session.append('tool/result', {
        turn: 1, step: 1,
        message: createMessage({ role: 'tool', toolCallId: id, source: { kind: 'tool', callId: id }, content: [{ type: 'text', text: id }] }),
      }, { surfaceOp: 'append', sourceEventSeqs: [SessionSeq(call)] })
    }
    session.append('step/end', { turn: 1, step: 1 })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const log = events(session)
    const result = rewrite(log, { throughSeq: SessionSeq(log.length - 1), edits: [{ kind: 'move', seq: SessionSeq(7), targetSeq: SessionSeq(6), placement: 'before' }] })
    expect(result.events.slice(6, 8)).toMatchObject([
      { type: 'tool/result', data: { message: { toolCallId: second } }, sourceEventSeqs: [5] },
      { type: 'tool/result', data: { message: { toolCallId: first } }, sourceEventSeqs: [4] },
    ])
    expect(() => sessionOf('copy', result.events)).not.toThrow()
  })

  it('keeps assistant messages and tool results inside their own step', () => {
    const log = events(toolTurn())
    expect(() => rewrite(log, { throughSeq: SessionSeq(log.length - 1), edits: [{ kind: 'move', seq: SessionSeq(8), targetSeq: SessionSeq(5), placement: 'after' }] }))
      .toThrow(expect.objectContaining({ code: 'INVALID_RESULT', seq: 8 }))
    const crossStep = (): unknown => rewrite(log, { throughSeq: SessionSeq(log.length - 1), edits: [{ kind: 'move', seq: SessionSeq(5), targetSeq: SessionSeq(3), placement: 'before' }] })
    expect(crossStep).toThrow(expect.objectContaining({ code: 'INVALID_RESULT' }))
    expect(crossStep).toThrow('no earlier assistant message')
  })

  it('rejects moving a non-message or next to a non-message or itself', () => {
    const log = events(toolTurn())
    const move = (seq: number, targetSeq: number) => () => rewrite(log, {
      throughSeq: SessionSeq(log.length - 1), edits: [{ kind: 'move', seq: SessionSeq(seq), targetSeq: SessionSeq(targetSeq), placement: 'after' }],
    })
    expect(move(4, 1)).toThrow(expect.objectContaining({ code: 'NOT_A_MESSAGE', seq: 4 }))
    expect(move(1, 2)).toThrow(expect.objectContaining({ code: 'NOT_A_MESSAGE', seq: 2 }))
    expect(move(1, 1)).toThrow(expect.objectContaining({ code: 'NOT_A_MESSAGE', seq: 1 }))
    expect(move(1, log.length)).toThrow(expect.objectContaining({ code: 'INVALID_BOUNDARY' }))
  })
})

describe('buildRewriteLog inserts', () => {
  const position = (event: SessionEvent): string => 'turn' in event.data && 'step' in event.data ? `${event.data.turn}.${event.data.step}` : '-'
  const surface = (log: readonly SessionEvent[]): string[] => log.flatMap(event => event.type === 'user/message' || event.type === 'assistant/message' || event.type === 'tool/result'
    ? [`${event.type}:${position(event)}`]
    : [])
  const steps = (log: readonly SessionEvent[]): string[] => log.flatMap(event => event.type === 'step/start' || event.type === 'step/end'
    ? [`${event.type}:${event.data.turn}.${event.data.step}`]
    : [])

  it('renumbers past log-only tool dispatch events', () => {
    const session = toolTurn()
    const root = ToolCallId('run-code')
    const dispatch = { rootCallId: root, parentCallId: root, subCallId: ToolCallId('run-code:ptc:1'), name: 'bash', arguments: {} }
    session.append('turn/start', { turn: 2 })
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'again' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    session.append('tool/ptc-dispatch-start', dispatch)
    session.append('tool/ptc-dispatch', { ...dispatch, isError: false, content: [] })
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    const log = events(session)
    const result = rewrite(log, { throughSeq: SessionSeq(log.length - 1), edits: [{ kind: 'delete', seq: SessionSeq(1) }] })
    expect(result.events.slice(-3).map(event => [event.type, event.seq])).toEqual([
      ['tool/ptc-dispatch-start', log.length - 4], ['tool/ptc-dispatch', log.length - 3], ['turn/end', log.length - 2],
    ])
  })

  it('opens a new step for an inserted assistant message after a user message and renumbers later steps', () => {
    const log = events(toolTurn())
    const result = rewrite(log, {
      throughSeq: SessionSeq(log.length - 1),
      edits: [{ kind: 'insert', afterSeq: SessionSeq(1), message: { role: 'assistant', content: [{ type: 'text', text: 'thinking aloud' }] } }],
    })
    expect(steps(result.events)).toEqual(['step/start:1.1', 'step/end:1.1', 'step/start:1.2', 'step/end:1.2', 'step/start:1.3', 'step/end:1.3'])
    expect(result.events[3]).toMatchObject({
      type: 'assistant/message',
      data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'thinking aloud' }], source: { kind: 'model', provider: 'mock', model: 'mock' } } },
    })
    expect(surface(result.events)).toEqual(['user/message:-', 'assistant/message:1.1', 'assistant/message:1.2', 'tool/result:1.2', 'assistant/message:1.3'])
    expect(() => sessionOf('copy', result.events)).not.toThrow()
  })

  it('places an assistant message inserted after a step\'s last message in a following step, with its tool round trip', () => {
    const log = events(toolTurn())
    const call = ToolCallId('inserted-call')
    const result = rewrite(log, {
      throughSeq: SessionSeq(log.length - 1),
      edits: [{
        kind: 'insert', afterSeq: SessionSeq(5),
        message: {
          role: 'assistant',
          content: [{ type: 'tool-call', id: call, name: 'bash', arguments: '{"cmd":"pwd"}' }],
          results: [{ callId: call, content: [{ type: 'text', text: '/tmp' }] }],
        },
      }],
    })
    expect(steps(result.events)).toEqual(['step/start:1.1', 'step/end:1.1', 'step/start:1.2', 'step/end:1.2', 'step/start:1.3', 'step/end:1.3'])
    expect(result.events.slice(7, 12).map(event => event.type)).toEqual(['step/start', 'assistant/message', 'tool/call', 'tool/result', 'step/end'])
    expect(result.events[10]).toMatchObject({ data: { message: { toolCallId: call, content: [{ type: 'text', text: '/tmp' }], source: { kind: 'tool', callId: call } } } })
    expect(() => sessionOf('copy', result.events)).not.toThrow()
  })

  it('keeps the edit order of several inserts after one message', () => {
    const log = events(toolTurn())
    const result = rewrite(log, {
      throughSeq: SessionSeq(log.length - 1),
      edits: [
        { kind: 'insert', afterSeq: SessionSeq(1), message: { role: 'user', content: [{ type: 'text', text: 'one' }] } },
        { kind: 'insert-user', afterSeq: SessionSeq(1), content: [{ type: 'text', text: 'two' }] },
      ],
    })
    expect(result.events.slice(2, 4).map(event => event.type === 'user/message' ? event.data.content : null))
      .toEqual([[{ type: 'text', text: 'one' }], [{ type: 'text', text: 'two' }]])
  })

  it('inserts a tool result that answers a call whose result was deleted', () => {
    const log = events(toolTurn())
    const result = rewrite(log, {
      throughSeq: SessionSeq(log.length - 1),
      edits: [
        { kind: 'delete', seq: SessionSeq(5) },
        { kind: 'insert', afterSeq: SessionSeq(4), message: { role: 'tool', toolCallId: CALL, content: [{ type: 'text', text: 'b.txt' }], isError: false } },
      ],
    })
    expect(result.events[5]).toMatchObject({ type: 'tool/result', data: { turn: 1, step: 1, message: { toolCallId: CALL, isError: false } } })
    expect(() => sessionOf('copy', result.events)).not.toThrow()
  })

  it('rejects inserts that cannot land where they are addressed', () => {
    const log = events(toolTurn())
    const insert = (afterSeq: number, message: SessionInsertMessage) => () => rewrite(log, { throughSeq: SessionSeq(log.length - 1), edits: [{ kind: 'insert', afterSeq: SessionSeq(afterSeq), message }] })
    expect(insert(3, { role: 'assistant', content: [{ type: 'text', text: 'x' }] })).toThrow(expect.objectContaining({ code: 'INVALID_RESULT', seq: 3 }))
    expect(insert(1, { role: 'tool', toolCallId: CALL, content: [] })).toThrow(expect.objectContaining({ code: 'INVALID_RESULT', seq: 1 }))
    expect(insert(1, { role: 'assistant', content: [], results: [{ callId: CALL, content: [] }] })).toThrow(expect.objectContaining({ code: 'INVALID_RESULT' }))
    const call = ToolCallId('unanswered')
    expect(insert(5, { role: 'assistant', content: [{ type: 'tool-call', id: call, name: 'bash', arguments: '{}' }] })).toThrow(expect.objectContaining({ code: 'INVALID_RESULT' }))
  })

  it('closes an open tail step before an inserted assistant step', () => {
    const log = events(toolTurn())
    const result = rewrite(log, { throughSeq: SessionSeq(8), edits: [{ kind: 'insert', afterSeq: SessionSeq(8), message: { role: 'assistant', content: [{ type: 'text', text: 'more' }] } }] })
    expect(steps(result.events)).toEqual(['step/start:1.1', 'step/end:1.1', 'step/start:1.2', 'step/end:1.2', 'step/start:1.3', 'step/end:1.3'])
    expect(result.events.at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'interrupted' } } })
    expect(() => sessionOf('copy', result.events)).not.toThrow()
  })

  it('numbers an inserted assistant step within a later turn', () => {
    const session = toolTurn()
    session.append('turn/start', { turn: 2 })
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'again' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    const log = events(session)
    const result = rewrite(log, { throughSeq: SessionSeq(log.length - 1), edits: [{ kind: 'insert', afterSeq: SessionSeq(12), message: { role: 'assistant', content: [] } }] })
    expect(steps(result.events).slice(-2)).toEqual(['step/start:2.1', 'step/end:2.1'])
    expect(() => sessionOf('copy', result.events)).not.toThrow()
  })

  it('rejects an assistant step that would renumber an event this module cannot remap', () => {
    const session = sessionOf('steps')
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('test/step-scoped', { turn: 1, step: 1 })
    session.append('assistant/message', {
      turn: 1, step: 1, stream: [],
      message: createMessage({ role: 'assistant', content: [{ type: 'text', text: 'ok' }], source: { kind: 'model', provider: 'mock', model: 'mock' } }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 1, step: 1 })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const log = events(session)
    expect(() => rewrite(log, { throughSeq: SessionSeq(log.length - 1), edits: [{ kind: 'insert', afterSeq: SessionSeq(1), message: { role: 'assistant', content: [] } }] }))
      .toThrow(expect.objectContaining({ code: 'UNMAPPABLE_REFERENCE', seq: 3 }))
  })

  it('rejects an assistant message outside a turn or without a model to attribute', () => {
    const session = sessionOf('bare')
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'again' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const log = events(session)
    const insert = (afterSeq: number) => () => rewrite(log, { throughSeq: SessionSeq(log.length - 1), edits: [{ kind: 'insert', afterSeq: SessionSeq(afterSeq), message: { role: 'assistant', content: [] } }] })
    expect(insert(0)).toThrow(expect.objectContaining({ code: 'INVALID_RESULT', seq: 0 }))
    expect(insert(2)).toThrow(expect.objectContaining({ code: 'INVALID_RESULT', seq: 2 }))
  })

  it('attributes an inserted assistant message to the request header when no assistant message precedes it', () => {
    const session = sessionOf('header')
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('request/header', { reason: 'initial', header: { config: { provider: 'p', model: 'm' } } })
    session.append('step/end', { turn: 1, step: 1 })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const log = events(session)
    const result = rewrite(log, { throughSeq: SessionSeq(log.length - 1), edits: [{ kind: 'insert', afterSeq: SessionSeq(1), message: { role: 'assistant', content: [] } }] })
    expect(result.events[3]).toMatchObject({ type: 'assistant/message', data: { message: { source: { kind: 'model', provider: 'p', model: 'm' } } } })
  })
})

describe('buildRewriteLog system messages', () => {
  /** A turn whose first step holds the system head, a user message, an appended system note, and a reply. */
  function systemTurn(): Session {
    const session = sessionOf('system-notes')
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('system/message', { turn: 1, step: 1, message: createMessage({
      role: 'system', content: [{ type: 'text', text: 'head' }],
      source: { kind: 'system-prompt', sections: [{ name: 'head', order: 0, state: 'active', contentIndex: 0 }] },
    }) }, { surfaceOp: 'append' })
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    session.append('system/message', { turn: 1, step: 1, message: createMessage({
      role: 'system', content: [{ type: 'text', text: 'note' }], source: { kind: 'system-prompt', sections: [] },
    }) }, { surfaceOp: 'append' })
    session.append('assistant/message', {
      turn: 1, step: 1, stream: [],
      message: createMessage({ role: 'assistant', content: [{ type: 'text', text: 'ok' }], source: { kind: 'model', provider: 'mock', model: 'mock' } }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 1, step: 1 })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    return session
  }

  it('inserts a text system message that adds no system-prompt section', () => {
    const log = events(toolTurn())
    const result = rewrite(log, {
      throughSeq: SessionSeq(log.length - 1),
      edits: [
        { kind: 'insert', afterSeq: SessionSeq(8), message: { role: 'system', content: [{ type: 'text', text: 'be brief' }] } },
        { kind: 'insert', afterSeq: SessionSeq(1), message: { role: 'system', content: [{ type: 'text', text: 'first' }] } },
      ],
    })
    expect(result.events[2]).toMatchObject({ type: 'system/message', surfaceOp: 'append', data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: 'first' }] } } })
    expect(result.events[10]).toMatchObject({
      type: 'system/message', surfaceOp: 'append',
      data: { turn: 1, step: 2, message: { role: 'system', content: [{ type: 'text', text: 'be brief' }], source: { kind: 'system-prompt', sections: [] } } },
    })
    expect(() => sessionOf('copy', result.events)).not.toThrow()
  })

  it('numbers a system message inserted between steps with the latest step of its turn', () => {
    const log = events(toolTurn())
    const result = rewrite(log, {
      throughSeq: SessionSeq(log.length - 1),
      edits: [{ kind: 'insert', afterSeq: SessionSeq(6), message: { role: 'system', content: [{ type: 'text', text: 'between' }] } }],
    })
    expect(result.events[7]).toMatchObject({ type: 'system/message', data: { turn: 1, step: 1 } })
  })

  it('rejects a system message without text, with other blocks, or outside a turn', () => {
    const log = events(toolTurn())
    const insert = (afterSeq: number, message: SessionInsertMessage) => () => rewrite(log, { throughSeq: SessionSeq(log.length - 1), edits: [{ kind: 'insert', afterSeq: SessionSeq(afterSeq), message }] })
    expect(insert(1, { role: 'system', content: [] })).toThrow(expect.objectContaining({ code: 'INVALID_RESULT', seq: 1 }))
    expect(insert(1, { role: 'system', content: [{ type: 'reasoning', text: 'x' }] })).toThrow(expect.objectContaining({ code: 'INVALID_RESULT', seq: 1 }))
    expect(insert(10, { role: 'system', content: [{ type: 'text', text: 'x' }] })).toThrow(expect.objectContaining({ code: 'INVALID_RESULT', seq: 10 }))
  })

  it('deletes and moves an appended system message but keeps the system head in place', () => {
    const log = events(systemTurn())
    const edit = (op: Parameters<typeof buildRewriteLog>[2]['edits'][number]) => () => rewrite(log, { throughSeq: SessionSeq(log.length - 1), edits: [op] })
    const deleted = edit({ kind: 'delete', seq: SessionSeq(4) })()
    expect(deleted.events.filter(event => event.type === 'system/message')).toHaveLength(1)
    expect(() => sessionOf('copy', deleted.events)).not.toThrow()
    const moved = edit({ kind: 'move', seq: SessionSeq(4), targetSeq: SessionSeq(3), placement: 'before' })()
    expect(moved.events.slice(3, 5).map(event => event.type)).toEqual(['system/message', 'user/message'])
    expect(edit({ kind: 'delete', seq: SessionSeq(2) })).toThrow(expect.objectContaining({ code: 'NOT_A_MESSAGE', seq: 2 }))
    expect(edit({ kind: 'move', seq: SessionSeq(2), targetSeq: SessionSeq(3), placement: 'after' })).toThrow(expect.objectContaining({ code: 'NOT_A_MESSAGE', seq: 2 }))
  })

  it('keeps a system message that replaces a surface range in place', () => {
    const session = systemTurn()
    session.append('turn/start', { turn: 2 })
    session.append('step/start', { turn: 2, step: 1 })
    session.append('system/message', { turn: 2, step: 1, message: createMessage({
      role: 'system', content: [{ type: 'text', text: 'rebuilt' }],
      source: { kind: 'system-prompt', reset: true, sections: [{ name: 'head', order: 0, state: 'active', contentIndex: 0 }] },
    }) }, { surfaceOp: { op: 'replace', startSeq: SessionSeq(2), endSeq: SessionSeq(2) }, sourceEventSeqs: [SessionSeq(2)] })
    session.append('step/end', { turn: 2, step: 1 })
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    const log = events(session)
    expect(() => rewrite(log, { throughSeq: SessionSeq(log.length - 1), edits: [{ kind: 'delete', seq: SessionSeq(10) }] }))
      .toThrow(expect.objectContaining({ code: 'NOT_A_MESSAGE', seq: 10 }))
  })
})
