// @vitest-environment jsdom
/**
 * Context view behavior: it lists the model context the Session's next
 * request sends, forks after any message, and in edit mode stages content
 * edits, deletions, and inserted user messages that it commits as one
 * in-place rewrite, optionally restarting from a chosen message. Ordering,
 * filtering, folding, and tool call/result links arrange the shown rows
 * without changing what edit mode stages.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import type { SessionContextValue } from '@deepseek-ai/dsh-api-session-controller/types'
import { ContextView, jsonTreeLabels } from '../src/client/ContextView.tsx'
import type { ToolResultDeletion } from '../src/settings.ts'
import { editorStore, fixedHook, settingsHook } from './harness.client.ts'
import { t } from './locale.client.ts'

const scrollIntoView = vi.fn()

beforeEach(() => {
  // jsdom lays nothing out, so it has no scrollIntoView.
  Element.prototype.scrollIntoView = scrollIntoView
})

afterEach(() => {
  cleanup()
  scrollIntoView.mockReset()
})

const CONTEXT: SessionContextValue = {
  cursor: 9,
  request: { config: { provider: 'mock', model: 'mock' } },
  next: { systemPrompt: 'You are helpful.', tools: [{ name: 'bash' }] },
  messages: [
    { seq: 0, event: 'system/message', time: 1000, role: 'system', origin: 'main', sourceKind: 'system-prompt', content: [{ type: 'text', text: 'You are helpful.' }] },
    { seq: 2, event: 'user/message', time: 2000, role: 'user', origin: 'main', sourceKind: 'user', content: [{ type: 'text', text: 'list files' }] },
    {
      seq: 4, event: 'assistant/message', time: 3000, role: 'assistant', origin: 'main', sourceKind: 'model', content: [
        { type: 'reasoning', text: 'use ls' },
        { type: 'tool-call', id: 'call-1', name: 'bash', arguments: '{"cmd":"ls"}' },
      ],
    },
    { seq: 6, event: 'tool/result', time: 4000, role: 'tool', origin: 'main', sourceKind: 'tool', toolCallId: 'call-1', isError: true, content: [{ type: 'text', text: 'a.txt' }] },
  ],
}

/** CONTEXT plus a settled-subagent notice inside the first turn and a second human prompt. */
const WITH_SUBAGENT: SessionContextValue = {
  ...CONTEXT,
  messages: [
    ...CONTEXT.messages,
    { seq: 8, event: 'user/message', time: 5000, role: 'user', origin: 'subagent', sourceKind: 'subagent-settled', content: [{ type: 'text', text: 'child done' }] },
    { seq: 10, event: 'user/message', time: 6000, role: 'user', origin: 'main', sourceKind: 'user', content: [{ type: 'text', text: 'thanks' }] },
  ],
}

function setup(options: {
  running?: boolean
  access?: boolean
  load?: ComponentProps<typeof ContextView>['load']
  toolResults?: ToolResultDeletion
} = {}) {
  const load = vi.fn(options.load ?? (() => Promise.resolve({ ok: true as const, value: CONTEXT })))
  const rewrite = vi.fn(() => Promise.resolve({ ok: true as const, value: { sessionId: 's1', cursor: 3 } }))
  const forkAt = vi.fn()
  const editor = editorStore()
  const props = {
    useSession: (select: (snapshot: { running: boolean }) => unknown) => select({ running: options.running ?? false }),
    useAccess: () => options.access ?? true,
    useStore: editor.useStore,
    actions: editor.actions,
    useRevision: fixedHook(9),
    useSettings: settingsHook({ toolResults: options.toolResults ?? 'ask' }),
    load,
    rewrite,
    forkAt,
    t,
  } as never as ComponentProps<typeof ContextView>
  render(<ContextView {...props} />)
  return { load, rewrite, forkAt, store: editor.store }
}

/** Stage a user message insert after the row of `seq`. */
function insertUser(seq: number, text: string): void {
  fireEvent.click(within(row(seq)).getByRole('button', { name: t('insertAfter') }))
  fireEvent.click(screen.getByRole('menuitem', { name: t('insert.user') }))
  fireEvent.change(within(row(seq)).getByRole('textbox', { name: t('block.text') }), { target: { value: text } })
  fireEvent.click(within(row(seq)).getByRole('button', { name: t('stage') }))
}

function shownSeqs(): number[] {
  return screen.getAllByRole('listitem').map(item => Number(/#(\d+) ·/u.exec(item.textContent ?? '')?.[1]))
}

function chooseMenuItem(anchor: string | RegExp, item: string): void {
  if (screen.queryByRole('menu') === null) fireEvent.click(screen.getByRole('button', { name: anchor }))
  fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: item }))
}

function row(seq: number): HTMLElement {
  const item = screen.getAllByRole('listitem').find(element => element.textContent?.includes(`#${seq} ·`))
  if (item === undefined) throw new Error(`no row for seq ${seq}`)
  return item
}

