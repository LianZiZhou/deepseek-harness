// @vitest-environment jsdom
/** 草稿库：枚举、实时更新和删除。 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { DraftSnapshot } from '../src/client/contract/draft-editor.ts'
import { DraftLibrary } from '../src/client/drafts/library.ts'
import { FakeDraftShell } from './draft-shell-fixture.client.ts'

const id = (value: string): SessionId => value as SessionId
const save = (session: string, record: Record<string, unknown>): void => {
  localStorage.setItem(`dsh.conversation.${session}`, JSON.stringify(record))
}
const saved = (session: string): unknown => JSON.parse(localStorage.getItem(`dsh.conversation.${session}`)!)

function bench(shells: Record<string, FakeDraftShell> = {}, isPlacedText: (id: SessionId, draft: DraftSnapshot) => boolean = () => false) {
  const releaseAttachment = vi.fn()
  const library = new DraftLibrary({ live: session => shells[session], releaseAttachment, isPlacedText })
  return { library, releaseAttachment, ids: () => library.getSnapshot().map(draft => draft.sessionId).sort() }
}

beforeEach(() => { localStorage.clear() })
afterEach(() => { localStorage.clear() })

describe('DraftLibrary', () => {
  it('lists stored drafts with the attachments their composers hold, and keeps an unchanged list', () => {
    save('a', { draft: 'one', draftUpdatedAt: 5 })
    save('b', { draft: 'two' })
    const sending = new FakeDraftShell('three')
    sending.phase = 'sending'
    save('c', { draft: 'three' })
    const { library } = bench({ a: new FakeDraftShell('one', ['f1', 'f2']), c: sending })
    const drafts = library.getSnapshot()
    expect(drafts.find(draft => draft.sessionId === id('a'))).toEqual({
      sessionId: 'a', draft: { text: 'one', references: [] }, updatedAt: 5, attachments: 2, sending: false,
    })
    expect(drafts.find(draft => draft.sessionId === id('b'))).toMatchObject({ attachments: 0, sending: false })
    expect(drafts.find(draft => draft.sessionId === id('c'))?.sending).toBe(true)
    expect(library.getSnapshot()).toBe(drafts)
  })

  it('leaves out text that was placed into the composer and not touched', () => {
    save('a', { draft: 'placed' })
    save('b', { draft: 'placed, then edited' })
    expect(bench({}, (_id, draft) => draft.text === 'placed').ids()).toEqual(['b'])
  })

  it('notifies once for the edits of one turn, after they reached the storage', async () => {
    const { library, ids } = bench()
    expect(ids()).toEqual([])
    const listener = vi.fn(() => { expect(ids()).toEqual(['a']) })
    const stop = library.subscribe(listener)
    library.changed()
    library.changed()
    save('a', { draft: 'one' })
    await Promise.resolve()
    expect(listener).toHaveBeenCalledOnce()
    stop()
    library.changed()
    await Promise.resolve()
    expect(listener).toHaveBeenCalledOnce()
  })

  it('follows drafts written by another tab until it stops', async () => {
    const { library, ids } = bench()
    const listener = vi.fn()
    library.subscribe(listener)
    const stop = library.followOtherTabs()
    onTestFinished(stop)
    const fire = async (key: string | null): Promise<void> => {
      window.dispatchEvent(new StorageEvent('storage', { key }))
      await Promise.resolve()
    }
    save('a', { draft: 'one' })
    await fire('dsh.conversation.a')
    expect(ids()).toEqual(['a'])
    await fire('dsh.theme')
    expect(listener).toHaveBeenCalledOnce()
    localStorage.clear()
    await fire(null)
    expect(ids()).toEqual([])
    stop()
    await fire(null)
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('deletes the draft and its composer content while the View of the Session stays', () => {
    save('a', { draft: 'one', draftUpdatedAt: 5, view: 'trajectory', viewRequest: null })
    save('b', { draft: 'two', view: 'chat' })
    const shell = new FakeDraftShell('one', ['f1'])
    const { library, releaseAttachment, ids } = bench({ a: shell })
    expect(library.remove([id('a'), id('b')])).toEqual([])
    expect(shell.draftSnapshot.text).toBe('')
    expect(shell.attachmentIds).toEqual([])
    expect(shell.revisionsCancelled).toBe(1)
    expect(releaseAttachment).toHaveBeenCalledExactlyOnceWith('f1')
    expect(saved('a')).toEqual({ draft: '', view: 'trajectory', viewRequest: null })
    expect(saved('b')).toEqual({ draft: '', view: 'chat' })
    expect(ids()).toEqual([])
  })

  it('releases only the attachments the composer let go', () => {
    save('a', { draft: 'one' })
    const shell = new FakeDraftShell('one', ['f1'])
    vi.spyOn(shell, 'removeAttachment').mockReturnValue(false)
    const { library, releaseAttachment } = bench({ a: shell })
    library.remove([id('a')])
    expect(releaseAttachment).not.toHaveBeenCalled()
  })

  it('refuses a draft whose submission is running and still deletes the others', () => {
    save('a', { draft: 'sending' })
    save('b', { draft: 'two' })
    const shell = new FakeDraftShell('sending', ['f1'])
    shell.phase = 'sending'
    const { library, ids } = bench({ a: shell })
    expect(library.remove([id('a'), id('b')])).toEqual(['a'])
    expect(shell.draftSnapshot.text).toBe('sending')
    expect(shell.attachmentIds).toEqual(['f1'])
    expect(ids()).toEqual(['a'])
  })
})
