// @vitest-environment jsdom
/** 打开空白新会话时接管同一 Workspace 的未发送草稿。 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/types'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { byLastEdit, DraftAdoption } from '../src/client/drafts/adoption.ts'
import { DraftLibrary } from '../src/client/drafts/library.ts'
import { readConversationDraft } from '../src/client/stores.ts'
import { FakeDraftShell } from './draft-shell-fixture.client.ts'

const MAIN = 'main' as SessionId
/** 放进输入框、用户还没有碰过的文字。 */
const PLACED = 'placed text'

const save = (session: string, text: string, draftUpdatedAt?: number): void => {
  localStorage.setItem(`dsh.conversation.${session}`, JSON.stringify({ draft: text, draftUpdatedAt, view: 'chat' }))
}
const storedText = (session: string): string => readConversationDraft(session as SessionId).text

const row = (session: string, over: Partial<SessionSummary> = {}): SessionSummary => ({
  id: session as SessionId, displayTitle: session, running: false, retainedBy: {}, blank: true, updatedAt: 0, ...over,
})

interface BenchOptions {
  readonly rows?: readonly SessionSummary[]
  readonly unlisted?: readonly SessionSummary[]
  readonly members?: readonly string[]
  readonly archived?: readonly string[]
  readonly separate?: boolean
  readonly shells?: Record<string, FakeDraftShell>
  readonly ready?: boolean
  readonly target?: boolean
  readonly mainDraft?: string
}

async function bench({
  rows = [], unlisted = [], members, archived = [], separate = true, shells = {}, ready = true, target = true, mainDraft = '',
}: BenchOptions = {}) {
  const all = rows.some(item => item.id === MAIN) ? rows : [row(MAIN, { retainedBy: { mainView: 1 } }), ...rows]
  const listState = (current: readonly SessionSummary[]): SessionListState => ({
    ids: current.map(item => item.id),
    byId: Object.fromEntries([...current, ...unlisted].map(item => [item.id, item])),
    phase: ready ? 'ready' : 'pending', projectionsBySession: {},
  })
  const sessions = createSnapshotStore<SessionListState>(listState(all))
  const workspace = (name: string, sessionIds: readonly string[]): WorkspaceView => ({
    workspaceId: name as WorkspaceId, defaultEnvironmentId: name as WorkspaceView['defaultEnvironmentId'],
    title: name, path: `/${name}`, sessionIds: sessionIds as readonly SessionId[], createdAt: '', updatedAt: '',
  })
  const workspaces = createSnapshotStore<WorkspaceSnapshot>({
    items: [workspace('here', members ?? all.map(item => item.id)), workspace('elsewhere', ['foreign'])],
    archivedSessionIds: archived as readonly SessionId[], pinnedSessionIds: [],
    deletingSessionIds: [], capabilities: { sessionDelete: false }, state: 'idle', phase: 'ready', error: null,
  })
  const separated = createSnapshotStore(separate)
  const main = new FakeDraftShell(mainDraft)
  main.placed = PLACED
  const live: Record<string, FakeDraftShell> = { [MAIN]: main, ...shells }
  const library = new DraftLibrary({
    live: id => live[id], releaseAttachment: vi.fn(),
    isPlacedText: (_id, draft) => draft.text === PLACED,
  })
  const rebind = vi.fn()
  let held = target
  const stop = new DraftAdoption({
    sessions: { list: sessions }, workspaces: { list: workspaces }, separate: separated, library,
    live: id => live[id], target: id => held ? live[id] : undefined, rebind,
  }).start()
  onTestFinished(stop)
  const settle = async (): Promise<void> => { await Promise.resolve(); await Promise.resolve() }
  await settle()
  return {
    main, live, sessions, workspaces, separated, rebind, stop, settle, listState,
    hold: () => { held = true },
  }
}

beforeEach(() => { localStorage.clear() })
afterEach(() => { localStorage.clear() })