/** The menu field that names the call an inserted tool result answers. */
function answeredCall(): HTMLElement {
  return within(row(2)).getByText(t('insert.answers')).parentElement!.querySelector('button')!
}

async function confirm(): Promise<void> {
  fireEvent.click(await screen.findByRole('checkbox', { name: t('confirm.acknowledge') }))
  const dialog = screen.getByRole('dialog')
  const buttons = within(dialog).getAllByRole('button')
  const confirmButton = buttons.at(-1)
  if (confirmButton === undefined) throw new Error('confirmation has no buttons')
  fireEvent.click(confirmButton)
}

describe('ContextView', () => {
  it('lists every context message with its role, seq, and content', async () => {
    setup()
    await screen.findByText('list files')
    expect(screen.getAllByRole('listitem')).toHaveLength(4)
    expect(within(row(4)).getByText('{"cmd":"ls"}')).toBeTruthy()
    expect(within(row(4)).getByText('use ls')).toBeTruthy()
    expect(within(row(6)).getByText(t('tag.toolError'))).toBeTruthy()
    expect(screen.getByText(t('cursor', { seq: '9' }))).toBeTruthy()
    expect(screen.queryByText(t('promptChanges'))).toBeNull()
  })

  it('owns its scroller and elects the composer overlay, so the Chat width handles stay off it', async () => {
    setup()
    await screen.findByText('list files')
    expect(document.querySelector('[data-context-view][data-conversation-composer-overlay]')).toBeTruthy()
  })

  it('forks after any message without edit mode', async () => {
    const { forkAt } = setup()
    await screen.findByText('list files')
    fireEvent.click(within(row(4)).getByRole('button', { name: t('fork') }))
    expect(forkAt).toHaveBeenCalledWith(4)
  })

  it('hides edit mode and fork without access', async () => {
    setup({ access: false })
    await screen.findByText('list files')
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.queryByRole('button', { name: t('fork') })).toBeNull()
  })

  it('stages a content edit and applies it as one rewrite through the cursor', async () => {
    const { rewrite, load } = setup()
    await screen.findByText('list files')
    fireEvent.click(screen.getByRole('switch', { name: t('mode') }))
    fireEvent.click(within(row(2)).getByRole('button', { name: t('edit') }))
    fireEvent.change(within(row(2)).getByRole('textbox', { name: t('block.text') }), { target: { value: 'list hidden files' } })
    fireEvent.click(within(row(2)).getByRole('button', { name: t('stage') }))
    expect(within(row(2)).getByText(t('tag.edited'))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: t('apply') }))
    await confirm()
    await waitFor(() => { expect(rewrite).toHaveBeenCalledOnce() })
    expect(rewrite).toHaveBeenCalledWith({
      expectedCursor: 9,
      throughSeq: 9,
      edits: [{ kind: 'replace-content', seq: 2, content: [{ type: 'text', text: 'list hidden files' }] }],
      interrupt: false,
    })
    await waitFor(() => { expect(load).toHaveBeenCalledTimes(2) })
  })

  it('restarts from a message with only the staged changes it keeps, interrupting a running Session', async () => {
    const { rewrite } = setup({ running: true })
    await screen.findByText('list files')
    fireEvent.click(screen.getByRole('switch', { name: t('mode') }))
    fireEvent.click(within(row(6)).getByRole('button', { name: t('delete') }))
    insertUser(2, 'count them too')
    expect(within(row(2)).getByText('count them too')).toBeTruthy()
    fireEvent.click(within(row(4)).getByRole('button', { name: t('restartHere') }))
    await confirm()
    await waitFor(() => { expect(rewrite).toHaveBeenCalledOnce() })
    expect(rewrite).toHaveBeenCalledWith({
      expectedCursor: 9,
      throughSeq: 4,
      edits: [{ kind: 'insert', afterSeq: 2, message: { role: 'user', content: [{ type: 'text', text: 'count them too' }] } }],
      interrupt: true,
      resume: true,
    })
  })

  it('reports a failed load in place', async () => {
    setup({ load: () => Promise.resolve({ ok: false as const, error: { code: 'session/not-found', message: 'gone' } as never }) })
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', t('error', { message: 'gone' }))
  })

  it('counts the staged changes beside the apply action', async () => {
    setup()
    await screen.findByText('list files')
    fireEvent.click(screen.getByRole('switch', { name: t('mode') }))
    fireEvent.click(within(row(6)).getByRole('button', { name: t('delete') }))
    expect(screen.getByText(t('staged', { count: '1' }))).toBeTruthy()
    fireEvent.click(within(row(4)).getByRole('button', { name: t('delete') }))
    expect(screen.getByText(t('staged', { count: '2' }))).toBeTruthy()
  })

  it('collapses a long message to its first lines until expanded', async () => {
    const long = Array.from({ length: 20 }, (_, index) => `line ${String(index + 1)}`).join('\n')
    setup({
      load: () => Promise.resolve({
        ok: true as const,
        value: { ...CONTEXT, messages: [{ seq: 2, event: 'user/message', time: 2000, role: 'user', sourceKind: 'user', content: [{ type: 'text', text: long }] }] },
      }),
    })
    const more = await screen.findByRole('button', { name: t('showMore') })
    expect(screen.queryByText(/line 20/u)).toBeNull()
    fireEvent.click(more)
    expect(screen.getByText(/line 20/u)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: t('showLess') }))
    expect(screen.queryByText(/line 20/u)).toBeNull()
  })

  it('discards staged changes when edit mode turns off', async () => {
    setup()
    await screen.findByText('list files')
    const toggle = screen.getByRole('switch', { name: t('mode') })
    fireEvent.click(toggle)
    fireEvent.click(within(row(6)).getByRole('button', { name: t('delete') }))
    expect(screen.getByRole('button', { name: t('apply') })).toBeTruthy()
    fireEvent.click(toggle)
    expect(screen.queryByRole('button', { name: t('apply') })).toBeNull()
    expect(screen.queryByText(t('tag.deleted'))).toBeNull()
  })
})

