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
import { ContextView } from '../src/client/ContextView.tsx'
import {
  blocksText, draftEdits, draftThrough, EMPTY_DRAFT, parseContextBlocks, previewText, toEditBlocks,
} from '../src/client/context-content.ts'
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

function setup(options: { running?: boolean; access?: boolean; load?: ComponentProps<typeof ContextView>['load'] } = {}) {
  const load = vi.fn(options.load ?? (() => Promise.resolve({ ok: true as const, value: CONTEXT })))
  const rewrite = vi.fn(() => Promise.resolve({ ok: true as const, value: { sessionId: 's1', cursor: 3 } }))
  const forkAt = vi.fn()
  const props = {
    useSession: (select: (snapshot: { running: boolean }) => unknown) => select({ running: options.running ?? false }),
    useTrajectory: (select: (snapshot: { eventNodes: readonly { seq: number }[] }) => unknown) => select({ eventNodes: [{ seq: 9 }] }),
    useAccess: () => options.access ?? true,
    load,
    rewrite,
    forkAt,
    t,
  } as never as ComponentProps<typeof ContextView>
  render(<ContextView {...props} />)
  return { load, rewrite, forkAt }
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

async function confirm(): Promise<void> {
  fireEvent.click(await screen.findByRole('checkbox', { name: t('context.acknowledge') }))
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
    expect(within(row(6)).getByText(t('context.toolError'))).toBeTruthy()
    expect(screen.getByText(t('context.cursor', { seq: '9' }))).toBeTruthy()
    expect(screen.queryByText(t('context.promptChanges'))).toBeNull()
  })

  it('owns its scroller and elects the composer overlay, so the Chat width handles stay off it', async () => {
    setup()
    await screen.findByText('list files')
    expect(document.querySelector('[data-context-view][data-conversation-composer-overlay]')).toBeTruthy()
  })

  it('forks after any message without edit mode', async () => {
    const { forkAt } = setup()
    await screen.findByText('list files')
    fireEvent.click(within(row(4)).getByRole('button', { name: t('context.fork') }))
    expect(forkAt).toHaveBeenCalledWith(4)
  })

  it('hides edit mode and fork without access', async () => {
    setup({ access: false })
    await screen.findByText('list files')
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.queryByRole('button', { name: t('context.fork') })).toBeNull()
  })

  it('stages a content edit and applies it as one rewrite through the cursor', async () => {
    const { rewrite, load } = setup()
    await screen.findByText('list files')
    fireEvent.click(screen.getByRole('switch', { name: t('context.editMode') }))
    fireEvent.click(within(row(2)).getByRole('button', { name: t('context.edit') }))
    fireEvent.change(within(row(2)).getByRole('textbox', { name: t('context.editText') }), { target: { value: 'list hidden files' } })
    fireEvent.click(within(row(2)).getByRole('button', { name: t('context.stage') }))
    expect(within(row(2)).getByText(t('context.edited'))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: t('context.apply') }))
    await confirm()
    await waitFor(() => { expect(rewrite).toHaveBeenCalledOnce() })
    expect(rewrite).toHaveBeenCalledWith({
      expectedCursor: 9,
      throughSeq: 9,
      edits: [{ kind: 'replace-content', seq: 2, content: [{ type: 'text', text: 'list hidden files' }] }],
      interrupt: false,
      resume: false,
    })
    await waitFor(() => { expect(load).toHaveBeenCalledTimes(2) })
  })

  it('restarts from a message with only the staged changes it keeps, interrupting a running Session', async () => {
    const { rewrite } = setup({ running: true })
    await screen.findByText('list files')
    fireEvent.click(screen.getByRole('switch', { name: t('context.editMode') }))
    fireEvent.click(within(row(6)).getByRole('button', { name: t('context.delete') }))
    fireEvent.click(within(row(2)).getByRole('button', { name: t('context.insertAfter') }))
    const editor = within(row(2)).getByRole('textbox', { name: t('context.insertAfter') })
    fireEvent.change(editor, { target: { value: 'count them too' } })
    fireEvent.keyDown(editor, { key: 'Enter' })
    expect(within(row(2)).getByText('count them too')).toBeTruthy()
    fireEvent.click(within(row(4)).getByRole('button', { name: t('context.restartHere') }))
    await confirm()
    await waitFor(() => { expect(rewrite).toHaveBeenCalledOnce() })
    expect(rewrite).toHaveBeenCalledWith({
      expectedCursor: 9,
      throughSeq: 4,
      edits: [{ kind: 'insert-user', afterSeq: 2, content: [{ type: 'text', text: 'count them too' }] }],
      interrupt: true,
      resume: true,
    })
  })

  it('reports a failed load in place', async () => {
    setup({ load: () => Promise.resolve({ ok: false as const, error: { code: 'session/not-found', message: 'gone' } as never }) })
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', t('context.error', { message: 'gone' }))
  })

  it('counts the staged changes beside the apply action', async () => {
    setup()
    await screen.findByText('list files')
    fireEvent.click(screen.getByRole('switch', { name: t('context.editMode') }))
    fireEvent.click(within(row(6)).getByRole('button', { name: t('context.delete') }))
    expect(screen.getByText(t('context.staged', { count: '1' }))).toBeTruthy()
    fireEvent.click(within(row(4)).getByRole('button', { name: t('context.delete') }))
    expect(screen.getByText(t('context.staged', { count: '2' }))).toBeTruthy()
  })

  it('collapses a long message to its first lines until expanded', async () => {
    const long = Array.from({ length: 20 }, (_, index) => `line ${String(index + 1)}`).join('\n')
    setup({
      load: () => Promise.resolve({
        ok: true as const,
        value: { ...CONTEXT, messages: [{ seq: 2, event: 'user/message', time: 2000, role: 'user', sourceKind: 'user', content: [{ type: 'text', text: long }] }] },
      }),
    })
    const more = await screen.findByRole('button', { name: t('context.showMore') })
    expect(screen.queryByText(/line 20/u)).toBeNull()
    fireEvent.click(more)
    expect(screen.getByText(/line 20/u)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: t('context.showLess') }))
    expect(screen.queryByText(/line 20/u)).toBeNull()
  })

  it('discards staged changes when edit mode turns off', async () => {
    setup()
    await screen.findByText('list files')
    const toggle = screen.getByRole('switch', { name: t('context.editMode') })
    fireEvent.click(toggle)
    fireEvent.click(within(row(6)).getByRole('button', { name: t('context.delete') }))
    expect(screen.getByRole('button', { name: t('context.apply') })).toBeTruthy()
    fireEvent.click(toggle)
    expect(screen.queryByRole('button', { name: t('context.apply') })).toBeNull()
    expect(screen.queryByText(t('context.deleted'))).toBeNull()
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
    fireEvent.click(screen.getByRole('button', { name: t('context.orderBy', { order: t('context.orderModel') }) }))
    expect(shownSeqs()).toEqual([6, 4, 2, 12])
    expect(screen.getByRole('button', { name: t('context.orderBy', { order: t('context.orderReversed') }) })).toBeTruthy()
  })

  it('renders staged inserts where they fall in either order', async () => {
    setup()
    await screen.findByText('list files')
    fireEvent.click(screen.getByRole('switch', { name: t('context.editMode') }))
    for (const text of ['first insert', 'second insert']) {
      fireEvent.click(within(row(2)).getByRole('button', { name: t('context.insertAfter') }))
      const editor = within(row(2)).getByRole('textbox', { name: t('context.insertAfter') })
      fireEvent.change(editor, { target: { value: text } })
      fireEvent.keyDown(editor, { key: 'Enter' })
    }
    const follows = (earlier: string, later: string): boolean =>
      (within(row(2)).getByText(earlier).compareDocumentPosition(within(row(2)).getByText(later)) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    expect(follows('list files', 'first insert')).toBe(true)
    expect(follows('first insert', 'second insert')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: t('context.orderBy', { order: t('context.orderModel') }) }))
    expect(follows('second insert', 'first insert')).toBe(true)
    expect(follows('first insert', 'list files')).toBe(true)
  })

  it('filters by any selection of message types and origins, and clears the filter', async () => {
    setup({ load: loadWith(WITH_SUBAGENT) })
    await screen.findByText('list files')
    expect(within(row(8)).getByText(t('context.origin.subagent'))).toBeTruthy()
    expect(within(row(2)).queryByText(t('context.origin.subagent'))).toBeNull()
    chooseMenuItem(t('context.filter'), t('kind.tool'))
    expect(shownSeqs()).toEqual([6])
    chooseMenuItem(t('context.filter'), t('kind.user'))
    expect(shownSeqs()).toEqual([2, 6, 8, 10])
    chooseMenuItem(t('context.filter'), t('context.origin.subagent'))
    expect(shownSeqs()).toEqual([8])
    expect(screen.getByRole('button', { name: t('context.filterCount', { count: '3' }) })).toBeTruthy()
    chooseMenuItem(t('context.filter'), t('kind.user'))
    expect(screen.queryAllByRole('listitem')).toHaveLength(0)
    expect(screen.getByText(t('context.noMatches'))).toBeTruthy()
    chooseMenuItem(t('context.filter'), t('context.filterClear'))
    expect(shownSeqs()).toEqual([0, 2, 4, 6, 8, 10])
  })

  it('folds one message to a one-line preview and unfolds it', async () => {
    setup()
    await screen.findByText('list files')
    fireEvent.click(within(row(4)).getByRole('button', { name: t('context.foldMessage') }))
    expect(within(row(4)).queryByText('{"cmd":"ls"}')).toBeNull()
    expect(within(row(4)).getByText(/bash\(\{"cmd":"ls"\}\)/u)).toBeTruthy()
    fireEvent.click(within(row(4)).getByRole('button', { name: t('context.unfoldMessage') }))
    expect(within(row(4)).getByText('{"cmd":"ls"}')).toBeTruthy()
  })

  it('folds every message, every message of a type, or only thinking', async () => {
    setup()
    await screen.findByText('list files')
    chooseMenuItem(t('context.fold'), t('context.foldAll'))
    expect(screen.getAllByRole('button', { name: t('context.unfoldMessage') })).toHaveLength(4)
    chooseMenuItem(t('context.fold'), t('context.unfoldAll'))
    expect(screen.queryByRole('button', { name: t('context.unfoldMessage') })).toBeNull()
    chooseMenuItem(t('context.fold'), t('kind.assistant'))
    expect(within(row(4)).getByRole('button', { name: t('context.unfoldMessage') })).toBeTruthy()
    expect(within(row(2)).getByRole('button', { name: t('context.foldMessage') })).toBeTruthy()
    chooseMenuItem(t('context.fold'), t('kind.assistant'))
    expect(within(row(4)).getByRole('button', { name: t('context.foldMessage') })).toBeTruthy()
    chooseMenuItem(t('context.fold'), t('context.foldReasoning'))
    expect(within(row(4)).queryByText('use ls')).toBeNull()
    expect(within(row(4)).getByText('{"cmd":"ls"}')).toBeTruthy()
    fireEvent.click(within(row(4)).getByRole('button', { name: t('context.reasoning') }))
    expect(within(row(4)).getByText('use ls')).toBeTruthy()
    chooseMenuItem(t('context.fold'), t('context.foldReasoning'))
    expect(within(row(4)).getByText('use ls')).toBeTruthy()
  })

  it('folds a turn from a human prompt up to the next one, keeping notices inside the turn', async () => {
    setup({ load: loadWith(WITH_SUBAGENT) })
    await screen.findByText('list files')
    expect(within(row(8)).queryByRole('button', { name: t('context.foldTurn') })).toBeNull()
    fireEvent.click(within(row(2)).getByRole('button', { name: t('context.foldTurn') }))
    expect(shownSeqs()).toEqual([0, 2, 10])
    fireEvent.click(within(row(2)).getByRole('button', { name: t('context.turnFolded', { count: '3' }) }))
    expect(shownSeqs()).toEqual([0, 2, 4, 6, 8, 10])
  })

  it('clears seq-keyed folds after an applied rewrite renumbers the log', async () => {
    const { rewrite, load } = setup()
    await screen.findByText('list files')
    fireEvent.click(within(row(2)).getByRole('button', { name: t('context.foldTurn') }))
    fireEvent.click(within(row(0)).getByRole('button', { name: t('context.foldMessage') }))
    fireEvent.click(screen.getByRole('switch', { name: t('context.editMode') }))
    fireEvent.click(within(row(2)).getByRole('button', { name: t('context.delete') }))
    fireEvent.click(screen.getByRole('button', { name: t('context.apply') }))
    await confirm()
    await waitFor(() => { expect(rewrite).toHaveBeenCalledOnce() })
    await waitFor(() => { expect(load).toHaveBeenCalledTimes(2) })
    expect(shownSeqs()).toEqual([0, 2, 4, 6])
    expect(within(row(0)).getByRole('button', { name: t('context.foldMessage') })).toBeTruthy()
  })

  it('links a tool call to its result and back, revealing a folded or filtered target', async () => {
    setup()
    await screen.findByText('list files')
    fireEvent.click(within(row(2)).getByRole('button', { name: t('context.foldTurn') }))
    fireEvent.click(within(row(2)).getByRole('button', { name: t('context.unfoldTurn') }))
    chooseMenuItem(t('context.filter'), t('kind.assistant'))
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    fireEvent.click(within(row(4)).getByRole('button', { name: t('context.toResultLabel', { id: 'call-1' }) }))
    expect(row(6).hasAttribute('data-highlighted')).toBe(true)
    expect(document.activeElement).toBe(row(6))
    expect(scrollIntoView).toHaveBeenCalledOnce()
    fireEvent.click(within(row(4)).getByRole('button', { name: t('context.foldMessage') }))
    fireEvent.click(within(row(6)).getByRole('button', { name: t('context.toCallLabel', { id: 'call-1' }) }))
    expect(row(4).hasAttribute('data-highlighted')).toBe(true)
    expect(within(row(4)).getByText('{"cmd":"ls"}')).toBeTruthy()
  })

  it('keeps the call-to-result link in the header of a folded call', async () => {
    setup()
    await screen.findByText('list files')
    fireEvent.click(within(row(4)).getByRole('button', { name: t('context.foldMessage') }))
    const link = within(row(4)).getByRole('button', { name: t('context.toResultLabel', { id: 'call-1' }) })
    expect(link.textContent).toBe(t('context.toResult', { name: 'bash' }))
    fireEvent.click(link)
    expect(row(6).hasAttribute('data-highlighted')).toBe(true)
  })

  it('clears a link highlight after a moment', async () => {
    setup()
    await screen.findByText('list files')
    vi.useFakeTimers()
    try {
      fireEvent.click(within(row(4)).getByRole('button', { name: t('context.toResultLabel', { id: 'call-1' }) }))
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
    fireEvent.click(screen.getByRole('switch', { name: t('context.editMode') }))
    fireEvent.click(within(row(6)).getByRole('button', { name: t('context.delete') }))
    chooseMenuItem(t('context.filter'), t('kind.user'))
    expect(shownSeqs()).toEqual([2])
    fireEvent.click(within(row(2)).getByRole('button', { name: t('context.foldMessage') }))
    fireEvent.click(within(row(2)).getByRole('button', { name: t('context.edit') }))
    fireEvent.change(within(row(2)).getByRole('textbox', { name: t('context.editText') }), { target: { value: 'list all' } })
    fireEvent.click(within(row(2)).getByRole('button', { name: t('context.stage') }))
    fireEvent.click(screen.getByRole('button', { name: t('context.apply') }))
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

describe('context content', () => {
  it('previews long text by lines, then by characters', () => {
    expect(previewText('short')).toBeUndefined()
    const lines = Array.from({ length: 13 }, (_, index) => String(index)).join('\n')
    expect(previewText(lines)).toBe(`${lines.split('\n').slice(0, 12).join('\n')}…`)
    expect(previewText('x'.repeat(1201))).toBe(`${'x'.repeat(1200)}…`)
    expect(previewText(`${'a\n'.repeat(11)}\n\nrest`)).toBe(`${'a\n'.repeat(10)}a…`)
  })


  it('parses known blocks and keeps the rest as opaque blocks', () => {
    const blocks = parseContextBlocks([
      { type: 'text', text: 'a' },
      { type: 'image', attachment: { id: 'x' } },
      'stray',
      { type: 'tool-call', id: 'c', name: 'n' },
    ])
    expect(blocks.map(block => block.kind)).toEqual(['text', 'other', 'other', 'other'])
    expect(parseContextBlocks('scalar')).toEqual([{ kind: 'other', type: 'content', value: 'scalar' }])
    expect(blocksText(blocks)).toBe('a\n[image]\n[unknown]\n[tool-call]')
    expect(toEditBlocks(blocks)).toEqual([
      { type: 'text', text: 'a' }, { type: 'keep', index: 1 }, { type: 'keep', index: 2 }, { type: 'keep', index: 3 },
    ])
  })

  it('drops replacements of deleted messages and cuts drafts at a seq', () => {
    const draft = {
      replaced: new Map([[2, parseContextBlocks([{ type: 'text', text: 'x' }])], [6, []]]),
      deleted: new Set([6]),
      inserted: [{ afterSeq: 7, text: 'late' }],
    }
    expect(draftEdits(draft)).toEqual([
      { kind: 'replace-content', seq: 2, content: [{ type: 'text', text: 'x' }] },
      { kind: 'delete', seq: 6 },
      { kind: 'insert-user', afterSeq: 7, content: [{ type: 'text', text: 'late' }] },
    ])
    expect(draftEdits(draftThrough(draft, 5))).toEqual([{ kind: 'replace-content', seq: 2, content: [{ type: 'text', text: 'x' }] }])
    expect(draftEdits(EMPTY_DRAFT)).toEqual([])
  })
})
