// @vitest-environment jsdom
/**
 * Chat inline editor behavior: edit mode stages content edits, block
 * reorders, message moves, and deletions against the seqs of one model
 * context snapshot, and each Chat row shows edit actions for the
 * model-history message it presents.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import type { SessionContextValue } from '@deepseek-ai/dsh-api-session-controller/types'
import { PartialArguments } from '@deepseek-ai/dsh-util-values'
import type { ChatNode } from '../src/client/contract/chat-nodes.ts'
import type { ChatFlowSlotProps } from '../src/client/contract/slots.ts'
import {
  draftEdits, draftSize, editSnapshot, EMPTY_EDIT_DRAFT, INLINE_EDIT_OFF, moveTarget, parseEditBlocks, restoreMessages,
  stageDelete, stageDeleteCall, stageMove, type EditDraft, type InlineEditState,
} from '../src/client/contract/inline-edit.ts'
import { InlineEditFrame, inlineEditTarget } from '../src/client/chat/InlineEditFrame.tsx'
import { InlineEditToolbar } from '../src/client/chat/InlineEditToolbar.tsx'
import { createChatStore } from '../src/client/stores.ts'
import { en } from '../src/client/locale.ts'

const t: ChatFlowSlotProps['t'] = makeTranslate(en, commonEn)

afterEach(() => { cleanup() })

const CONTEXT: SessionContextValue = {
  cursor: 12,
  messages: [
    { seq: 0, event: 'system/message', time: 1, role: 'system', sourceKind: 'system-prompt', content: [{ type: 'text', text: 'You are helpful.' }] },
    { seq: 2, event: 'user/message', time: 2, role: 'user', sourceKind: 'user', content: [{ type: 'text', text: 'list files' }, { type: 'image', attachment: 'img' }] },
    {
      seq: 4, event: 'assistant/message', time: 3, role: 'assistant', sourceKind: 'model', content: [
        { type: 'reasoning', text: 'use ls' },
        { type: 'tool-call', id: 'call-1', name: 'bash', arguments: '{"cmd":"ls"}' },
        { type: 'tool-call', id: 'call-2', name: 'cat', arguments: '{"path":"a.txt"}' },
        { type: 'tool-call', id: 'call-3', name: 'bash', arguments: '{"cmd":"pwd"}' },
      ],
    },
    { seq: 6, event: 'tool/result', time: 4, role: 'tool', sourceKind: 'tool', toolCallId: 'call-1', content: [{ type: 'text', text: 'a.txt' }] },
    { seq: 7, event: 'tool/result', time: 5, role: 'tool', sourceKind: 'tool', toolCallId: 'call-2', content: [{ type: 'text', text: 'hello' }] },
    { seq: 9, event: 'assistant/message', time: 6, role: 'assistant', sourceKind: 'model', content: [{ type: 'reasoning', text: 'summarize' }, { type: 'text', text: 'done' }] },
    { seq: 11, event: 'user/message', time: 7, role: 'user', sourceKind: 'user', content: [{ type: 'text', text: 'thanks' }] },
  ],
}

const snapshot = editSnapshot(CONTEXT)

function draft(changes: Partial<EditDraft>): EditDraft {
  return { ...EMPTY_EDIT_DRAFT, ...changes }
}

describe('inline-edit model', () => {
  it('parses text, reasoning, and tool-call blocks and keeps every other block by position', () => {
    expect(parseEditBlocks('plain')).toEqual([{ kind: 'other', index: 0, type: 'content' }])
    expect(parseEditBlocks([
      { type: 'text', text: 'a' },
      { type: 'reasoning', text: 'b' },
      { type: 'tool-call', id: 'c', name: 'n', arguments: '{}' },
      { type: 'tool-call', id: 'c' },
      { type: 'image' },
      { text: 'untyped' },
      7,
    ])).toEqual([
      { kind: 'text', index: 0, text: 'a' },
      { kind: 'reasoning', index: 1, text: 'b' },
      { kind: 'tool-call', index: 2, id: 'c', name: 'n', arguments: '{}' },
      { kind: 'other', index: 3, type: 'tool-call' },
      { kind: 'other', index: 4, type: 'image' },
      { kind: 'other', index: 5, type: 'unknown' },
      { kind: 'other', index: 6, type: 'unknown' },
    ])
  })

  it('links each tool call to its requesting assistant message and its result', () => {
    expect(snapshot.cursor).toBe(12)
    expect(snapshot.callOwner).toEqual({ 'call-1': 4, 'call-2': 4, 'call-3': 4 })
    expect(snapshot.callResult).toEqual({ 'call-1': 6, 'call-2': 7 })
    expect(snapshot.bySeq[6]?.toolCallId).toBe('call-1')
  })

  it('resolves moves among movable messages and keeps assistant and tool messages away from user messages', () => {
    expect(moveTarget(snapshot, 11, -1)).toEqual({ targetSeq: 9, placement: 'before' })
    expect(moveTarget(snapshot, 11, -4)).toEqual({ targetSeq: 4, placement: 'before' })
    expect(moveTarget(snapshot, 2, -1)).toBeUndefined()
    expect(moveTarget(snapshot, 2, 1)).toEqual({ targetSeq: 4, placement: 'after' })
    expect(moveTarget(snapshot, 7, -1)).toEqual({ targetSeq: 6, placement: 'before' })
    expect(moveTarget(snapshot, 6, 1)).toEqual({ targetSeq: 7, placement: 'after' })
    expect(moveTarget(snapshot, 7, -3)).toBeUndefined()
    expect(moveTarget(snapshot, 9, 1)).toBeUndefined()
    expect(moveTarget(snapshot, 9, 0)).toBeUndefined()
    expect(moveTarget(snapshot, 99, 1)).toBeUndefined()
  })

  it('stages moves step by step, refuses unreachable ones, and clears a move that returns home', () => {
    const up = stageMove(snapshot, stageMove(snapshot, EMPTY_EDIT_DRAFT, 11, -1), 11, -1)
    expect(up.moved).toEqual({ 11: -2 })
    expect(stageMove(snapshot, stageMove(snapshot, up, 11, 1), 11, 1).moved).toEqual({})
    expect(stageMove(snapshot, EMPTY_EDIT_DRAFT, 2, -1)).toBe(EMPTY_EDIT_DRAFT)
  })

  it('deletes the answered results of a deleted assistant message, using its staged blocks', () => {
    expect(stageDelete(snapshot, EMPTY_EDIT_DRAFT, 4).deleted).toEqual([4, 6, 7])
    const edited = draft({ replaced: { 4: [{ kind: 'reasoning', index: 0, text: 'x' }] } })
    expect(stageDelete(snapshot, edited, 4).deleted).toEqual([4])
    expect(stageDelete(snapshot, draft({ deleted: [4] }), 4).deleted).toEqual([4, 6, 7])
    expect(stageDelete(snapshot, EMPTY_EDIT_DRAFT, 99).deleted).toEqual([99])
  })

  it('deletes one tool call with its result and the whole assistant message with its last block', () => {
    const first = stageDeleteCall(snapshot, EMPTY_EDIT_DRAFT, 'call-1')
    expect(first.replaced[4]?.map(block => block.kind === 'tool-call' ? block.id : block.kind)).toEqual(['reasoning', 'call-2', 'call-3'])
    expect(first.deleted).toEqual([6])
    expect(stageDeleteCall(snapshot, first, 'call-3').deleted).toEqual([6])
    const onlyCall = editSnapshot({
      cursor: 3,
      messages: [
        { seq: 1, event: 'assistant/message', time: 1, role: 'assistant', sourceKind: 'model', content: [{ type: 'tool-call', id: 'c', name: 'n', arguments: '{}' }] },
        { seq: 2, event: 'tool/result', time: 2, role: 'tool', sourceKind: 'tool', toolCallId: 'c', content: [] },
      ],
    })
    expect(stageDeleteCall(onlyCall, EMPTY_EDIT_DRAFT, 'c').deleted).toEqual([1, 2])
    expect(stageDeleteCall(snapshot, EMPTY_EDIT_DRAFT, 'missing')).toBe(EMPTY_EDIT_DRAFT)
  })

  it('orders edits as replacements, moves, then deletions and drops changes that no longer apply', () => {
    const staged = draft({
      replaced: {
        2: [{ kind: 'other', index: 1, type: 'image' }, { kind: 'text', index: 0, text: 'list all files' }],
        4: [{ kind: 'tool-call', index: 1, id: 'call-1', name: 'bash', arguments: '{}' }, { kind: 'reasoning', index: 0, text: 'r' }],
        9: [{ kind: 'text', index: 1, text: 'gone' }],
      },
      moved: { 2: 1, 6: 5, 7: -1, 11: -1 },
      deleted: [9],
    })
    expect(draftEdits(snapshot, staged)).toEqual([
      { kind: 'replace-content', seq: 2, content: [{ type: 'keep', index: 1 }, { type: 'text', text: 'list all files' }] },
      { kind: 'replace-content', seq: 4, content: [{ type: 'tool-call', id: 'call-1', name: 'bash', arguments: '{}' }, { type: 'reasoning', text: 'r' }] },
      { kind: 'move', seq: 2, targetSeq: 4, placement: 'after' },
      { kind: 'move', seq: 7, targetSeq: 6, placement: 'before' },
      { kind: 'delete', seq: 9 },
    ])
    expect(draftEdits(snapshot, draft({ moved: { 9: 1 }, deleted: [9] }))).toEqual([{ kind: 'delete', seq: 9 }])
    expect(draftSize(staged)).toBe(6)
    expect(draftSize(restoreMessages(staged, [2, 9]))).toBe(4)
  })
})

describe('inline-edit store actions', () => {
  it('turns edit mode on and off and publishes snapshots only while it is on', () => {
    const store = createChatStore().create()
    const { actions } = store
    actions.setInlineEditSnapshot(snapshot, null)
    expect(store.getSnapshot().inlineEdit).toEqual(INLINE_EDIT_OFF)
    actions.setInlineEditEnabled(true)
    actions.setInlineEditSnapshot(null, 'down')
    expect(store.getSnapshot().inlineEdit).toMatchObject({ enabled: true, snapshot: null, error: 'down' })
    actions.setInlineEditSnapshot(snapshot, null)
    expect(store.getSnapshot().inlineEdit).toMatchObject({ snapshot, error: null })
    actions.setInlineEditEnabled(false)
    expect(store.getSnapshot().inlineEdit).toEqual(INLINE_EDIT_OFF)
  })

  it('ignores staging commands until a snapshot is loaded', () => {
    const store = createChatStore().create()
    const { actions } = store
    actions.setInlineEditEnabled(true)
    const before = store.getSnapshot().inlineEdit
    actions.openInlineEditor('row', [2])
    actions.changeInlineEditor(2, [])
    actions.stageInlineEditor()
    actions.deleteInlineMessage(2)
    actions.deleteInlineCall('call-1')
    actions.moveInlineMessage(11, -1)
    expect(store.getSnapshot().inlineEdit).toEqual(before)
  })

  it('stages only messages the editor changed', () => {
    const store = createChatStore().create()
    const { actions } = store
    actions.setInlineEditEnabled(true)
    actions.setInlineEditSnapshot(snapshot, null)
    actions.openInlineEditor('row', [4, 6, 99])
    expect(store.getSnapshot().inlineEdit.editing?.messages.map(message => message.seq)).toEqual([4, 6])
    actions.changeInlineEditor(6, [{ kind: 'text', index: 0, text: 'b.txt' }])
    actions.stageInlineEditor()
    expect(Object.keys(store.getSnapshot().inlineEdit.draft.replaced)).toEqual(['6'])
    actions.openInlineEditor('row', [6])
    actions.closeInlineEditor()
    expect(store.getSnapshot().inlineEdit.editing).toBeNull()
    const staged = store.getSnapshot().inlineEdit.draft
    actions.stageInlineEditor()
    expect(store.getSnapshot().inlineEdit.draft).toEqual(staged)
  })

  it('settles applies and keeps the draft after a refusal', () => {
    const store = createChatStore().create()
    const { actions } = store
    actions.setInlineEditEnabled(true)
    actions.setInlineEditSnapshot(snapshot, null)
    actions.deleteInlineMessage(11)
    actions.setInlineEditConfirming(true)
    actions.startInlineApply()
    actions.settleInlineApply('bad pairing')
    expect(store.getSnapshot().inlineEdit).toMatchObject({ busy: false, confirming: false, error: 'bad pairing', draft: { deleted: [11] } })
    actions.startInlineApply()
    actions.settleInlineApply(null)
    expect(store.getSnapshot().inlineEdit).toMatchObject({ busy: false, error: null, draft: EMPTY_EDIT_DRAFT, snapshot: null })
    actions.setInlineEditSnapshot(snapshot, null)
    actions.deleteInlineMessage(11)
    actions.discardInlineEdits()
    expect(store.getSnapshot().inlineEdit.draft).toEqual(EMPTY_EDIT_DRAFT)
  })
})

const BASE = { id: 'n', target: 'chat', anchorSeq: 0, location: { kind: 'session' }, visibility: 'visible' } as const

function userNode(seq: number): ChatNode<'user'> {
  return { ...BASE, key: `user:${String(seq)}`, kind: 'user', data: { kind: 'user', seq, time: 1, content: [], source: { kind: 'user' } } }
}

function assistantNode(seq: number | undefined): ChatNode<'assistant-step'> {
  return {
    ...BASE,
    key: `assistant:${String(seq)}`,
    kind: 'assistant-step',
    data: {
      status: 'settled', turn: 1, step: 2, blocks: [], time: 1,
      ...seq === undefined ? {} : { finalNode: { kind: 'assistant', seq, time: 1, turn: 1, step: 2, blocks: [] } },
    },
  }
}

function toolNode(callId: string): ChatNode<'tool-call'> {
  return {
    ...BASE,
    key: `tool:${callId}`,
    kind: 'tool-call',
    data: { root: { phase: 'preparing', args: PartialArguments.EMPTY, callId, name: 'bash', turn: 1, step: 1, time: 1, subCalls: [] } },
  }
}

function editing(enabled = true) {
  const store = createChatStore().create()
  if (enabled) {
    store.actions.setInlineEditEnabled(true)
    store.actions.setInlineEditSnapshot(snapshot, null)
  }
  const useStore = bindSnapshotSelector(store)
  const frame = (node: ChatNode, groupPart?: string) => (
    <div key={`${node.key}:${groupPart ?? ''}`}>
      <InlineEditFrame node={node} flowKey={`${node.key}:${groupPart ?? ''}`} groupPart={groupPart} useStore={useStore} actions={store.actions} t={t}>
        <p>rendered row</p>
      </InlineEditFrame>
    </div>
  )
  return { store, frame }
}

const bar = (): HTMLElement => screen.getByRole('toolbar', { name: 'Message edit actions' })

describe('inline-edit row chrome', () => {
  it('maps Chat rows to the messages they present', () => {
    expect(inlineEditTarget(userNode(2), snapshot)).toEqual({ kind: 'message', message: snapshot.bySeq[2] })
    expect(inlineEditTarget(userNode(3), snapshot)).toBeUndefined()
    expect(inlineEditTarget(assistantNode(9), snapshot)).toEqual({ kind: 'message', message: snapshot.bySeq[9] })
    expect(inlineEditTarget(assistantNode(undefined), snapshot)).toBeUndefined()
    expect(inlineEditTarget(toolNode('call-1'), snapshot)).toEqual({ kind: 'call', callId: 'call-1', owner: snapshot.bySeq[4], result: snapshot.bySeq[6] })
    expect(inlineEditTarget(toolNode('call-3'), snapshot)).toEqual({ kind: 'call', callId: 'call-3', owner: snapshot.bySeq[4], result: undefined })
    expect(inlineEditTarget(toolNode('missing'), snapshot)).toBeUndefined()
    const inherited: ChatNode<'inherited-history'> = { ...BASE, key: 'inherited', kind: 'inherited-history', data: {} }
    expect(inlineEditTarget(inherited, snapshot)).toBeUndefined()
  })

  it('renders rows unchanged outside edit mode, before a snapshot loads, and for rows without a message', () => {
    const off = editing(false)
    const { rerender } = render(off.frame(userNode(2)))
    expect(screen.getByText('rendered row')).toBeTruthy()
    expect(screen.queryByRole('toolbar')).toBeNull()
    act(() => { off.store.actions.setInlineEditEnabled(true) })
    expect(screen.queryByRole('toolbar')).toBeNull()
    const on = editing()
    rerender(on.frame(userNode(3)))
    expect(screen.queryByRole('toolbar')).toBeNull()
  })

  it('edits and reorders a user message in place and previews the staged text', () => {
    const { frame } = editing()
    render(frame(userNode(2)))
    fireEvent.click(within(bar()).getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Text' }), { target: { value: 'list hidden files' } })
    expect(screen.getByText('image block kept unchanged')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: 'Move block down' })[0]!)
    expect(screen.getAllByRole('button', { name: 'Move block up' }).map(button => (button as HTMLButtonElement).disabled)).toEqual([true, false])
    fireEvent.click(screen.getAllByRole('button', { name: 'Move block up' })[1]!)
    fireEvent.click(screen.getByRole('button', { name: 'Stage' }))
    expect(screen.getByText('Edited')).toBeTruthy()
    expect(screen.getByText('list hidden files')).toBeTruthy()
    expect(screen.queryByText('rendered row')).toBeNull()
    fireEvent.click(within(bar()).getByRole('button', { name: 'Undo changes' }))
    expect(screen.getByText('rendered row')).toBeTruthy()
  })

  it('moves a message up and down, then deletes and dims it', () => {
    const { frame } = editing()
    render(frame(userNode(11)))
    fireEvent.click(within(bar()).getByRole('button', { name: 'Move up' }))
    expect(screen.getByText('Moved up 1')).toBeTruthy()
    fireEvent.click(within(bar()).getByRole('button', { name: 'Move down' }))
    expect(screen.queryByText(/Moved/)).toBeNull()
    expect(within(bar()).getByRole('button', { name: 'Move down' })).toHaveProperty('disabled', true)
    fireEvent.click(within(bar()).getByRole('button', { name: 'Delete' }))
    expect(screen.getByText('Deleted')).toBeTruthy()
    expect(within(bar()).queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(within(bar()).queryByRole('button', { name: 'Move up' })).toBeNull()
    expect(screen.getByText('rendered row')).toBeTruthy()
  })

  it('shows a later move as moved down', () => {
    const { frame } = editing()
    render(frame(userNode(2)))
    fireEvent.click(screen.getByRole('button', { name: 'Move down' }))
    expect(screen.getByText('Moved down 1')).toBeTruthy()
  })

  it('edits a tool call with its result and deletes the call', () => {
    const { frame, store } = editing()
    render(frame(toolNode('call-1')))
    fireEvent.click(within(bar()).getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'bash arguments' }), { target: { value: '{"cmd":"ls -a"}' } })
    expect(screen.queryByRole('textbox', { name: 'cat arguments' })).toBeNull()
    expect(screen.getByText(/Tool result ·/)).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: 'Text' }), { target: { value: 'b.txt' } })
    fireEvent.click(screen.getByRole('button', { name: 'Stage' }))
    expect(screen.getByText('{"cmd":"ls -a"}')).toBeTruthy()
    expect(screen.getByText('b.txt')).toBeTruthy()
    expect(Object.keys(store.getSnapshot().inlineEdit.draft.replaced)).toEqual(['4', '6'])
    fireEvent.click(within(bar()).getByRole('button', { name: 'Delete call' }))
    expect(screen.getByText('Deleted')).toBeTruthy()
  })

  it('edits an unanswered tool call without move actions', () => {
    const { frame } = editing()
    render(frame(toolNode('call-3')))
    expect(within(bar()).queryByRole('button', { name: 'Move up' })).toBeNull()
    fireEvent.click(within(bar()).getByRole('button', { name: 'Edit' }))
    expect(screen.getAllByRole('textbox')).toHaveLength(1)
    fireEvent.change(screen.getByRole('textbox', { name: 'bash arguments' }), { target: { value: '{}' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByText('rendered row')).toBeTruthy()
  })

  it('opens the editor only in the row part that requested it and previews each part of an edited reply', () => {
    const { frame } = editing()
    render(<>{frame(assistantNode(9), 'reasoning')}{frame(assistantNode(9), 'response')}</>)
    const [reasoningBar] = screen.getAllByRole('toolbar', { name: 'Message edit actions' })
    fireEvent.click(within(reasoningBar!).getByRole('button', { name: 'Edit' }))
    expect(screen.getAllByRole('textbox')).toHaveLength(2)
    fireEvent.change(screen.getByRole('textbox', { name: 'Thinking' }), { target: { value: 'think again' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'Text' }), { target: { value: 'all done' } })
    fireEvent.click(screen.getByRole('button', { name: 'Stage' }))
    expect(screen.getByText('think again')).toBeTruthy()
    expect(screen.getByText('all done')).toBeTruthy()
    expect(screen.queryByText('rendered row')).toBeNull()
  })

  it('previews a whole reply outside group parts and offers no delete for a bare tool message', () => {
    const { frame, store } = editing()
    act(() => {
      store.actions.openInlineEditor('x', [9])
      store.actions.changeInlineEditor(9, [{ kind: 'reasoning', index: 0, text: 'r2' }, { kind: 'other', index: 1, type: 'image' }])
      store.actions.stageInlineEditor()
    })
    const tool: ChatNode<'context'> = {
      ...BASE, key: 'context:6', kind: 'context',
      data: { kind: 'context', seq: 6, time: 1, content: [], source: null, producer: { role: 'inject', label: null }, form: null },
    }
    render(<>{frame(assistantNode(9))}{frame(tool)}</>)
    expect(screen.getByText('r2')).toBeTruthy()
    expect(screen.getByText('image block kept unchanged')).toBeTruthy()
    const toolBar = screen.getAllByRole('toolbar', { name: 'Message edit actions' })[1]!
    expect(within(toolBar).queryByRole('button', { name: 'Delete' })).toBeNull()
  })
})

describe('inline-edit toolbar', () => {
  const loaded: InlineEditState = { ...INLINE_EDIT_OFF, enabled: true, snapshot }

  function toolbar(state: InlineEditState) {
    const handlers = {
      onEnable: vi.fn(), onExit: vi.fn(), onDiscard: vi.fn(), onConfirming: vi.fn(), onApply: vi.fn(),
    }
    const view = render(<InlineEditToolbar state={state} {...handlers} t={t} />)
    return { ...handlers, view }
  }

  it('offers edit mode while it is off', () => {
    const h = toolbar(INLINE_EDIT_OFF)
    fireEvent.click(screen.getByRole('button', { name: 'Edit conversation' }))
    expect(h.onEnable).toHaveBeenCalledOnce()
  })

  it('shows loading, the mode, and Host errors, and exits', () => {
    const h = toolbar({ ...INLINE_EDIT_OFF, enabled: true })
    expect(screen.getByText('Loading context…')).toBeTruthy()
    h.view.rerender(<InlineEditToolbar state={{ ...INLINE_EDIT_OFF, enabled: true, error: 'down' }} {...h} t={t} />)
    expect(screen.getByRole('alert').textContent).toBe('Edit failed: down')
    expect(screen.getByText('Edit mode')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Exit editing' }))
    expect(h.onExit).toHaveBeenCalledOnce()
  })

  it('counts staged changes, discards them, and applies them after confirmation', () => {
    const staged = { ...loaded, draft: draft({ deleted: [11] }) }
    const h = toolbar(staged)
    const control = screen.getByRole('toolbar', { name: 'Edit mode' })
    expect(within(control).getByText('1 changes')).toBeTruthy()
    fireEvent.click(within(control).getByRole('button', { name: 'Discard' }))
    expect(h.onDiscard).toHaveBeenCalledOnce()
    fireEvent.click(within(control).getByRole('button', { name: 'Apply' }))
    expect(h.onConfirming).toHaveBeenCalledWith(true)
    h.view.rerender(<InlineEditToolbar state={{ ...staged, confirming: true }} {...h} t={t} />)
    const dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Cancel' }).at(-1)!)
    expect(h.onConfirming).toHaveBeenCalledWith(false)
    fireEvent.click(within(dialog).getByRole('checkbox'))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }))
    expect(h.onApply).toHaveBeenCalledOnce()
  })

  it('disables Apply when staged changes produce no edit or a rewrite is running', () => {
    toolbar({ ...loaded, draft: draft({ moved: { 9: 1 } }) })
    expect(screen.getByRole('button', { name: 'Apply' })).toHaveProperty('disabled', true)
    cleanup()
    toolbar({ ...loaded, busy: true, draft: draft({ deleted: [11] }) })
    expect(screen.getByRole('button', { name: 'Apply' })).toHaveProperty('disabled', true)
  })
})