describe('DraftAdoption', () => {
  it('takes the most recently edited draft of the same Workspace and leaves the others', async () => {
    save('old', 'older', 1)
    save('undated', 'undated')
    save('new', 'newest', 9)
    save('foreign', 'other workspace', 99)
    const b = await bench({ rows: [row('old'), row('undated'), row('new')] })
    expect(b.main.draftSnapshot.text).toBe('newest')
    expect(storedText('new')).toBe('')
    expect([storedText('old'), storedText('undated'), storedText('foreign')]).toEqual(['older', 'undated', 'other workspace'])
  })

  it('takes a draft over placed text, and never takes placed text', async () => {
    save('new', PLACED, 9)
    save('old', 'mine', 1)
    const b = await bench({ rows: [row('old'), row('new')], mainDraft: PLACED })
    expect(b.main.draftSnapshot.text).toBe('mine')
    expect([storedText('new'), storedText('old')]).toEqual([PLACED, ''])
  })

  it('takes the text and attachments of a composer that is still alive', async () => {
    save('other', 'saved text', 1)
    const shell = new FakeDraftShell('saved text', ['f1'])
    const b = await bench({ rows: [row('other')], shells: { other: shell } })
    expect(b.main.draftSnapshot.text).toBe('saved text')
    expect(b.main.attachmentIds).toEqual(['f1'])
    expect(b.rebind).toHaveBeenCalledExactlyOnceWith(MAIN, ['f1'])
    expect(shell.draftSnapshot.text).toBe('')
    expect(storedText('other')).toBe('')
  })

  it('keeps the stored draft when its composer refuses to move it', async () => {
    save('other', 'saved text', 1)
    const shell = new FakeDraftShell('saved text', ['f1'])
    const main = new FakeDraftShell()
    vi.spyOn(main, 'addAttachments').mockReturnValue(false)
    await bench({ rows: [row('other')], shells: { other: shell, [MAIN]: main } })
    expect(main.draftSnapshot.text).toBe('')
    expect(storedText('other')).toBe('saved text')
  })

  it.each<[string, BenchOptions]>([
    ['the setting is off', { rows: [row('other')], separate: false }],
    ['the opened Session already has messages', { rows: [row(MAIN, { retainedBy: { mainView: 1 }, blank: false }), row('other')] }],
    ['the opened Session has text', { rows: [row('other')], shells: { [MAIN]: new FakeDraftShell('mine') } }],
    ['the candidate has messages', { rows: [row('other', { blank: false })] }],
    ['the candidate is running', { rows: [row('other', { running: true })] }],
    ['the candidate is a side conversation', { rows: [row('other', { origin: 'side' })] }],
    ['the candidate is archived', { rows: [row('other')], archived: ['other'] }],
    ['the candidate left the Session list', { unlisted: [row('other')], members: [MAIN, 'other'] }],
    ['the candidate is in another Workspace', { rows: [row('other')], members: [MAIN] }],
    ['the candidate composer is already empty', { rows: [row('other')], shells: { other: new FakeDraftShell() } }],
  ])('leaves the draft where it is when %s', async (_label, options) => {
    save('other', 'stays', 1)
    const b = await bench(options)
    expect(b.live[MAIN]!.draftSnapshot.text).not.toBe('stays')
    expect(storedText('other')).toBe('stays')
  })

  it.each([MAIN, 'other'])('does not touch a submission running in %s', async (session) => {
    save('other', 'stays', 1)
    const sending = new FakeDraftShell(session === MAIN ? '' : 'stays')
    sending.phase = 'sending'
    await bench({ rows: [row('other')], shells: { [session]: sending } })
    expect(storedText('other')).toBe('stays')
  })

  it('waits for the lists, the Workspace, and the composer, then decides once per opened Session', async () => {
    save('other', 'first', 1)
    const b = await bench({ rows: [row('other')], members: [], ready: false, target: false })
    const items = b.workspaces.getSnapshot().items
    expect(b.main.draftSnapshot.text).toBe('')
    b.sessions.set({ ...b.sessions.getSnapshot(), phase: 'ready' })
    await b.settle()
    expect(b.main.draftSnapshot.text).toBe('')
    b.workspaces.set({ ...b.workspaces.getSnapshot(), items: [{ ...items[0]!, sessionIds: [MAIN, 'other' as SessionId] }] })
    await b.settle()
    expect(b.main.draftSnapshot.text).toBe('')
    b.hold()
    b.sessions.set({ ...b.sessions.getSnapshot() })
    b.sessions.set({ ...b.sessions.getSnapshot() })
    await b.settle()
    expect(b.main.draftSnapshot.text).toBe('first')

    // 清空后不会冒出另一份；离开再打开才重新判断。
    b.main.setDraft('')
    save('other', 'second', 2)
    b.sessions.set({ ...b.sessions.getSnapshot() })
    await b.settle()
    expect(b.main.draftSnapshot.text).toBe('')
    const state = b.sessions.getSnapshot()
    b.sessions.set({ ...state, byId: { ...state.byId, [MAIN]: row(MAIN) } })
    await b.settle()
    b.sessions.set(state)
    b.workspaces.set({ ...b.workspaces.getSnapshot() })
    await b.settle()
    expect(b.main.draftSnapshot.text).toBe('second')
    expect(storedText('other')).toBe('')
  })

  it('stops following the main view', async () => {
    save('other', 'stays', 1)
    const b = await bench({ rows: [row('other')], ready: false })
    b.sessions.set({ ...b.sessions.getSnapshot(), phase: 'ready' })
    b.stop()
    await b.settle()
    b.sessions.set({ ...b.sessions.getSnapshot() })
    await b.settle()
    expect(storedText('other')).toBe('stays')
  })
})

describe('byLastEdit', () => {
  it('orders newest first with undated drafts last', () => {
    const drafts = [{}, { updatedAt: 1 }, { updatedAt: 3 }]
    expect(drafts.toSorted(byLastEdit)).toEqual([{ updatedAt: 3 }, { updatedAt: 1 }, {}])
  })
})
