/**
 * Context editor model and store: block parsing, staged deletes, moves,
 * inserts, and edits, and the rewrite edits a draft produces.
 */
import { describe, expect, it } from 'vitest'
import type { SessionContextMessage } from '@deepseek-ai/dsh-api-session-controller/types'
import {
  answerableCalls, blankInsert, blocksText, callResults, canMoveTo, currentBlocks, draftEdits, draftSize, draftThrough,
  editSnapshot, EMPTY_DRAFT, insertIsComplete, insertText, isMovable, parseEditBlocks, previewOrder, previewText,
  removeInsert, restoreMessages, shiftTarget, stageBlocks, stageDelete, stageDeleteCall, stageInsert, stageMoveTo,
  stageShift, type EditDraft, type InsertDraft,
} from '../src/client/model.ts'
import { CONTEXT_EDITOR_IDLE, createContextEditorStore, editorFrozen } from '../src/client/store.ts'
import { chatEditTarget, targetMessages, targetTail } from '../src/client/chat-target.ts'
import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client'

function message(
  seq: number, role: SessionContextMessage['role'], content: SessionContextMessage['content'] = [], fields: Partial<SessionContextMessage> = {},
): SessionContextMessage {
  return { seq, event: `${role}/message`, time: seq, role, sourceKind: role, origin: 'main', content, ...fields }
}

const call = (id: string, name = 'bash') => ({ type: 'tool-call', id, name, arguments: '{}' })
const text = (value: string) => ({ type: 'text', text: value })

// system, user, assistant(two calls), two results, assistant, user
const SNAPSHOT = editSnapshot({
  cursor: 20,
  messages: [
    message(1, 'system', [text('sys')]),
    message(2, 'user', [text('hi')]),
    message(3, 'assistant', [{ type: 'reasoning', text: 'think' }, call('a'), call('b', 'read')]),
    message(4, 'tool', [text('out a')], { toolCallId: 'a' }),
    message(5, 'tool', [text('out b')], { toolCallId: 'b' }),
    message(6, 'assistant', [text('done')]),
    message(7, 'user', [text('next')]),
  ],
})