describe('ContextView arrangement', () => {
  const loadWith = (value: SessionContextValue) => () => Promise.resolve({ ok: true as const, value })

  it('shows messages in the order the model receives them, or its exact reverse, regardless of event time', async () => {
    // A rewritten system prompt replaces surface node 0 with a later, newer event.
    const [, ...rest] = CONTEXT.messages
    setup({ load: loadWith({
      ...CONTEXT,
      messages: [
        { seq: 12, event: 'system/message', time: 9000, role: 'system', origin: 'main', sourceKind: 'system-prompt', content: [{ type: 'text', text: 'Be brief.' }] },
        ...rest,
      ],
    }) })
    await screen.findByText('list files')
    expect(shownSeqs()).toEqual([12, 2, 4, 6])
    fireEvent.click(screen.getByRole('button', { name: t('orderBy', { order: t('orderModel') }) }))
    expect(shownSeqs()).toEqual([6, 4, 2, 12])
    expect(screen.getByRole('button', { name: t('orderBy', { order: t('orderReversed') }) })).toBeTruthy()
  })

  it('renders staged inserts where they fall in either order', async () => {
    setup()
    await screen.findByText('list files')
    fireEvent.click(screen.getByRole('switch', { name: t('mode') }))
    for (const text of ['first insert', 'second insert']) {
      insertUser(2, text)
    }
    const follows = (earlier: string, later: string): boolean =>
      (within(row(2)).getByText(earlier).compareDocumentPosition(within(row(2)).getByText(later)) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    expect(follows('list files', 'first insert')).toBe(true)
    expect(follows('first insert', 'second insert')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: t('orderBy', { order: t('orderModel') }) }))
    expect(follows('second insert', 'first insert')).toBe(true)
    expect(follows('first insert', 'list files')).toBe(true)
  })

  it('filters by any selection of message types and origins, and clears the filter', async () => {
    setup({ load: loadWith(WITH_SUBAGENT) })
    await screen.findByText('list files')
    expect(within(row(8)).getByText(t('origin.subagent'))).toBeTruthy()
    expect(within(row(2)).queryByText(t('origin.subagent'))).toBeNull()
    chooseMenuItem(t('filter'), t('kind.tool'))
    expect(shownSeqs()).toEqual([6])
    chooseMenuItem(t('filter'), t('kind.user'))
    expect(shownSeqs()).toEqual([2, 6, 8, 10])
    chooseMenuItem(t('filter'), t('origin.subagent'))
    expect(shownSeqs()).toEqual([8])
    expect(screen.getByRole('button', { name: t('filterCount', { count: '3' }) })).toBeTruthy()
    chooseMenuItem(t('filter'), t('kind.user'))
    expect(screen.queryAllByRole('listitem')).toHaveLength(0)
    expect(screen.getByText(t('noMatches'))).toBeTruthy()
    chooseMenuItem(t('filter'), t('filterClear'))
    expect(shownSeqs()).toEqual([0, 2, 4, 6, 8, 10])
  })

  it('folds one message to a one-line preview and unfolds it', async () => {
    setup()
    await screen.findByText('list files')
    fireEvent.click(within(row(4)).getByRole('button', { name: t('foldMessage') }))
    expect(within(row(4)).queryByText('{"cmd":"ls"}')).toBeNull()
    expect(within(row(4)).getByText(/bash\(\{"cmd":"ls"\}\)/u)).toBeTruthy()
    fireEvent.click(within(row(4)).getByRole('button', { name: t('unfoldMessage') }))
    expect(within(row(4)).getByText('{"cmd":"ls"}')).toBeTruthy()
  })

  it('folds every message, every message of a type, or only thinking', async () => {
    setup()
    await screen.findByText('list files')
    chooseMenuItem(t('fold'), t('foldAll'))
    expect(screen.getAllByRole('button', { name: t('unfoldMessage') })).toHaveLength(4)
    chooseMenuItem(t('fold'), t('unfoldAll'))
    expect(screen.queryByRole('button', { name: t('unfoldMessage') })).toBeNull()
    chooseMenuItem(t('fold'), t('kind.assistant'))
    expect(within(row(4)).getByRole('button', { name: t('unfoldMessage') })).toBeTruthy()
    expect(within(row(2)).getByRole('button', { name: t('foldMessage') })).toBeTruthy()
    chooseMenuItem(t('fold'), t('kind.assistant'))
    expect(within(row(4)).getByRole('button', { name: t('foldMessage') })).toBeTruthy()
    chooseMenuItem(t('fold'), t('foldReasoning'))
    expect(within(row(4)).queryByText('use ls')).toBeNull()
    expect(within(row(4)).getByText('{"cmd":"ls"}')).toBeTruthy()
    fireEvent.click(within(row(4)).getByRole('button', { name: t('block.reasoning') }))
    expect(within(row(4)).getByText('use ls')).toBeTruthy()
    chooseMenuItem(t('fold'), t('foldReasoning'))
    expect(within(row(4)).getByText('use ls')).toBeTruthy()
  })

  it('folds a turn from a human prompt up to the next one, keeping notices inside the turn', async () => {
    setup({ load: loadWith(WITH_SUBAGENT) })
    await screen.findByText('list files')
    expect(within(row(8)).queryByRole('button', { name: t('foldTurn') })).toBeNull()
    fireEvent.click(within(row(2)).getByRole('button', { name: t('foldTurn') }))
    expect(shownSeqs()).toEqual([0, 2, 10])
    fireEvent.click(within(row(2)).getByRole('button', { name: t('turnFolded', { count: '3' }) }))
    expect(shownSeqs()).toEqual([0, 2, 4, 6, 8, 10])
  })

  it('clears seq-keyed folds after an applied rewrite renumbers the log', async () => {
    const { rewrite, load } = setup()
    await screen.findByText('list files')
    fireEvent.click(within(row(2)).getByRole('button', { name: t('foldTurn') }))
    fireEvent.click(within(row(0)).getByRole('button', { name: t('foldMessage') }))
    fireEvent.click(screen.getByRole('switch', { name: t('mode') }))
    fireEvent.click(within(row(2)).getByRole('button', { name: t('delete') }))
    fireEvent.click(screen.getByRole('button', { name: t('apply') }))
    await confirm()
    await waitFor(() => { expect(rewrite).toHaveBeenCalledOnce() })
    await waitFor(() => { expect(load).toHaveBeenCalledTimes(2) })
    expect(shownSeqs()).toEqual([0, 2, 4, 6])
    expect(within(row(0)).getByRole('button', { name: t('foldMessage') })).toBeTruthy()
  })

  it('links a tool call to its result and back, revealing a folded or filtered target', async () => {
    setup()
    await screen.findByText('list files')
    fireEvent.click(within(row(2)).getByRole('button', { name: t('foldTurn') }))
    fireEvent.click(within(row(2)).getByRole('button', { name: t('unfoldTurn') }))
    chooseMenuItem(t('filter'), t('kind.assistant'))
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    fireEvent.click(within(row(4)).getByRole('button', { name: t('toResultLabel', { id: 'call-1' }) }))
    expect(row(6).hasAttribute('data-highlighted')).toBe(true)
    expect(document.activeElement).toBe(row(6))
    expect(scrollIntoView).toHaveBeenCalledOnce()
    fireEvent.click(within(row(4)).getByRole('button', { name: t('foldMessage') }))
    fireEvent.click(within(row(6)).getByRole('button', { name: t('toCallLabel', { id: 'call-1' }) }))
    expect(row(4).hasAttribute('data-highlighted')).toBe(true)
    expect(within(row(4)).getByText('{"cmd":"ls"}')).toBeTruthy()
  })

  it('keeps the call-to-result link in the header of a folded call', async () => {
    setup()
    await screen.findByText('list files')
    fireEvent.click(within(row(4)).getByRole('button', { name: t('foldMessage') }))
    const link = within(row(4)).getByRole('button', { name: t('toResultLabel', { id: 'call-1' }) })
    expect(link.textContent).toBe(t('toResult', { name: 'bash' }))
    fireEvent.click(link)
    expect(row(6).hasAttribute('data-highlighted')).toBe(true)
  })

  it('clears a link highlight after a moment', async () => {
    setup()
    await screen.findByText('list files')
    vi.useFakeTimers()
    try {
      fireEvent.click(within(row(4)).getByRole('button', { name: t('toResultLabel', { id: 'call-1' }) }))
      expect(row(6).hasAttribute('data-highlighted')).toBe(true)
      act(() => { vi.advanceTimersByTime(2000) })
      expect(row(6).hasAttribute('data-highlighted')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('stages edits on hidden rows and applies them unchanged', async () => {
    const { rewrite } = setup()
    await screen.findByText('list files')
    fireEvent.click(screen.getByRole('switch', { name: t('mode') }))
    fireEvent.click(within(row(6)).getByRole('button', { name: t('delete') }))
    chooseMenuItem(t('filter'), t('kind.user'))
    expect(shownSeqs()).toEqual([2])
    fireEvent.click(within(row(2)).getByRole('button', { name: t('foldMessage') }))
    fireEvent.click(within(row(2)).getByRole('button', { name: t('edit') }))
    fireEvent.change(within(row(2)).getByRole('textbox', { name: t('block.text') }), { target: { value: 'list all' } })
    fireEvent.click(within(row(2)).getByRole('button', { name: t('stage') }))
    fireEvent.click(screen.getByRole('button', { name: t('apply') }))
    await confirm()
    await waitFor(() => { expect(rewrite).toHaveBeenCalledOnce() })
    expect(rewrite).toHaveBeenCalledWith(expect.objectContaining({
      edits: [
        { kind: 'replace-content', seq: 2, content: [{ type: 'text', text: 'list all' }] },
        { kind: 'delete', seq: 6 },
      ],
    }))
  })
})

describe('ContextView editing', () => {
  const loadWith = (value: SessionContextValue) => () => Promise.resolve({ ok: true as const, value })

  async function editing(options: Parameters<typeof setup>[0] = {}) {
    const result = setup({ load: loadWith(WITH_SUBAGENT), ...options })
    await screen.findByText('list files')
    fireEvent.click(screen.getByRole('switch', { name: t('mode') }))
    return result
  }

  async function applied(rewrite: ReturnType<typeof setup>['rewrite']) {
    fireEvent.click(screen.getByRole('button', { name: t('apply') }))
    await confirm()
    await waitFor(() => { expect(rewrite).toHaveBeenCalledOnce() })
    return (rewrite.mock.calls[0] as unknown[])[0]
  }

  it('moves selected messages next to another message as one staged move each', async () => {
    const { rewrite } = await editing()
    fireEvent.click(within(row(8)).getByRole('checkbox', { name: t('select') }))
    fireEvent.click(within(row(10)).getByRole('checkbox', { name: t('select') }))
    const group = screen.getByRole('group', { name: t('selectionActions') })
    expect(within(group).getByText(t('selected', { count: '2' }))).toBeTruthy()
    expect(within(row(8)).queryByRole('button', { name: t('placeBefore') })).toBeNull()
    fireEvent.click(within(row(2)).getByRole('button', { name: t('placeBefore') }))
    expect(shownSeqs()).toEqual([0, 8, 10, 2, 4, 6])
    expect(within(row(8)).getByText(t('tag.moved'))).toBeTruthy()
    expect(await applied(rewrite)).toMatchObject({
      edits: [{ kind: 'move', seq: 8, targetSeq: 2, placement: 'before' }, { kind: 'move', seq: 10, targetSeq: 8, placement: 'after' }],
    })
  })

  it('shifts the selection, clears it, and refuses moves the Host would reject', async () => {
    await editing()
    fireEvent.click(within(row(10)).getByRole('checkbox', { name: t('select') }))
    expect(within(row(4)).getByRole('button', { name: t('placeAfter') })).toHaveProperty('disabled', false)
    const group = screen.getByRole('group', { name: t('selectionActions') })
    expect(within(group).getByRole('button', { name: t('moveDown') })).toHaveProperty('disabled', true)
    fireEvent.click(within(group).getByRole('button', { name: t('moveUp') }))
    expect(shownSeqs()).toEqual([0, 2, 4, 6, 10, 8])
    fireEvent.click(within(group).getByRole('button', { name: t('clearSelection') }))
    expect(screen.queryByRole('group', { name: t('selectionActions') })).toBeNull()
    fireEvent.click(within(row(6)).getByRole('checkbox', { name: t('select') }))
    expect(within(row(2)).getByRole('button', { name: t('placeBefore') })).toHaveProperty('disabled', true)
  })

  it('deletes selected messages and offers to delete the results of their calls', async () => {
    const { rewrite } = await editing()
    fireEvent.click(within(row(2)).getByRole('checkbox', { name: t('select') }))
    fireEvent.click(within(row(4)).getByRole('checkbox', { name: t('select') }))
    fireEvent.click(within(screen.getByRole('group', { name: t('selectionActions') })).getByRole('button', { name: t('deleteSelected') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('delete.withResults', { count: '1' }) }))
    expect(screen.getByText(t('staged', { count: '3' }))).toBeTruthy()
    expect(await applied(rewrite)).toMatchObject({
      edits: [{ kind: 'delete', seq: 2 }, { kind: 'delete', seq: 4 }, { kind: 'delete', seq: 6 }],
    })
  })

  it('deletes only the call message when asked, and restores it', async () => {
    await editing()
    fireEvent.click(within(row(4)).getByRole('button', { name: t('delete') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('delete.onlyMessage') }))
    expect(within(row(4)).getByText(t('tag.deleted'))).toBeTruthy()
    expect(within(row(6)).queryByText(t('tag.deleted'))).toBeNull()
    fireEvent.click(within(row(4)).getByRole('button', { name: t('restore') }))
    expect(within(row(4)).queryByText(t('tag.deleted'))).toBeNull()
    expect(screen.queryByRole('button', { name: t('apply') })).toBeNull()
  })

  it('always deletes the results too when the setting says so', async () => {
    await editing({ toolResults: 'always' })
    fireEvent.click(within(row(4)).getByRole('button', { name: t('delete') }))
    expect(screen.queryByRole('menu')).toBeNull()
    expect(within(row(6)).getByText(t('tag.deleted'))).toBeTruthy()
  })

  it('inserts system, assistant, tool call, and tool result messages', async () => {
    const { rewrite } = await editing()
    fireEvent.click(within(row(2)).getByRole('button', { name: t('insertAfter') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('insert.system') }))
    fireEvent.change(within(row(2)).getByRole('textbox', { name: t('block.text') }), { target: { value: 'Answer in French.' } })
    fireEvent.click(within(row(2)).getByRole('button', { name: t('stage') }))

    fireEvent.click(within(row(10)).getByRole('button', { name: t('insertAfter') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('insert.assistant') }))
    fireEvent.change(within(row(10)).getByRole('textbox', { name: t('block.text') }), { target: { value: 'sure' } })
    fireEvent.click(within(row(10)).getByRole('button', { name: t('stage') }))

    fireEvent.click(within(row(10)).getByRole('button', { name: t('insertAfter') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('insert.toolCall') }))
    const stage = within(row(10)).getByRole('button', { name: t('stage') })
    expect(stage).toHaveProperty('disabled', true)
    fireEvent.change(within(row(10)).getByRole('textbox', { name: t('insert.toolName') }), { target: { value: 'read' } })
    fireEvent.change(within(row(10)).getByRole('textbox', { name: t('insert.callId') }), { target: { value: 'call-9' } })
    fireEvent.change(within(row(10)).getByRole('textbox', { name: t('insert.arguments') }), { target: { value: '{"path":"a"}' } })
    fireEvent.change(within(row(10)).getByRole('textbox', { name: t('block.result') }), { target: { value: 'body' } })
    fireEvent.click(within(row(10)).getByRole('checkbox', { name: t('insert.isError') }))
    fireEvent.click(stage)

    fireEvent.click(within(row(2)).getByRole('button', { name: t('insertAfter') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('insert.toolResult') }))
    fireEvent.click(answeredCall())
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(answeredCall())
    fireEvent.click(screen.getByRole('menuitem', { name: /call-1/ }))
    expect(answeredCall().textContent).toContain('call-1')
    fireEvent.change(within(row(2)).getByRole('textbox', { name: t('block.text') }), { target: { value: 'again' } })
    fireEvent.click(within(row(2)).getByRole('button', { name: t('stage') }))

    const staged = within(row(10)).getByRole('list', { name: t('insert.staged') })
    expect(within(staged).getAllByRole('listitem')).toHaveLength(2)
    expect(await applied(rewrite)).toMatchObject({
      edits: [
        { kind: 'insert', afterSeq: 2, message: { role: 'system', content: [{ type: 'text', text: 'Answer in French.' }] } },
        { kind: 'insert', afterSeq: 10, message: { role: 'assistant', content: [{ type: 'text', text: 'sure' }] } },
        {
          kind: 'insert', afterSeq: 10,
          message: {
            role: 'assistant', content: [{ type: 'tool-call', id: 'call-9', name: 'read', arguments: '{"path":"a"}' }],
            results: [{ callId: 'call-9', content: [{ type: 'text', text: 'body' }], isError: true }],
          },
        },
        { kind: 'insert', afterSeq: 2, message: { role: 'tool', toolCallId: 'call-1', content: [{ type: 'text', text: 'again' }], isError: false } },
      ],
    })
  })

  it('suggests an unanswered call for a tool result, and cancels or removes inserts', async () => {
    await editing()
    fireEvent.click(within(row(6)).getByRole('button', { name: t('delete') }))
    fireEvent.click(within(row(2)).getByRole('button', { name: t('insertAfter') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('insert.toolResult') }))
    expect(answeredCall()).toBe(within(row(2)).getByRole('button', { name: new RegExp(`^${t('insert.answers')} `) }))
    expect(answeredCall().textContent).toBe(t('insert.openCall', { name: 'bash', id: 'call-1' }))
    fireEvent.click(within(row(2)).getByRole('button', { name: t('cancel') }))
    expect(within(row(2)).queryByText(t('insert.answers'))).toBeNull()
    insertUser(2, 'note')
    fireEvent.click(within(row(2)).getByRole('button', { name: t('insert.remove') }))
    expect(within(row(2)).queryByText('note')).toBeNull()
  })

  it('leaves the answered call open while the context has none', async () => {
    const messages = CONTEXT.messages.filter(message => message.seq === 2)
    await editing({ load: () => Promise.resolve({ ok: true, value: { ...CONTEXT, messages } }) })
    fireEvent.click(within(row(2)).getByRole('button', { name: t('insertAfter') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('insert.toolResult') }))
    expect(answeredCall()).toHaveProperty('disabled', true)
    expect(answeredCall().textContent).toBe(t('insert.pickCall'))
  })

  it('edits a call’s arguments and reorders the blocks of a message', async () => {
    const { rewrite } = await editing()
    fireEvent.click(within(row(4)).getByRole('button', { name: t('edit') }))
    fireEvent.click(within(row(4)).getAllByRole('button', { name: t('block.down') })[0]!)
    fireEvent.change(within(row(4)).getByRole('textbox', { name: t('block.arguments', { name: 'bash' }) }), { target: { value: '{"cmd":"ls -a"}' } })
    fireEvent.click(within(row(4)).getByRole('button', { name: t('stage') }))
    expect(await applied(rewrite)).toMatchObject({
      edits: [{
        kind: 'replace-content', seq: 4,
        content: [{ type: 'tool-call', id: 'call-1', name: 'bash', arguments: '{"cmd":"ls -a"}' }, { type: 'reasoning', text: 'use ls' }],
      }],
    })
  })
})

describe('ContextView details', () => {
  const loadWith = (value: SessionContextValue) => () => Promise.resolve({ ok: true as const, value })

  it('shows projected messages and opaque blocks, and filters by origin within a subagent context', async () => {
    setup({ load: loadWith({
      ...WITH_SUBAGENT,
      origin: 'subagent',
      messages: [
        ...WITH_SUBAGENT.messages,
        { seq: 12, event: 'user/message', time: 7000, role: 'user', origin: 'main', sourceKind: 'user', projected: true, content: [{ type: 'image', attachment: { id: 'x' } }] },
        { seq: 14, event: 'user/message', time: 8000, role: 'user', origin: 'main', sourceKind: 'user', content: 'scalar' },
      ],
    }) })
    await screen.findByText('list files')
    expect(within(row(12)).getByText(t('tag.projected'))).toBeTruthy()
    expect(within(row(14)).getByText('"scalar"')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: t('filter') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('origin.subagent') }))
    expect(shownSeqs()).toEqual([8])
    expect(screen.getByRole('button', { name: t('filterCount', { count: '1' }) })).toBeTruthy()
  })

  it('toggles the order back, closes menus, and discards a draft', async () => {
    const { store } = setup({ load: loadWith(WITH_SUBAGENT) })
    await screen.findByText('list files')
    fireEvent.click(screen.getByRole('button', { name: t('orderBy', { order: t('orderModel') }) }))
    fireEvent.click(screen.getByRole('button', { name: t('orderBy', { order: t('orderReversed') }) }))
    expect(shownSeqs()).toEqual([0, 2, 4, 6, 8, 10])
    fireEvent.click(screen.getByRole('button', { name: t('fold') }))
    fireEvent.click(screen.getByRole('button', { name: t('fold') }))
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: t('fold') }))
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: t('filter') }))
    fireEvent.click(screen.getByRole('button', { name: t('filter') }))
    fireEvent.click(screen.getByRole('switch', { name: t('mode') }))
    fireEvent.click(within(row(8)).getByRole('button', { name: t('moveDown') }))
    expect(shownSeqs()).toEqual([0, 2, 4, 6, 10, 8])
    fireEvent.click(screen.getByRole('button', { name: t('discard') }))
    expect(store.getSnapshot().draft.moved).toEqual([])
  })

  it('places a selection after a row, cancels an edit, and cancels the apply confirmation', async () => {
    const { store, rewrite } = setup({ load: loadWith(WITH_SUBAGENT) })
    await screen.findByText('list files')
    fireEvent.click(screen.getByRole('switch', { name: t('mode') }))
    fireEvent.click(within(row(2)).getByRole('checkbox', { name: t('select') }))
    fireEvent.click(within(row(10)).getByRole('button', { name: t('placeAfter') }))
    expect(shownSeqs()).toEqual([0, 4, 6, 8, 10, 2])
    fireEvent.click(within(row(8)).getByRole('button', { name: t('edit') }))
    fireEvent.click(within(row(8)).getByRole('button', { name: t('cancel') }))
    expect(within(row(8)).queryByRole('textbox')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: t('apply') }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getAllByRole('button', { name: t('cancel') }).at(-1)!)
    expect(store.getSnapshot().confirm).toBeNull()
    expect(rewrite).not.toHaveBeenCalled()
  })

  it('inserts an assistant message with thinking only', async () => {
    const { rewrite } = setup()
    await screen.findByText('list files')
    fireEvent.click(screen.getByRole('switch', { name: t('mode') }))
    fireEvent.click(within(row(6)).getByRole('button', { name: t('insertAfter') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('insert.assistant') }))
    fireEvent.change(within(row(6)).getByRole('textbox', { name: t('block.reasoning') }), { target: { value: 'hmm' } })
    fireEvent.click(within(row(6)).getByRole('button', { name: t('stage') }))
    fireEvent.click(within(row(6)).getByRole('button', { name: t('insertAfter') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('insert.toolResult') }))
    fireEvent.click(within(row(6)).getByRole('checkbox', { name: t('insert.isError') }))
    fireEvent.click(within(row(6)).getByRole('button', { name: t('cancel') }))
    fireEvent.click(screen.getByRole('button', { name: t('apply') }))
    await confirm()
    await waitFor(() => { expect(rewrite).toHaveBeenCalledOnce() })
    expect(rewrite).toHaveBeenCalledWith(expect.objectContaining({
      edits: [{ kind: 'insert', afterSeq: 6, message: { role: 'assistant', content: [{ type: 'reasoning', text: 'hmm' }] } }],
    }))
  })

  it('closes the insert and delete menus without choosing', async () => {
    setup()
    await screen.findByText('list files')
    fireEvent.click(screen.getByRole('switch', { name: t('mode') }))
    fireEvent.click(within(row(2)).getByRole('button', { name: t('insertAfter') }))
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(within(row(4)).getByRole('button', { name: t('delete') }))
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

describe('ContextView links outside turns', () => {
  it('jumps between a call and its result before the first prompt, lists an unanswered call, and opens the request header', async () => {
    setup({ load: () => Promise.resolve({ ok: true as const, value: {
      ...CONTEXT,
      messages: [
        CONTEXT.messages[0]!,
        { seq: 1, event: 'assistant/message', time: 1500, role: 'assistant', origin: 'main', sourceKind: 'model', content: [
          { type: 'tool-call', id: 'early', name: 'bash', arguments: '{}' },
          { type: 'tool-call', id: 'open', name: 'bash', arguments: '{}' },
        ] },
        { seq: 3, event: 'tool/result', time: 1600, role: 'tool', origin: 'main', sourceKind: 'tool', toolCallId: 'early', content: [{ type: 'text', text: 'ok' }] },
      ],
    } }) })
    await screen.findByText('ok')
    expect(within(row(1)).getAllByRole('button', { name: /Go to tool result/ })).toHaveLength(1)
    fireEvent.click(within(row(3)).getByRole('button', { name: t('toCallLabel', { id: 'early' }) }))
    expect(scrollIntoView).toHaveBeenCalled()
    fireEvent.click(screen.getByText(t('request')))
    expect(screen.getByText(t('request')).closest('details')?.open).toBe(true)
    expect(jsonTreeLabels(t).copyButtonTitle('Copy')).toBe(t('copy.optionsHint', { action: 'Copy' }))
  })

  it('unfolds a later turn that holds the linked result', async () => {
    setup({ load: () => Promise.resolve({ ok: true as const, value: {
      ...CONTEXT,
      messages: [
        CONTEXT.messages[0]!,
        CONTEXT.messages[1]!,
        { seq: 4, event: 'assistant/message', time: 3000, role: 'assistant', origin: 'main', sourceKind: 'model', content: [{ type: 'tool-call', id: 'late', name: 'bash', arguments: '{}' }] },
        { seq: 6, event: 'user/message', time: 4000, role: 'user', origin: 'main', sourceKind: 'user', content: [{ type: 'text', text: 'meanwhile' }] },
        { seq: 8, event: 'tool/result', time: 5000, role: 'tool', origin: 'main', sourceKind: 'tool', toolCallId: 'late', content: [{ type: 'text', text: 'finally' }] },
      ],
    } }) })
    await screen.findByText('finally')
    fireEvent.click(within(row(6)).getByRole('button', { name: t('foldTurn') }))
    expect(screen.queryByText('finally')).toBeNull()
    fireEvent.click(within(row(4)).getByRole('button', { name: t('toResultLabel', { id: 'late' }) }))
    expect(await screen.findByText('finally')).toBeTruthy()
  })
})
