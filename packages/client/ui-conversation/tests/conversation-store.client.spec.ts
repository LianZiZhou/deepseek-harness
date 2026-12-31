// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { formatQuoteText } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { DraftSnapshot } from '../src/client/contract/draft-editor.ts'
import {
  clearStoredDraft, createConversationStore, isConversationKey, listStoredDrafts, readConversationDraft,
  readConversationViewPreference, restoredViewRequest,
} from '../src/client/stores.ts'
import { sameDraftContent } from '../src/client/draft.ts'

const KEY = 'dsh.conversation'

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('createConversationStore', () => {
  it('owns draft, selected View, and one-shot View requests', () => {
    const store = createConversationStore().create()
    expect(store.store.getSnapshot()).toEqual({ draft: '', view: null, viewRequest: null })

    store.actions.setDraft('hello')
    store.actions.setView('chat')
    expect(store.store.getSnapshot()).toEqual({
      draft: 'hello',
      draftUpdatedAt: expect.any(Number) as number,
      view: 'chat',
      viewRequest: null,
    })

    store.actions.openView('trajectory', { kind: 'tool-call', callId: 'call-1' })
    expect(store.store.getSnapshot()).toMatchObject({
      view: 'trajectory',
      viewRequest: { view: 'trajectory', focus: { kind: 'tool-call', callId: 'call-1' } },
    })
    store.actions.completeViewRequest()
    expect(store.store.getSnapshot().viewRequest).toBeNull()
  })

  it('drops a restored View request whose focus has no kind tag', () => {
    localStorage.setItem(`${KEY}.legacy`, JSON.stringify({
      draft: '', view: 'trajectory', viewRequest: { view: 'trajectory', focus: 'call-1' },
    }))
    const legacy = createConversationStore().create('legacy')
    expect(restoredViewRequest(legacy.store.getSnapshot().viewRequest)).toBeNull()
    for (const malformed of [null, 'trajectory', { focus: { kind: 'tool-call' } }, { view: 'trajectory' }, { view: 'trajectory', focus: null }, { view: 'trajectory', focus: { callId: 'x' } }]) {
      expect(restoredViewRequest(malformed)).toBeNull()
    }
    const request = { view: 'trajectory', focus: { kind: 'request', turn: 3, step: 2 } }
    expect(restoredViewRequest(request)).toBe(request)
  })

  it('persists per Session scope and clears the persisted value', () => {
    const first = createConversationStore().create('sess-1')
    first.actions.setDraft('draft for one')
    first.actions.setView('chat')
    expect(localStorage.getItem(`${KEY}.sess-1`)).not.toBeNull()
    expect(localStorage.getItem(`${KEY}.sess-2`)).toBeNull()

    const restored = createConversationStore().create('sess-1')
    expect(restored.store.getSnapshot()).toMatchObject({
      draft: 'draft for one',
      view: 'chat',
    })

    first.clearPersisted()
    expect(localStorage.getItem(`${KEY}.sess-1`)).toBeNull()
  })

  it('creates independent live instances', () => {
    const handle = createConversationStore()
    const first = handle.create()
    const second = handle.create()
    first.actions.setDraft('only first')
    expect(second.store.getSnapshot().draft).toBe('')
  })

  it('reads only a usable persisted View preference', () => {
    const sessionId = 'sess-1' as SessionId
    const store = createConversationStore().create(sessionId)
    store.actions.setView('trajectory')
    expect(readConversationViewPreference(sessionId)).toBe('trajectory')

    localStorage.setItem(`${KEY}.${sessionId}`, '{invalid')
    expect(readConversationViewPreference(sessionId)).toBeNull()
  })

  it('restores structured references from the Session store and persists their removal', () => {
    const sessionId = 'structured' as SessionId
    const draft: DraftSnapshot = {
      text: '🙂 @file @file',
      references: [3, 9].map(offset => ({
        source: 'reference', ref: '@file', label: 'file', appearance: 'file',
        clipboardText: '@file', offset, length: 5, invalid: true,
      })),
    }
    const store = createConversationStore().create(sessionId)
    store.actions.setDraft(draft)
    store.actions.setView('trajectory')

    expect(JSON.parse(localStorage.getItem(`${KEY}.${sessionId}`)!)).toEqual({
      draft, draftUpdatedAt: expect.any(Number) as number, view: 'trajectory', viewRequest: null,
    })
    expect(readConversationDraft(sessionId)).toEqual(draft)
    expect(createConversationStore().create(sessionId).getSnapshot().draft).toEqual(draft)
    expect(readConversationDraft('another-session' as SessionId)).toEqual({ text: '', references: [] })

    store.actions.setDraft({ text: '', references: [] })
    expect(readConversationDraft(sessionId)).toEqual({ text: '', references: [] })
    expect(createConversationStore().create(sessionId).getSnapshot().draft).toEqual({ text: '', references: [] })
    expect(readConversationViewPreference(sessionId)).toBe('trajectory')
  })

  it('reads a legacy draft without rewriting the saved record', () => {
    const sessionId = 'legacy' as SessionId
    const raw = JSON.stringify({ draft: '🙂 draft\nsecond line', view: 'chat' })
    localStorage.setItem(`${KEY}.${sessionId}`, raw)
    expect(readConversationDraft(sessionId)).toEqual({ text: '🙂 draft\nsecond line', references: [] })
    expect(localStorage.getItem(`${KEY}.${sessionId}`)).toBe(raw)
  })

  it.each(['null', '42', '"text"', '[]', '{}', '{invalid'])('ignores unusable saved records: %s', (raw) => {
    const sessionId = 'invalid-record' as SessionId
    localStorage.setItem(`${KEY}.${sessionId}`, raw)
    expect(readConversationDraft(sessionId)).toEqual({ text: '', references: [] })
    expect(readConversationViewPreference(sessionId)).toBeNull()
    expect(localStorage.getItem(`${KEY}.${sessionId}`)).toBe(raw)
  })

  it.each([
    null,
    42,
    { text: 'missing references' },
    { text: '@entry', references: [{
      source: 'reference', ref: '@entry', label: 'entry', clipboardText: '@entry', offset: 1, length: 6,
    }] },
  ])('ignores an invalid saved draft while retaining a usable View: %j', (draft) => {
    const sessionId = 'invalid-draft' as SessionId
    localStorage.setItem(`${KEY}.${sessionId}`, JSON.stringify({ draft, view: 'chat' }))
    expect(readConversationDraft(sessionId)).toEqual({ text: '', references: [] })
    expect(readConversationViewPreference(sessionId)).toBe('chat')
  })

  it.each([{}, { view: null }, { view: 7 }])('reads a draft independently of an unusable View: %j', (view) => {
    const sessionId = 'invalid-view' as SessionId
    localStorage.setItem(`${KEY}.${sessionId}`, JSON.stringify({ draft: 'saved', ...view }))
    expect(readConversationDraft(sessionId)).toEqual({ text: 'saved', references: [] })
    expect(readConversationViewPreference(sessionId)).toBeNull()
  })

  it('returns empty preferences for a missing record', () => {
    const sessionId = 'missing' as SessionId
    expect(readConversationDraft(sessionId)).toEqual({ text: '', references: [] })
    expect(readConversationViewPreference(sessionId)).toBeNull()
  })

  it('returns empty preferences when browser storage is absent', () => {
    vi.stubGlobal('localStorage', undefined)
    try {
      const sessionId = 'unavailable' as SessionId
      expect(readConversationDraft(sessionId)).toEqual({ text: '', references: [] })
      expect(readConversationViewPreference(sessionId)).toBeNull()
    } finally { vi.unstubAllGlobals() }
  })

  it('returns empty preferences when browser storage denies access', () => {
    const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Storage access denied', 'SecurityError')
    })
    try {
      const sessionId = 'denied' as SessionId
      expect(readConversationDraft(sessionId)).toEqual({ text: '', references: [] })
      expect(readConversationViewPreference(sessionId)).toBeNull()
      expect(read.mock.calls).toEqual([[`${KEY}.${sessionId}`], [`${KEY}.${sessionId}`]])
    } finally { read.mockRestore() }
  })
})