describe('context editor model', () => {
  it('parses known blocks and keeps unknown ones by position', () => {
    expect(parseEditBlocks('plain')).toEqual([{ kind: 'other', index: 0, type: 'content', value: 'plain' }])
    expect(parseEditBlocks([text('a'), 1, { type: 'image' }, { type: 'tool-call', id: 'x' }, { text: 'no type' }])).toEqual([
      { kind: 'text', index: 0, text: 'a' },
      { kind: 'other', index: 1, type: 'unknown', value: 1 },
      { kind: 'other', index: 2, type: 'image', value: { type: 'image' } },
      { kind: 'other', index: 3, type: 'tool-call', value: { type: 'tool-call', id: 'x' } },
      { kind: 'other', index: 4, type: 'unknown', value: { text: 'no type' } },
    ])
    expect(SNAPSHOT.callOwner).toEqual({ a: 3, b: 3 })
    expect(SNAPSHOT.callResult).toEqual({ a: 4, b: 5 })
    expect(blocksText(parseEditBlocks([text('a'), { type: 'image' }, call('c')]))).toBe('a\n[image]\nbash({})')
  })

  it('stages deletes of messages with or without their tool results, skipping the system prompt', () => {
    expect(stageDelete(SNAPSHOT, EMPTY_DRAFT, [1, 3], false).deleted).toEqual([3])
    expect(stageDelete(SNAPSHOT, EMPTY_DRAFT, [3], true).deleted).toEqual([3, 4, 5])
    expect(stageDelete(SNAPSHOT, EMPTY_DRAFT, [99], true).deleted).toEqual([])
    const withA = stageDelete(SNAPSHOT, EMPTY_DRAFT, [4], false)
    expect(callResults(SNAPSHOT, withA, [3])).toEqual([5])
    expect(callResults(SNAPSHOT, EMPTY_DRAFT, [3, 4])).toEqual([5])
    expect(isMovable(SNAPSHOT, SNAPSHOT.bySeq[1]!)).toBe(false)
  })

  it('lets later system messages move and delete while the system prompt stays', () => {
    const snapshot = editSnapshot({
      cursor: 9,
      messages: [message(1, 'system', [text('sys')]), message(2, 'user', [text('hi')]), message(3, 'system', [text('note')])],
    })
    expect(snapshot.systemHead).toBe(1)
    expect(isMovable(snapshot, snapshot.bySeq[3]!)).toBe(true)
    expect(stageDelete(snapshot, EMPTY_DRAFT, [1, 3], false).deleted).toEqual([3])
    expect(canMoveTo(snapshot, EMPTY_DRAFT, [3], 2)).toBe(true)
    expect(canMoveTo(snapshot, EMPTY_DRAFT, [3], 1)).toBe(false)
    expect(editSnapshot({ cursor: 1, messages: [message(1, 'user', [text('hi')])] }).systemHead).toBeUndefined()
  })

  it('stages deleting one call, removing its owner once empty', () => {
    const one = stageDeleteCall(SNAPSHOT, EMPTY_DRAFT, 'a', true)
    expect(one.deleted).toEqual([4])
    expect(currentBlocks(SNAPSHOT, one, 3).map(block => block.kind)).toEqual(['reasoning', 'tool-call'])
    const onlyCall = editSnapshot({ cursor: 3, messages: [message(1, 'assistant', [call('z')]), message(2, 'tool', [], { toolCallId: 'z' })] })
    expect(stageDeleteCall(onlyCall, EMPTY_DRAFT, 'z', false).deleted).toEqual([1])
    expect(stageDeleteCall(onlyCall, EMPTY_DRAFT, 'z', true).deleted).toEqual([1, 2])
    expect(stageDeleteCall(SNAPSHOT, EMPTY_DRAFT, 'missing', true)).toBe(EMPTY_DRAFT)
  })

  it('stages moves only where the Host keeps step-bound messages together', () => {
    expect(canMoveTo(SNAPSHOT, EMPTY_DRAFT, [7], 2)).toBe(true)
    expect(canMoveTo(SNAPSHOT, EMPTY_DRAFT, [5], 4)).toBe(true)
    expect(canMoveTo(SNAPSHOT, EMPTY_DRAFT, [6], 2)).toBe(false)
    expect(canMoveTo(SNAPSHOT, EMPTY_DRAFT, [2], 1)).toBe(false)
    expect(canMoveTo(SNAPSHOT, EMPTY_DRAFT, [2], 2)).toBe(false)
    expect(canMoveTo(SNAPSHOT, EMPTY_DRAFT, [1], 2)).toBe(false)
    expect(canMoveTo(SNAPSHOT, { ...EMPTY_DRAFT, deleted: [2] }, [7], 2)).toBe(false)
    const moved = stageMoveTo(SNAPSHOT, EMPTY_DRAFT, [7, 6], 4, 'before')
    expect(moved).toBe(EMPTY_DRAFT)
    const users = stageMoveTo(SNAPSHOT, EMPTY_DRAFT, [7, 2], 6, 'after')
    expect(users.moved).toEqual([{ seq: 2, targetSeq: 6, placement: 'after' }, { seq: 7, targetSeq: 2, placement: 'after' }])
    expect(previewOrder(SNAPSHOT, users)).toEqual([1, 3, 4, 5, 6, 2, 7])
    expect(stageMoveTo(SNAPSHOT, EMPTY_DRAFT, [], 2, 'after')).toBe(EMPTY_DRAFT)
    expect(previewOrder(SNAPSHOT, { ...EMPTY_DRAFT, moved: [{ seq: 99, targetSeq: 2, placement: 'after' }] })).toEqual([1, 2, 3, 4, 5, 6, 7])
  })

  it('shifts past the nearest movable, undeleted message', () => {
    expect(shiftTarget(SNAPSHOT, EMPTY_DRAFT, [5], -1)).toBe(4)
    expect(shiftTarget(SNAPSHOT, EMPTY_DRAFT, [2], -1)).toBeUndefined()
    expect(shiftTarget(SNAPSHOT, EMPTY_DRAFT, [], 1)).toBeUndefined()
    expect(shiftTarget(SNAPSHOT, { ...EMPTY_DRAFT, deleted: [5] }, [4], 1)).toBe(6)
    expect(stageShift(SNAPSHOT, EMPTY_DRAFT, [4], 1).moved).toEqual([{ seq: 4, targetSeq: 5, placement: 'after' }])
    expect(stageShift(SNAPSHOT, EMPTY_DRAFT, [7], 1)).toBe(EMPTY_DRAFT)
    expect(stageShift(SNAPSHOT, EMPTY_DRAFT, [7], -1).moved).toEqual([{ seq: 7, targetSeq: 6, placement: 'before' }])
  })

  it('stages edits, inserts, and restores, and counts them', () => {
    const same = stageBlocks(SNAPSHOT, EMPTY_DRAFT, 2, SNAPSHOT.bySeq[2]!.blocks)
    expect(same).toBe(EMPTY_DRAFT)
    let draft = stageBlocks(SNAPSHOT, EMPTY_DRAFT, 2, [{ kind: 'text', index: 0, text: 'hello' }])
    draft = stageInsert(draft, 2, { kind: 'user', text: 'added' })
    draft = stageInsert(draft, 6, { kind: 'assistant', text: 'a', reasoning: '' })
    draft = stageDelete(SNAPSHOT, draft, [7], false)
    draft = stageMoveTo(SNAPSHOT, draft, [5], 4, 'before')
    expect(draft.inserted.map(insert => insert.key)).toEqual([1, 2])
    expect(draftSize(draft)).toBe(5)
    expect(removeInsert(draft, 1).inserted.map(insert => insert.key)).toEqual([2])
    const restored = restoreMessages(draft, [2, 4])
    expect(restored.replaced).toEqual({})
    expect(restored.moved).toEqual([])
    expect(restored.deleted).toEqual([7])
    const through = draftThrough(draft, 5)
    expect(through.deleted).toEqual([])
    expect(through.inserted.map(insert => insert.afterSeq)).toEqual([2])
    expect(Object.keys(through.replaced)).toEqual(['2'])
    expect(through.moved).toHaveLength(1)
  })

  it('turns a draft into replace, insert, move, then delete edits', () => {
    const draft: EditDraft = {
      replaced: {
        3: [{ kind: 'reasoning', index: 0, text: 'r' }, { kind: 'tool-call', index: 1, id: 'a', name: 'bash', arguments: '{}' }, { kind: 'other', index: 2, type: 'image', value: null }],
        7: [{ kind: 'text', index: 0, text: 'gone' }],
      },
      deleted: [7],
      moved: [{ seq: 5, targetSeq: 4, placement: 'before' }, { seq: 2, targetSeq: 7, placement: 'after' }],
      inserted: [
        { key: 1, afterSeq: 2, message: { kind: 'user', text: 'u' } },
        { key: 6, afterSeq: 2, message: { kind: 'system', text: 's' } },
        { key: 2, afterSeq: 2, message: { kind: 'assistant', text: '', reasoning: 'why' } },
        { key: 3, afterSeq: 2, message: { kind: 'assistant', text: 'say', reasoning: '' } },
        { key: 4, afterSeq: 3, message: { kind: 'tool-call', id: 'c1', name: 'ls', arguments: '{}', result: 'r', isError: true } },
        { key: 5, afterSeq: 3, message: { kind: 'tool-result', toolCallId: 'a', text: 't', isError: false } },
      ],
    }
    expect(draftEdits(draft)).toEqual([
      { kind: 'replace-content', seq: 3, content: [{ type: 'reasoning', text: 'r' }, { type: 'tool-call', id: 'a', name: 'bash', arguments: '{}' }, { type: 'keep', index: 2 }] },
      { kind: 'insert', afterSeq: 2, message: { role: 'user', content: [{ type: 'text', text: 'u' }] } },
      { kind: 'insert', afterSeq: 2, message: { role: 'system', content: [{ type: 'text', text: 's' }] } },
      { kind: 'insert', afterSeq: 2, message: { role: 'assistant', content: [{ type: 'reasoning', text: 'why' }] } },
      { kind: 'insert', afterSeq: 2, message: { role: 'assistant', content: [{ type: 'text', text: 'say' }] } },
      {
        kind: 'insert', afterSeq: 3,
        message: {
          role: 'assistant', content: [{ type: 'tool-call', id: 'c1', name: 'ls', arguments: '{}' }],
          results: [{ callId: 'c1', content: [{ type: 'text', text: 'r' }], isError: true }],
        },
      },
      { kind: 'insert', afterSeq: 3, message: { role: 'tool', toolCallId: 'a', content: [{ type: 'text', text: 't' }], isError: false } },
      { kind: 'move', seq: 5, targetSeq: 4, placement: 'before' },
      { kind: 'delete', seq: 7 },
    ])
  })

  it('creates blank inserts, checks completeness, and previews them', () => {
    const inserts: InsertDraft[] = (['user', 'assistant', 'tool-call', 'tool-result', 'system'] as const).map(kind => blankInsert(kind))
    expect(inserts.map(insertIsComplete)).toEqual([false, false, false, false, false])
    expect(inserts[4]).toEqual({ kind: 'system', text: '' })
    const callInsert = inserts[2]!
    expect(callInsert.kind === 'tool-call' && callInsert.id.startsWith('call_edit_')).toBe(true)
    expect(blankInsert('tool-result', 'a')).toEqual({ kind: 'tool-result', toolCallId: 'a', text: '', isError: false })
    expect(insertIsComplete({ kind: 'user', text: 'x' })).toBe(true)
    expect(insertIsComplete({ kind: 'system', text: 'x' })).toBe(true)
    expect(insertIsComplete({ kind: 'assistant', text: '', reasoning: 'r' })).toBe(true)
    expect(insertIsComplete({ kind: 'tool-call', id: 'i', name: 'n', arguments: '', result: '', isError: false })).toBe(true)
    expect(insertIsComplete({ kind: 'tool-result', toolCallId: 'a', text: '', isError: false })).toBe(true)
    expect(insertText({ kind: 'user', text: 'x' })).toBe('x')
    expect(insertText({ kind: 'system', text: 's' })).toBe('s')
    expect(insertText({ kind: 'assistant', text: 't', reasoning: 'r' })).toBe('r\nt')
    expect(insertText({ kind: 'tool-call', id: 'i', name: 'n', arguments: '{}', result: 'ok', isError: false })).toBe('n({})\n→ ok')
    expect(insertText({ kind: 'tool-result', toolCallId: 'a', text: 'res', isError: false })).toBe('res')
  })

  it('lists unanswered calls first', () => {
    expect(answerableCalls(SNAPSHOT, EMPTY_DRAFT)).toEqual([
      { id: 'a', name: 'bash', open: false }, { id: 'b', name: 'read', open: false },
    ])
    expect(answerableCalls(SNAPSHOT, { ...EMPTY_DRAFT, deleted: [5] })).toEqual([
      { id: 'b', name: 'read', open: true }, { id: 'a', name: 'bash', open: false },
    ])
  })

  it('collapses long text only', () => {
    expect(previewText('short')).toBeUndefined()
    expect(previewText(Array.from({ length: 20 }, (_, index) => `line ${index}`).join('\n'))).toMatch(/^line 0\n[\s\S]*line 11…$/)
    expect(previewText('x'.repeat(1300))).toBe(`${'x'.repeat(1200)}…`)
  })
})

