// @vitest-environment jsdom
/** Drafts 设置页：两项设置，草稿列表的搜索、勾选、打开、复制和删除。 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { en as common } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { DraftsSection, type DraftsSectionProps } from '../src/client/drafts/DraftsSection.tsx'
import type { SavedDraft } from '../src/client/drafts/library.ts'
import { en, zh } from '../src/client/drafts/locales.ts'
import { savedDraft, sessionList, sessionRow, workspaceList } from './draft-rows-fixture.client.ts'

const NOW = Date.UTC(2026, 9, 10, 12)
const HOUR = 3_600_000

const reference = { source: 'reference', ref: '@a', label: 'a', clipboardText: '@a', offset: 0, length: 2 }
const DRAFTS: readonly SavedDraft[] = [
  savedDraft('blank', 'Plan the release', NOW - HOUR, 2),
  savedDraft('chat', { text: '@a and more', references: [reference], quotes: [{ offset: 2, length: 4, text: 'and' }] }, NOW - 48 * HOUR),
  savedDraft('old', 'An archived thought'),
  savedDraft('other', 'Fix the parser', NOW),
  savedDraft('gone', 'Left behind', NOW - 2 * HOUR),
]
const SENDING = savedDraft('sent', 'On its way', NOW - 3 * HOUR, 0, true)
const SESSIONS = sessionList([sessionRow('blank', { blank: true }), sessionRow('chat'), sessionRow('old'), sessionRow('other'), sessionRow('sent')])
const WORKSPACES = workspaceList({ alpha: ['blank', 'chat', 'old', 'sent'], beta: ['other'] }, ['old'])

function bench({ drafts = DRAFTS, separate = false, confirm = true, failed = false, kept = [] as readonly string[], ready = true } = {}) {
  const library = createSnapshotStore(drafts)
  const lists = { sessions: createSnapshotStore(SESSIONS), workspaces: createSnapshotStore({ ...WORKSPACES, phase: ready ? 'ready' as const : 'pending' as const }) }
  const calls = {
    setPreference: vi.fn(), openDraft: vi.fn(), close: vi.fn(),
    removeDrafts: vi.fn((ids: readonly SessionId[]): readonly SessionId[] => {
      library.set(library.getSnapshot().filter(({ sessionId }) => !ids.includes(sessionId) || kept.includes(sessionId)))
      return ids.filter(id => kept.includes(id))
    }),
  }
  const props = {
    ...calls, t: makeTranslate(en, common),
    useDrafts: bindSnapshotSelector(library), useSeparate: bindSnapshotSelector(createSnapshotStore(separate)),
    useConfirm: bindSnapshotSelector(createSnapshotStore(confirm)), useFailed: bindSnapshotSelector(createSnapshotStore(failed)),
    useLocale: bindSnapshotSelector(createSnapshotStore({ active: 'en' })),
    useSessions: bindSnapshotSelector(lists.sessions), useWorkspaces: bindSnapshotSelector(lists.workspaces),
  } as never as DraftsSectionProps
  render(<DraftsSection {...props} />)
  return { ...calls, library }
}

const rows = (): string[] => screen.queryAllByRole('listitem').map(row => row.dataset['draft']!)
const picked = (): string[] => screen.queryAllByRole('listitem').filter(row => row.dataset['picked'] !== undefined).map(row => row.dataset['draft']!)
const row = (key: string): HTMLElement => screen.getAllByRole('listitem').find(item => item.dataset['draft'] === key)!
const group = (name: string): HTMLElement => screen.getByRole('region', { name })
const search = (): HTMLElement => screen.getByRole('textbox', { name: en['list.search'] })
const press = (target: HTMLElement, name: string): void => { fireEvent.click(within(target).getByRole('button', { name })) }
/** 点一行的复选框。 */
const tick = (key: string, shiftKey = false): void => { fireEvent.click(within(row(key)).getByRole('checkbox'), { shiftKey }) }
const confirmIn = (title: string): void => {
  fireEvent.click(within(screen.getByRole('dialog', { name: title })).getByRole('button', { name: common.delete }))
}

/** 等剪贴板写入的结果显示出来。 */
const settled = (): Promise<void> => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0) }) })

const writeText = vi.fn(() => Promise.resolve())

beforeAll(() => { Element.prototype.scrollIntoView = vi.fn() })
beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
})
afterEach(() => {
  cleanup()
  writeText.mockClear()
  Reflect.deleteProperty(navigator, 'clipboard')
  vi.useRealTimers()
})

