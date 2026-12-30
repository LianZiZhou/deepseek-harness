// @vitest-environment jsdom
/**
 * Chat editing behavior: each Chat row shows edit actions for the
 * model-history message it presents and stages changes into the store the
 * Context view shares, and the floating edit bar loads the snapshot, acts on
 * the selection, and applies the draft as one rewrite after confirmation.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import type { SessionContextValue } from '@deepseek-ai/dsh-api-session-controller/types'
import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import { PartialArguments } from '@deepseek-ai/dsh-util-values'
import { ChatFrame } from '../src/client/ChatFrame.tsx'
import { ChatOverlay } from '../src/client/ChatOverlay.tsx'
import { editSnapshot } from '../src/client/model.ts'
import type { ToolResultDeletion } from '../src/settings.ts'
import { editorStore, fixedHook, settingsHook } from './harness.client.ts'
import { t } from './locale.client.ts'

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

function editing(options: { enabled?: boolean; loaded?: boolean; toolResults?: ToolResultDeletion } = {}) {
  const editor = editorStore()
  if (options.enabled ?? true) editor.actions.setEnabled(true)
  if (options.loaded ?? true) editor.actions.setSnapshot(snapshot, null)
  const frame = (node: ChatNode, groupPart?: string) => {
    const props = {
      node, flowKey: `${node.key}:${groupPart ?? ''}`, groupPart,
      useStore: editor.useStore, actions: editor.actions,
      useSettings: settingsHook({ toolResults: options.toolResults ?? 'ask' }), t,
      children: <p>rendered row</p>,
    } as never as ComponentProps<typeof ChatFrame>
    return <div key={`${node.key}:${groupPart ?? ''}`}><ChatFrame {...props} /></div>
  }
  return { store: editor.store, frame }
}

const bar = (index = 0): HTMLElement => screen.getAllByRole('toolbar', { name: t('rowActions') })[index]!

describe('Chat row frame', () => {
  it('renders rows unchanged outside edit mode, before a snapshot loads, and for rows without a message', () => {
    const off = editing({ enabled: false })
    const { rerender } = render(off.frame(userNode(2)))
    expect(screen.getByText('rendered row')).toBeTruthy()
    expect(screen.queryByRole('toolbar')).toBeNull()
    const unloaded = editing({ loaded: false })
    rerender(unloaded.frame(userNode(2)))
    expect(screen.queryByRole('toolbar')).toBeNull()
    const on = editing()
    rerender(on.frame(userNode(3)))
    expect(screen.queryByRole('toolbar')).toBeNull()
    expect(screen.getByText('rendered row')).toBeTruthy()
  })

  it('edits and reorders a user message in place and previews the staged text', () => {
    const { frame } = editing()
    render(frame(userNode(2)))
    fireEvent.click(within(bar()).getByRole('button', { name: t('edit') }))
    fireEvent.change(screen.getByRole('textbox', { name: t('block.text') }), { target: { value: 'list hidden files' } })
    expect(screen.getByText(t('block.kept', { type: 'image' }))).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: t('block.down') })[0]!)
    expect(screen.getAllByRole('button', { name: t('block.up') }).map(button => (button as HTMLButtonElement).disabled)).toEqual([true, false])
    fireEvent.click(screen.getAllByRole('button', { name: t('block.up') })[1]!)
    fireEvent.click(screen.getByRole('button', { name: t('stage') }))
    expect(screen.getByText(t('tag.edited'))).toBeTruthy()
    expect(screen.getByText('list hidden files')).toBeTruthy()
    expect(screen.queryByText('rendered row')).toBeNull()
    fireEvent.click(within(bar()).getByRole('button', { name: t('restore') }))
    expect(screen.getByText('rendered row')).toBeTruthy()
  })

  it('moves a message up, then deletes and dims it', () => {
    const { frame, store } = editing()
    render(frame(userNode(11)))
    expect(within(bar()).getByRole('button', { name: t('moveDown') })).toHaveProperty('disabled', true)
    fireEvent.click(within(bar()).getByRole('button', { name: t('moveUp') }))
    expect(screen.getByText(t('tag.moved'))).toBeTruthy()
    expect(store.getSnapshot().draft.moved).toEqual([{ seq: 11, targetSeq: 9, placement: 'before' }])
    fireEvent.click(within(bar()).getByRole('button', { name: t('delete') }))
    expect(screen.getByText(t('tag.deleted'))).toBeTruthy()
    expect(within(bar()).queryByRole('button', { name: t('edit') })).toBeNull()
    expect(within(bar()).queryByRole('button', { name: t('moveUp') })).toBeNull()
    expect(screen.getByText('rendered row')).toBeTruthy()
  })

  it('selects messages and places the selection next to another row', () => {
    const { frame, store } = editing()
    render(<>{frame(userNode(2))}{frame(userNode(11))}</>)
    fireEvent.click(within(bar(1)).getByRole('checkbox', { name: t('select') }))
    expect(within(bar(1)).queryByRole('button', { name: t('placeBefore') })).toBeNull()
    fireEvent.click(within(bar(0)).getByRole('button', { name: t('placeBefore') }))
    expect(store.getSnapshot().draft.moved).toEqual([{ seq: 11, targetSeq: 2, placement: 'before' }])
    fireEvent.click(within(bar(0)).getByRole('button', { name: t('placeAfter') }))
    expect(store.getSnapshot().draft.moved.at(-1)).toEqual({ seq: 11, targetSeq: 2, placement: 'after' })
    act(() => { store.actions.select([4]) })
    expect(within(bar(0)).getByRole('button', { name: t('placeAfter') })).toHaveProperty('disabled', true)
  })

  it('edits a tool call with its result and deletes the call with or without its result', () => {
    const { frame, store } = editing()
    render(frame(toolNode('call-1')))
    expect(within(bar()).queryByRole('checkbox')).toBeNull()
    fireEvent.click(within(bar()).getByRole('button', { name: t('edit') }))
    fireEvent.change(screen.getByRole('textbox', { name: t('block.arguments', { name: 'bash' }) }), { target: { value: '{"cmd":"ls -a"}' } })
    expect(screen.queryByRole('textbox', { name: t('block.arguments', { name: 'cat' }) })).toBeNull()
    expect(screen.getByText(new RegExp(`${t('block.result')} ·`))).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: t('block.text') }), { target: { value: 'b.txt' } })
    fireEvent.click(screen.getByRole('button', { name: t('stage') }))
    expect(screen.getByText('{"cmd":"ls -a"}')).toBeTruthy()
    expect(screen.getByText('b.txt')).toBeTruthy()
    expect(Object.keys(store.getSnapshot().draft.replaced)).toEqual(['4', '6'])
    fireEvent.click(within(bar()).getByRole('button', { name: t('deleteCall') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('delete.withResults', { count: '1' }) }))
    expect(screen.getByText(t('tag.deleted'))).toBeTruthy()
    expect(store.getSnapshot().draft.deleted).toEqual([6])
    fireEvent.click(within(bar()).getByRole('button', { name: t('restore') }))
    fireEvent.click(within(bar()).getByRole('button', { name: t('deleteCall') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('delete.onlyMessage') }))
    expect(store.getSnapshot().draft.deleted).toEqual([])
    expect(screen.getByText(t('tag.deleted'))).toBeTruthy()
  })

  it('deletes a call and its result at once when the setting says so', () => {
    const { frame, store } = editing({ toolResults: 'always' })
    render(frame(toolNode('call-2')))
    fireEvent.click(within(bar()).getByRole('button', { name: t('deleteCall') }))
    expect(store.getSnapshot().draft.deleted).toEqual([7])
  })

  it('edits an unanswered tool call without move actions', () => {
    const { frame } = editing()
    render(frame(toolNode('call-3')))
    expect(within(bar()).queryByRole('button', { name: t('moveUp') })).toBeNull()
    fireEvent.click(within(bar()).getByRole('button', { name: t('edit') }))
    expect(screen.getAllByRole('textbox')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: t('cancel') }))
    expect(screen.getByText('rendered row')).toBeTruthy()
  })

  it('opens the editor only in the row part that requested it and previews each part of an edited reply', () => {
    const { frame } = editing()
    render(<>{frame(assistantNode(9), 'reasoning')}{frame(assistantNode(9), 'response')}</>)
    fireEvent.click(within(bar(0)).getByRole('button', { name: t('edit') }))
    expect(screen.getAllByRole('textbox')).toHaveLength(2)
    fireEvent.change(screen.getByRole('textbox', { name: t('block.reasoning') }), { target: { value: 'think again' } })
    fireEvent.change(screen.getByRole('textbox', { name: t('block.text') }), { target: { value: 'all done' } })
    fireEvent.click(screen.getByRole('button', { name: t('stage') }))
    expect(screen.getByText('think again')).toBeTruthy()
    expect(screen.getByText('all done')).toBeTruthy()
    expect(screen.queryByText('rendered row')).toBeNull()
  })

  it('previews a whole reply outside group parts and offers no delete for the system prompt', () => {
    const { frame, store } = editing()
    act(() => {
      store.actions.openEditor('x', [9])
      store.actions.changeEditor(9, [{ kind: 'reasoning', index: 0, text: 'r2' }, { kind: 'other', index: 1, type: 'image', value: null }])
      store.actions.stageEditor()
    })
    const system: ChatNode<'context'> = {
      ...BASE, key: 'context:0', kind: 'context',
      data: { kind: 'context', seq: 0, time: 1, content: [], source: null, producer: { role: 'inject', label: null }, form: null },
    }
    render(<>{frame(assistantNode(9))}{frame(system)}</>)
    expect(screen.getByText('r2')).toBeTruthy()
    expect(screen.getByText(t('block.kept', { type: 'image' }))).toBeTruthy()
    expect(within(bar(1)).queryByRole('button', { name: t('delete') })).toBeNull()
    expect(within(bar(1)).queryByRole('checkbox')).toBeNull()
  })

  it('inserts a message after the row and lists it until removed, but not under a reasoning part', () => {
    const { frame, store } = editing()
    render(<>{frame(toolNode('call-1'))}{frame(assistantNode(9), 'reasoning')}</>)
    fireEvent.click(within(bar(0)).getByRole('button', { name: t('insertAfter') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('insert.user') }))
    fireEvent.change(screen.getByRole('textbox', { name: t('block.text') }), { target: { value: 'wait' } })
    fireEvent.click(screen.getByRole('button', { name: t('stage') }))
    expect(store.getSnapshot().draft.inserted).toEqual([{ key: 1, afterSeq: 6, message: { kind: 'user', text: 'wait' } }])
    expect(screen.getByText('wait')).toBeTruthy()
    fireEvent.click(within(bar(1)).getByRole('button', { name: t('insertAfter') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('insert.toolResult') }))
    expect(screen.getByRole('button', { name: new RegExp(`^${t('insert.answers')} .*call-3`) })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: t('cancel') }))
    fireEvent.click(screen.getByRole('button', { name: t('insert.remove') }))
    expect(screen.queryByText('wait')).toBeNull()
  })
})

describe('Chat edit bar', () => {
  function overlay(options: { access?: boolean; running?: boolean; load?: () => Promise<unknown> } = {}) {
    const editor = editorStore()
    const load = vi.fn(options.load ?? (() => Promise.resolve({ ok: true as const, value: CONTEXT })))
    const rewrite = vi.fn(() => Promise.resolve({ ok: true as const, value: { sessionId: 's1', cursor: 13 } }))
    const props = (request: number) => ({
      useStore: editor.useStore, actions: editor.actions,
      useSession: fixedHook({ running: options.running ?? false }),
      useAccess: () => options.access ?? true,
      useRevision: fixedHook(12),
      useSettings: settingsHook(),
      useEditRequest: fixedHook(request),
      load, rewrite, t,
    }) as never as ComponentProps<typeof ChatOverlay>
    const view = render(<ChatOverlay {...props(0)} />)
    return { store: editor.store, actions: editor.actions, load, rewrite, view, props }
  }
  const control = (): HTMLElement => screen.getByRole('toolbar', { name: t('mode') })

  it('enters edit mode on a new header request, not on one made before it mounted', async () => {
    const h = overlay()
    expect(screen.queryByRole('toolbar')).toBeNull()
    h.view.rerender(<ChatOverlay {...h.props(0)} />)
    expect(screen.queryByRole('toolbar')).toBeNull()
    h.view.rerender(<ChatOverlay {...h.props(1)} />)
    expect(within(control()).getByText(t('loadingContext'))).toBeTruthy()
    await waitFor(() => { expect(within(control()).getByText(t('mode'))).toBeTruthy() })
    expect(h.load).toHaveBeenCalledOnce()
    fireEvent.click(within(control()).getByRole('button', { name: t('exit') }))
    expect(screen.queryByRole('toolbar')).toBeNull()
  })

  it('stays hidden without rewrite access', () => {
    const h = overlay({ access: false })
    h.view.rerender(<ChatOverlay {...h.props(1)} />)
    expect(h.store.getSnapshot().enabled).toBe(false)
    act(() => { h.actions.setEnabled(true) })
    expect(screen.queryByRole('toolbar')).toBeNull()
  })

  it('shows a load failure', async () => {
    const h = overlay({ load: () => Promise.resolve({ ok: false as const, error: { message: 'down' } }) })
    act(() => { h.actions.setEnabled(true) })
    expect((await screen.findByRole('alert')).textContent).toBe(t('error', { message: 'down' }))
    expect(within(control()).getByText(t('mode'))).toBeTruthy()
  })

  it('acts on the selection: shifts, deletes with results, and clears it', async () => {
    const h = overlay()
    act(() => { h.actions.setEnabled(true) })
    await waitFor(() => { expect(h.store.getSnapshot().snapshot).not.toBeNull() })
    act(() => { h.actions.select([11]) })
    expect(within(control()).getByText(t('selected', { count: '1' }))).toBeTruthy()
    expect(within(control()).getByRole('button', { name: t('moveDown') })).toHaveProperty('disabled', true)
    fireEvent.click(within(control()).getByRole('button', { name: t('moveUp') }))
    expect(within(control()).getByText(t('staged', { count: '1' }))).toBeTruthy()
    fireEvent.click(within(control()).getByRole('button', { name: t('clearSelection') }))
    expect(within(control()).queryByText(t('selected', { count: '1' }))).toBeNull()
    act(() => { h.actions.select([4]) })
    fireEvent.click(within(control()).getByRole('button', { name: t('deleteSelected') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('delete.withResults', { count: '2' }) }))
    expect(h.store.getSnapshot().draft.deleted).toEqual([4, 6, 7])
    fireEvent.click(within(control()).getByRole('button', { name: t('discard') }))
    expect(h.store.getSnapshot().draft.deleted).toEqual([])
  })

  it('applies the draft after confirmation, interrupting a running turn, and cancels the confirmation', async () => {
    const h = overlay({ running: true })
    act(() => { h.actions.setEnabled(true) })
    await waitFor(() => { expect(h.store.getSnapshot().snapshot).not.toBeNull() })
    act(() => { h.actions.deleteMessages([11], false) })
    fireEvent.click(within(control()).getByRole('button', { name: t('apply') }))
    let dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getAllByRole('button', { name: t('cancel') }).at(-1)!)
    expect(h.store.getSnapshot().confirm).toBeNull()
    fireEvent.click(within(control()).getByRole('button', { name: t('apply') }))
    dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getByRole('checkbox'))
    fireEvent.click(within(dialog).getByRole('button', { name: t('apply') }))
    await waitFor(() => { expect(h.rewrite).toHaveBeenCalledOnce() })
    expect(h.rewrite).toHaveBeenCalledWith({ expectedCursor: 12, throughSeq: 12, edits: [{ kind: 'delete', seq: 11 }], interrupt: true })
    await waitFor(() => { expect(h.load).toHaveBeenCalledTimes(2) })
    expect(h.store.getSnapshot().enabled).toBe(true)
  })

  it('disables Apply while a rewrite is in flight', async () => {
    const h = overlay()
    act(() => { h.actions.setEnabled(true) })
    await waitFor(() => { expect(h.store.getSnapshot().snapshot).not.toBeNull() })
    act(() => {
      h.actions.deleteMessages([11], false)
      h.actions.startApply()
    })
    expect(within(control()).getByRole('button', { name: t('apply') })).toHaveProperty('disabled', true)
  })
})