describe('chat edit targets', () => {
  const node = (value: object) => value as ChatNode
  it('resolves rows to messages or calls', () => {
    expect(chatEditTarget(node({ kind: 'user', data: { seq: 2 } }), SNAPSHOT)).toEqual({ kind: 'message', message: SNAPSHOT.bySeq[2] })
    expect(chatEditTarget(node({ kind: 'steering', data: { seq: 99 } }), SNAPSHOT)).toBeUndefined()
    expect(chatEditTarget(node({ kind: 'context', data: {} }), SNAPSHOT)).toBeUndefined()
    expect(chatEditTarget(node({ kind: 'assistant-step', data: { finalNode: { seq: 6 } } }), SNAPSHOT)?.kind).toBe('message')
    expect(chatEditTarget(node({ kind: 'assistant-step', data: {} }), SNAPSHOT)).toBeUndefined()
    const target = chatEditTarget(node({ kind: 'tool-call', data: { root: { callId: 'a' } } }), SNAPSHOT)
    expect(target).toEqual({ kind: 'call', callId: 'a', owner: SNAPSHOT.bySeq[3], result: SNAPSHOT.bySeq[4] })
    expect(targetMessages(target!).map(item => item.seq)).toEqual([3, 4])
    expect(targetTail(target!)).toBe(4)
    expect(chatEditTarget(node({ kind: 'tool-call', data: { root: { callId: 'missing' } } }), SNAPSHOT)).toBeUndefined()
    const unanswered = editSnapshot({ cursor: 2, messages: [message(1, 'assistant', [call('q')])] })
    const open = chatEditTarget(node({ kind: 'tool-call', data: { root: { callId: 'q' } } }), unanswered)
    expect(open && targetMessages(open).map(item => item.seq)).toEqual([1])
    expect(chatEditTarget(node({ kind: 'notice', data: {} }), SNAPSHOT)).toBeUndefined()
  })
})