describe('draft timestamps', () => {
  const quoted = (text: string): DraftSnapshot => {
    const spelling = formatQuoteText(text)
    return { text: spelling, references: [], quotes: [{ offset: 0, length: spelling.length, text }] }
  }

  it('records an edit, ignores a rewrite of the same content, and forgets the time of an empty draft', () => {
    vi.useFakeTimers({ now: 1_000 })
    const store = createConversationStore().create('timed')
    const updatedAt = (): number | undefined => store.store.getSnapshot().draftUpdatedAt
    store.actions.setDraft('hello')
    expect(updatedAt()).toBe(1_000)
    vi.setSystemTime(2_000)
    store.actions.setDraft({ text: 'hello', references: [] })
    expect(updatedAt()).toBe(1_000)
    store.actions.setDraft('hello there')
    expect(updatedAt()).toBe(2_000)
    store.actions.setDraft('  ')
    expect(store.store.getSnapshot()).toEqual({ draft: '  ', view: null, viewRequest: null })
  })

  it('counts a changed reference or quote under the same text as an edit', () => {
    const reference = (offset: number, length: number, invalid?: boolean): DraftSnapshot => ({
      text: '@a @a',
      references: [{
        source: 'reference', ref: '@a', label: 'a', appearance: 'file', clipboardText: '@a', offset, length,
        ...invalid === undefined ? {} : { invalid },
      }],
    })
    expect(sameDraftContent(reference(0, 2), reference(3, 2))).toBe(false)
    expect(sameDraftContent(reference(0, 2), reference(0, 2, true))).toBe(true)
    expect(sameDraftContent(quoted('one'), quoted('one'))).toBe(true)
    expect(sameDraftContent(quoted('one'), quoted('one').text)).toBe(false)
    expect(sameDraftContent({ text: 'x', references: 'broken' }, 'x')).toBe(false)
    expect(sameDraftContent(null, 'x')).toBe(false)
  })
})