describe('DraftsSection', () => {
  it('writes each setting on change and warns while nothing is asked before deleting', () => {
    const { setPreference } = bench()
    expect(screen.getByRole('button', { name: en['separate.title'], description: en['separate.hint'] })).toBeTruthy()
    fireEvent.click(screen.getByRole('switch', { name: en['separate.title'] }))
    fireEvent.click(screen.getByRole('switch', { name: en['confirm.title'] }))
    expect(setPreference.mock.calls).toEqual([['separateWorkspaceDrafts', true], ['confirmDraftRemoval', false]])
    expect(screen.queryByText(en['confirm.off'])).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText(en.footer)).toBeTruthy()
  })

  it('reports a setting that was not saved', () => {
    bench({ confirm: false, failed: true })
    expect(screen.getByRole('alert').textContent).toBe(en.saveFailed)
    expect(screen.getByRole('switch', { name: en['confirm.title'], description: en['confirm.off'] })).toBeTruthy()
  })

  it('waits for the Session and Workspace lists', () => {
    bench({ ready: false })
    expect(screen.getByRole('status', { name: common.loading })).toBeTruthy()
    expect(screen.queryByRole('region', { name: en.saved })).toBeNull()
  })

  it('says so when nothing is saved', () => {
    const { library } = bench({ drafts: [] })
    expect(screen.getByText(en['empty.title'])).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
    act(() => { library.set(DRAFTS.slice(0, 1)) })
    expect(rows()).toEqual(['blank'])
  })

  it('lists drafts under their Workspaces with the Session, the last edit, and the attachments', () => {
    bench({ drafts: [...DRAFTS, savedDraft('older', 'Last year', Date.UTC(2025, 8, 21, 12)), savedDraft('recent', 'Last month', Date.UTC(2026, 8, 21, 12)), SENDING] })
    expect(rows()).toEqual(['blank', 'sent', 'chat', 'old', 'other', 'gone', 'recent', 'older'])
    const shown = (key: string): (string | null)[] => [...row(key).querySelectorAll('span')].filter(part => part.childElementCount === 0).map(part => part.textContent).filter(Boolean)
    expect(shown('blank')).toEqual(['Select “Plan the release”', 'Plan the release', '1 hour ago'])
    expect(within(row('blank')).getByRole('img', { name: 'Attachments: 2' }).textContent).toBe('2')
    expect(shown('chat').slice(1)).toEqual(['a more', 'Title chat', '2 days ago'])
    expect(shown('old').slice(1)).toEqual(['An archived thought', 'Title old', en['row.archived']])
    expect(shown('other').slice(1)).toEqual(['Fix the parser', 'Title other', 'now'])
    expect(shown('sent').slice(1)).toEqual(['On its way', 'Title sent', '3 hours ago', en['row.sending']])
    expect(shown('recent').slice(1)).toEqual(['Last month', 'Sep 21'])
    expect(shown('older').slice(1)).toEqual(['Last year', 'Sep 21, 2025'])
    expect(within(row('other')).getByTitle('Last edited Oct 10, 2026', { exact: false })).toBeTruthy()
  })

  it('searches text, Session titles, and Workspace names', () => {
    bench()
    const find = (query: string): string[] => {
      fireEvent.change(search(), { target: { value: query } })
      return rows()
    }
    expect(find('parser')).toEqual(['other'])
    expect(find('title chat')).toEqual(['chat'])
    expect(find('beta')).toEqual(['other'])
    expect(find('nothing like it')).toEqual([])
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: en['list.selectAll'] }).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: en['list.clearSearch'] }))
    expect(rows()).toHaveLength(5)
    expect(document.activeElement).toBe(search())
  })

  it('opens the Session of a draft from its text or its button, and leaves the page', () => {
    const { openDraft, close } = bench()
    fireEvent.click(screen.getByText('Plan the release'))
    press(row('other'), en['row.open'])
    expect(openDraft.mock.calls).toEqual([['blank'], ['other']])
    expect(close).toHaveBeenCalledTimes(2)
    // 归档的和已不存在的会话打不开，草稿仍可复制和删除。
    for (const key of ['old', 'gone']) {
      expect(within(row(key)).getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual([common.copy, common.delete])
    }
    expect(within(group(en['group.missing'])).getByRole('button', { description: en['group.missingHint'] })).toBeTruthy()
  })

  it('folds a group', () => {
    bench()
    const heading = within(group('alpha')).getByRole('button', { name: /^alpha/u })
    fireEvent.click(heading)
    expect(heading.getAttribute('aria-expanded')).toBe('false')
    expect(rows()).toEqual(['other', 'gone'])
    fireEvent.click(heading)
    expect(rows()).toHaveLength(5)
  })

  it('copies one draft, a whole group, and the picked drafts', async () => {
    bench()
    press(row('blank'), common.copy)
    await settled()
    expect(writeText).toHaveBeenLastCalledWith('Plan the release')
    expect(screen.getByText(common.copied)).toBeTruthy()
    press(group('alpha'), en['group.copy'])
    await settled()
    expect(writeText).toHaveBeenLastCalledWith('Plan the release\n\n---\n\n@a and more\n\n---\n\nAn archived thought')
    expect(screen.getByText('Copied: 3')).toBeTruthy()
    tick('other')
    tick('gone')
    const toolbar = screen.getByRole('toolbar', { name: en['list.picked'] })
    expect(within(toolbar).getByRole('status').textContent).toBe('2 selected')
    writeText.mockRejectedValueOnce(new Error('denied'))
    press(toolbar, common.copy)
    await settled()
    expect(writeText).toHaveBeenLastCalledWith('Fix the parser\n\n---\n\nLeft behind')
    expect(screen.getByText(common['copy.failed'])).toBeTruthy()
  })

  it('picks single drafts, a run with Shift, a group, and everything', () => {
    bench({ drafts: [...DRAFTS, SENDING] })
    tick('blank', true)
    tick('blank')
    expect(picked()).toEqual([])
    tick('other')
    tick('chat', true)
    // 正在发送的草稿不会被连选进来。
    expect(picked()).toEqual(['chat', 'old', 'other'])
    const box = within(group('alpha')).getByRole<HTMLInputElement>('checkbox', { name: 'Select all in “alpha”' })
    expect(box.indeterminate).toBe(true)
    fireEvent.click(box)
    expect(picked()).toEqual(['blank', 'chat', 'old', 'other'])
    fireEvent.click(box)
    expect(picked()).toEqual(['other'])
    const all = screen.getByRole('checkbox', { name: en['list.selectAll'] })
    fireEvent.click(all)
    expect(picked()).toEqual(['blank', 'chat', 'old', 'other', 'gone'])
    press(screen.getByRole('toolbar'), en['list.clear'])
    expect(picked()).toEqual([])
    // 折叠的组不参与连选。
    tick('blank')
    fireEvent.click(within(group('beta')).getByRole('button', { name: /^beta/u }))
    tick('gone', true)
    fireEvent.click(within(group('beta')).getByRole('button', { name: /^beta/u }))
    expect(picked()).toEqual(['blank', 'chat', 'old', 'gone'])
  })

  it('extends a run when Shift is held on the mark beside the text', () => {
    bench({ drafts: [...DRAFTS, SENDING] })
    const mark = (key: string): HTMLElement => within(row(key)).getByRole('checkbox').closest('label')!
    fireEvent.click(mark('blank'))
    fireEvent.click(mark('old'), { shiftKey: true })
    expect(picked()).toEqual(['blank', 'chat', 'old'])
    fireEvent.click(mark('sent'), { shiftKey: true })
    expect(picked()).toEqual(['blank', 'chat', 'old'])
  })

  it('works from the keyboard: Space picks, Ctrl or Cmd+A picks all, Escape backs out one step', () => {
    const { openDraft } = bench({ drafts: [...DRAFTS, SENDING] })
    const outer = vi.fn()
    document.addEventListener('keydown', outer)
    const text = (words: string): HTMLElement => screen.getByText(words).closest('button')!
    fireEvent.keyDown(text('Plan the release'), { key: ' ' })
    fireEvent.keyDown(text('Fix the parser'), { key: ' ', shiftKey: true })
    expect(fireEvent.keyUp(text('Fix the parser'), { key: ' ' })).toBe(false)
    fireEvent.keyUp(text('Fix the parser'), { key: 'Enter' })
    fireEvent.keyDown(text('Plan the release'), { key: 'Enter' })
    fireEvent.keyDown(text('On its way'), { key: ' ' })
    expect(picked()).toEqual(['blank', 'chat', 'old', 'other'])
    expect(openDraft).not.toHaveBeenCalled()
    const list = screen.getByRole('region', { name: en.saved })
    fireEvent.keyDown(list, { key: 'a', ctrlKey: true })
    expect(picked()).toHaveLength(5)
    fireEvent.keyDown(list, { key: 'A', metaKey: true })
    expect(picked()).toEqual([])
    fireEvent.keyDown(list, { key: 'a', metaKey: true, altKey: true })
    expect(fireEvent.keyDown(search(), { key: 'a', ctrlKey: true })).toBe(true)
    expect(picked()).toEqual([])

    tick('blank')
    fireEvent.change(search(), { target: { value: 'plan' } })
    outer.mockClear()
    fireEvent.keyDown(search(), { key: 'Escape' })
    expect(rows()).toHaveLength(6)
    expect(picked()).toEqual(['blank'])
    fireEvent.keyDown(search(), { key: 'Escape' })
    expect(picked()).toEqual([])
    expect(outer).not.toHaveBeenCalled()
    fireEvent.keyDown(search(), { key: 'Escape' })
    expect(outer).toHaveBeenCalledOnce()
    document.removeEventListener('keydown', outer)
  })

  it('asks before deleting and keeps everything when the answer is no', () => {
    const { removeDrafts } = bench()
    press(row('blank'), common.delete)
    const dialog = screen.getByRole('dialog', { name: en['remove.one'] })
    expect(within(dialog).getByText(en['remove.description'])).toBeTruthy()
    press(dialog, common.cancel)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(removeDrafts).not.toHaveBeenCalled()
    press(row('blank'), common.delete)
    confirmIn(en['remove.one'])
    expect(removeDrafts).toHaveBeenCalledExactlyOnceWith(['blank'])
    expect(rows()).not.toContain('blank')
    expect(screen.getByText('Deleted: 1')).toBeTruthy()
  })

  it('deletes the picked drafts together', () => {
    const { removeDrafts } = bench()
    tick('blank')
    tick('other')
    press(screen.getByRole('toolbar', { name: en['list.picked'] }), common.delete)
    confirmIn('Delete 2 drafts?')
    expect(removeDrafts).toHaveBeenCalledExactlyOnceWith(['blank', 'other'])
    expect(screen.queryByRole('toolbar')).toBeNull()
  })

  it('clears a workspace, but only what a search shows', () => {
    const { removeDrafts } = bench()
    fireEvent.change(search(), { target: { value: 'title' } })
    expect(rows()).toEqual(['chat', 'old', 'other'])
    expect(within(group('alpha')).queryByRole('button', { name: en['group.clear'] })).toBeNull()
    press(group('alpha'), en['group.delete'])
    expect(screen.getByRole('dialog', { name: 'Delete 2 drafts?' })).toBeTruthy()
    press(screen.getByRole('dialog'), common.cancel)
    fireEvent.change(search(), { target: { value: '' } })
    press(group('alpha'), en['group.clear'])
    confirmIn('Clear 3 drafts in “alpha”?')
    expect(removeDrafts).toHaveBeenCalledExactlyOnceWith(['blank', 'chat', 'old'])
    expect(rows()).toEqual(['other', 'gone'])
  })

  it('skips the drafts that are being sent and says how many stayed', () => {
    vi.useFakeTimers({ now: NOW })
    const { removeDrafts, library } = bench({ drafts: [...DRAFTS, SENDING], kept: ['chat'] })
    expect(within(row('sent')).getByRole<HTMLInputElement>('checkbox').disabled).toBe(true)
    expect(within(row('sent')).getByRole<HTMLButtonElement>('button', { name: en['row.sendingHint'] }).disabled).toBe(true)
    // chat 在确认期间开始发送，由草稿库拒绝。
    press(group('alpha'), en['group.clear'])
    confirmIn('Clear 3 drafts in “alpha”?')
    expect(removeDrafts).toHaveBeenCalledExactlyOnceWith(['blank', 'chat', 'old'])
    expect(rows()).toEqual(['sent', 'chat', 'other', 'gone'])
    expect(screen.getByText('Deleted: 2. Not deleted because they are being sent: 2')).toBeTruthy()
    act(() => { vi.advanceTimersByTime(10_000) })
    expect(screen.queryByText(/^Deleted: /u)).toBeNull()
    press(row('chat'), common.delete)
    confirmIn(en['remove.one'])
    expect(screen.getByText('Not deleted because they are being sent: 1')).toBeTruthy()
    act(() => { library.set([SENDING]) })
    // 组里只剩发送中的草稿时，组的删除按钮也不能用。
    const [ofGroup] = within(group('alpha')).getAllByRole<HTMLButtonElement>('button', { name: en['row.sendingHint'] })
    expect(ofGroup!.disabled).toBe(true)
  })

  it('deletes at once while the confirmation is off, and keeps keyboard focus in the list', () => {
    const { removeDrafts } = bench({ confirm: false })
    press(row('blank'), common.delete)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(removeDrafts).toHaveBeenCalledExactlyOnceWith(['blank'])
    expect(document.activeElement).toBe(screen.getByRole('region', { name: en.saved }))
  })

  it('follows drafts that change elsewhere and forgets the picks that left', () => {
    const { library } = bench()
    tick('other')
    tick('blank')
    act(() => { library.set([savedDraft('blank', 'Rewritten elsewhere', NOW), ...DRAFTS.slice(1, 3)]) })
    expect(picked()).toEqual(['blank'])
    expect(screen.getByRole('status').textContent).toBe('1 selected')
    // 同一会话之后写下的新草稿不沿用从前的勾选。
    act(() => { library.set(DRAFTS) })
    expect(picked()).toEqual(['blank'])
    act(() => { library.set([]) })
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('has the same copy in every language', () => {
    expect(Object.keys(en)).toEqual(Object.keys(zh))
  })
})