describe('context editor store', () => {
  function bound() {
    const handle = createContextEditorStore()
    const store = handle.create()
    return { state: () => store.getSnapshot(), actions: store.actions }
  }

  it('freezes while anything addresses the snapshot', () => {
    expect(editorFrozen(CONTEXT_EDITOR_IDLE)).toBe(false)
    expect(editorFrozen({ ...CONTEXT_EDITOR_IDLE, busy: true })).toBe(true)
    expect(editorFrozen({ ...CONTEXT_EDITOR_IDLE, selected: [2] })).toBe(true)
    expect(editorFrozen({ ...CONTEXT_EDITOR_IDLE, draft: { ...EMPTY_DRAFT, replaced: { 2: [] } } })).toBe(true)
    expect(editorFrozen({ ...CONTEXT_EDITOR_IDLE, draft: { ...EMPTY_DRAFT, moved: [{ seq: 2, targetSeq: 7, placement: 'after' }] } })).toBe(true)
    expect(editorFrozen({ ...CONTEXT_EDITOR_IDLE, draft: { ...EMPTY_DRAFT, inserted: [{ key: 1, afterSeq: 2, message: { kind: 'user', text: '' } }] } })).toBe(true)
  })

  it('stages nothing before a snapshot and drops everything when edit mode ends', () => {
    const { state, actions } = bound()
    actions.deleteMessages([2], false)
    actions.openEditor('k', [2])
    expect(state().draft).toBe(EMPTY_DRAFT)
    expect(state().editor).toBeNull()
    actions.setEnabled(true)
    actions.setSnapshot(null, 'boom')
    expect(state().error).toBe('boom')
    actions.setSnapshot(SNAPSHOT, null)
    actions.select([2, 7])
    actions.toggleSelected(7)
    actions.toggleSelected(3)
    expect(state().selected).toEqual([2, 3])
    actions.setSnapshot(editSnapshot({ cursor: 21, messages: [message(2, 'user')] }), null)
    expect(state().selected).toEqual([2])
    actions.setSnapshot(SNAPSHOT, null)
    actions.deleteMessages([3], true)
    expect(state().draft.deleted).toEqual([3, 4, 5])
    expect(state().selected).toEqual([])
    actions.setConfirm({ kind: 'apply' })
    actions.setEnabled(false)
    expect(state()).toMatchObject({ enabled: false, draft: EMPTY_DRAFT, confirm: null, error: null })
  })

  it('edits, inserts, moves, restores, and settles a rewrite', () => {
    const { state, actions } = bound()
    actions.setSnapshot(SNAPSHOT, null)
    actions.changeEditor(2, [])
    actions.openEditor('row', [2, 99])
    expect(state().editor?.messages.map(item => item.seq)).toEqual([2])
    actions.changeEditor(2, [{ kind: 'text', index: 0, text: 'changed' }])
    actions.stageEditor()
    expect(state().draft.replaced[2]).toEqual([{ kind: 'text', index: 0, text: 'changed' }])
    actions.openEditor('row', [6])
    actions.closeEditor()
    expect(state().editor).toBeNull()
    actions.changeInsert({ kind: 'user', text: 'ignored' })
    actions.stageInsert()
    actions.startInsert('row', 2, { kind: 'user', text: '' })
    actions.changeInsert({ kind: 'user', text: 'new' })
    actions.stageInsert()
    expect(state().draft.inserted).toEqual([{ key: 1, afterSeq: 2, message: { kind: 'user', text: 'new' } }])
    actions.startInsert('row', 2, { kind: 'user', text: '' })
    actions.cancelInsert()
    expect(state().inserting).toBeNull()
    actions.removeInsert(1)
    actions.deleteCall('b', false)
    actions.moveTo([7], 2, 'after')
    actions.shift([5], -1)
    expect(state().draft.moved).toHaveLength(2)
    actions.restore([7, 5])
    expect(state().draft.moved).toEqual([])
    actions.startApply()
    actions.settleApply('refused')
    expect(state()).toMatchObject({ busy: false, error: 'refused' })
    expect(state().draft.replaced[2]).toBeDefined()
    actions.settleApply(null)
    expect(state()).toMatchObject({ draft: EMPTY_DRAFT, snapshot: null, error: null })
    actions.setSnapshot(SNAPSHOT, null)
    actions.select([2])
    actions.deleteMessages([2], false)
    actions.discard()
    expect(state()).toMatchObject({ draft: EMPTY_DRAFT, selected: [] })
  })
})