describe('stored drafts', () => {
  it('lists every usable draft with its time and skips the rest of the storage', () => {
    localStorage.setItem(`${KEY}.new`, JSON.stringify({ draft: 'new', draftUpdatedAt: 7, view: 'chat' }))
    localStorage.setItem(`${KEY}.legacy`, JSON.stringify({ draft: { text: 'legacy', references: [] } }))
    localStorage.setItem(`${KEY}.blank`, JSON.stringify({ draft: ' \n' }))
    localStorage.setItem(`${KEY}.broken`, '{invalid')
    localStorage.setItem(`${KEY}.list`, '[]')
    localStorage.setItem(`${KEY}.width`, '720')
    localStorage.setItem('dsh.other', JSON.stringify({ draft: 'foreign' }))
    expect([...listStoredDrafts()].sort((a, b) => a.sessionId.localeCompare(b.sessionId))).toEqual([
      { sessionId: 'legacy', draft: { text: 'legacy', references: [] } },
      { sessionId: 'new', draft: { text: 'new', references: [] }, updatedAt: 7 },
    ])
    expect(isConversationKey(`${KEY}.new`)).toBe(true)
    expect(isConversationKey('dsh.conversations')).toBe(false)
  })

  it('lists nothing when browser storage is absent', () => {
    vi.stubGlobal('localStorage', undefined)
    expect(listStoredDrafts()).toEqual([])
  })

  it('clears only the draft fields of a stored record', () => {
    const viewRequest = { view: 'trajectory', focus: { kind: 'request' } }
    localStorage.setItem(`${KEY}.kept`, JSON.stringify({ draft: 'x', draftUpdatedAt: 7, view: 'chat', viewRequest }))
    clearStoredDraft('kept' as SessionId)
    expect(JSON.parse(localStorage.getItem(`${KEY}.kept`)!)).toEqual({ draft: '', view: 'chat', viewRequest })
    clearStoredDraft('missing' as SessionId)
    expect(localStorage.getItem(`${KEY}.missing`)).toBeNull()
  })
})
