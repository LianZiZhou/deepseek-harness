// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId, WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import type {
  SessionBulkOutcome, SessionBulkPlan, SessionsPanelInjected, SessionsPanelProps, SessionsPanelTarget, SessionsTrashState,
} from '../src/client/contract/session-panel.ts'
import { SessionsPanel } from '../src/client/session-panel/SessionsPanel.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const t = makeTranslate(en, commonEn) as SessionsPanelProps['t']
const sid = (id: string) => id as SessionId
const WID = 'alpha' as WorkspaceId
const summary = (id: string, updatedAt: number, title: string): SessionSummary => ({
  id: sid(id), title, displayTitle: title, running: false, blank: false, updatedAt, createdAt: updatedAt, retainedBy: {},
})
const sessions = [summary('one', 3, 'Release notes'), summary('two', 2, 'Bug triage'), summary('three', 1, 'Old plan')]
const list: SessionListState = {
  ids: sessions.map(row => row.id),
  byId: Object.fromEntries(sessions.map(row => [row.id, row])),
  phase: 'ready',
  projectionsBySession: {},
}
const workspaces: WorkspaceSnapshot = {
  items: [{
    workspaceId: WID, defaultEnvironmentId: 'env-alpha' as WorkspaceSnapshot['items'][number]['defaultEnvironmentId'], path: '/projects/alpha', title: 'Alpha', sessionIds: sessions.map(row => row.id),
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }],
  archivedSessionIds: [sid('three')], pinnedSessionIds: [],
  deletingSessionIds: [], capabilities: { sessionDelete: false }, state: 'idle', phase: 'ready', error: null,
}
function hook<T>(snapshot: T) {
  return function select<S>(selector: (state: T) => S): S { return selector(snapshot) }
}

function mount(overrides: Partial<SessionsPanelInjected> & {
  view?: SessionsPanelTarget['view']
  trash?: SessionsTrashState
  ungrouped?: boolean
  grouped?: boolean
  sessions?: SessionListState
  confirm?: SessionBulkPlan
} = {}) {
  const target = createSnapshotStore<SessionsPanelTarget | null>({
    scope: overrides.ungrouped ? { kind: 'ungrouped' } : { kind: 'workspace', workspaceId: WID },
    view: overrides.view ?? 'sessions', opening: 1,
    ...overrides.confirm === undefined ? {} : { confirm: overrides.confirm },
  })
  const trash = createSnapshotStore<SessionsTrashState>(overrides.trash ?? { phase: 'loading' })
  const runBulk = vi.fn(async (): Promise<SessionBulkOutcome> => ({ kind: 'done', count: 1, issues: [] }))
  const props = {
    usePanelTarget: bindSnapshotSelector(target),
    useExportAvailable: bindSnapshotSelector(createSnapshotStore(true)),
    useTrash: bindSnapshotSelector(trash),
    useSessions: hook(overrides.sessions ?? list),
    useWorkspaces: hook(overrides.ungrouped ? { ...workspaces, items: [] } : workspaces),
    useWorkspaceGrouping: hook(overrides.grouped ? {
      groups: [{ id: 'custom', title: 'Custom', workspaceIds: [], sessionIds: [sid('two')] }],
      assign: vi.fn(), orderSessions: vi.fn(),
    } : null),
    prepareBulk: ((scope, action, sessionIds) => ({ scope, action, sessionIds, skipped: [] })) satisfies SessionsPanelInjected['prepareBulk'],
    useSessionStatus: hook<SessionStatusSnapshot>(new Map()),
    setView: vi.fn(),
    closePanel: vi.fn(),
    open: vi.fn(),
    searchContent: vi.fn(async () => []),
    searchScopeMaxSessions: 1000,
    runBulk,
    refreshTrash: vi.fn(),
    restoreSession: vi.fn(async () => {}),
    purgeSession: vi.fn(async () => {}),
    t,
    ...overrides,
  } as SessionsPanelProps
  render(<SessionsPanel {...props} />)
  return { props, target, trash }
}

const rowTitles = (): string[] => screen.getAllByRole('listitem').map(item => item.textContent ?? '')

describe('Workspace Sessions page', () => {
  it('lists unarchived Sessions newest first and opens one on click', () => {
    const { props } = mount()
    expect(screen.getByRole('heading', { name: 'All sessions' })).toBeTruthy()
    expect(rowTitles().map(text => text.split('Updated')[0])).toEqual(['Release notes', 'Bug triage'])
    fireEvent.click(screen.getByRole('button', { name: /Bug triage/ }))
    expect(props.open).toHaveBeenCalledWith('two')
  })

  it('shows archived Sessions only after the filter admits them, without opening them', () => {
    const { props } = mount()
    fireEvent.click(screen.getByRole('button', { name: 'View options' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archived only' }))
    expect(rowTitles()[0]).toContain('Old plan')
    expect(screen.queryByRole('button', { name: /Old plan/ })).toBeNull()
    expect(props.open).not.toHaveBeenCalled()
  })

  it('starts a title sort at A to Z and a time sort at newest first', () => {
    mount()
    const choose = (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: 'View options' }))
      fireEvent.click(screen.getByRole('menuitem', { name }))
    }
    choose('Title')
    expect(rowTitles().map(text => text.split('Updated')[0])).toEqual(['Bug triage', 'Release notes'])
    choose('Last updated')
    expect(rowTitles().map(text => text.split('Updated')[0])).toEqual(['Release notes', 'Bug triage'])
  })

  it('adds content-search hits scoped to the Workspace Sessions after the query settles', async () => {
    const searchContent = vi.fn(async () => [{ sessionId: sid('two'), field: 'response' as const, snippet: 'deploy the fix', highlights: [] }])
    mount({ searchContent })
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search titles and messages' }), { target: { value: 'deploy' } })
    await waitFor(() => { expect(screen.getByText('deploy the fix')).toBeTruthy() })
    expect(searchContent).toHaveBeenCalledWith('deploy', ['one', 'two'], expect.any(AbortSignal), expect.any(Function))
    expect(rowTitles()).toHaveLength(1)
  })

  it('selects all, inverts, and archives the selection', async () => {
    const { props } = mount()
    fireEvent.click(screen.getByRole('button', { name: 'Select' }))
    const bar = screen.getByRole('toolbar', { name: 'Actions for selected sessions' })
    fireEvent.click(within(bar).getByRole('checkbox', { name: 'Select all 2 matching' }))
    expect(within(bar).getByText('2 selected')).toBeTruthy()
    fireEvent.click(within(bar).getByRole('button', { name: 'Invert' }))
    expect(within(bar).getByText('0 selected')).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Bug triage' }))
    fireEvent.click(within(bar).getByRole('button', { name: 'Archive' }))
    await waitFor(() => { expect(within(bar).getByText('0 selected')).toBeTruthy() })
    expect(props.runBulk).toHaveBeenCalledWith(expect.objectContaining({ action: 'archive', sessionIds: ['two'] }), undefined)
  })

  it('asks once to stop running work and repeats the action with stopActivity', async () => {
    const runBulk = vi.fn(async (): Promise<SessionBulkOutcome> => ({ kind: 'done', count: 2, issues: [] }))
      .mockResolvedValueOnce({ kind: 'active', sessions: [{ sessionId: sid('one'), activity: [{ kind: 'turn' }] }],
        plan: { scope: { kind: 'workspace', workspaceId: WID }, action: 'trash', sessionIds: [sid('one'), sid('two')], skipped: [] } })
    mount({ runBulk })
    fireEvent.click(screen.getByRole('button', { name: 'Select' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all 2 matching' }))
    fireEvent.click(screen.getByRole('button', { name: 'Move to trash' }))
    const dialog = await screen.findByRole('dialog', { name: 'Stop and move the selected sessions to the trash?' })
    expect(dialog.textContent).toContain('Release notes')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stop and move to trash' }))
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    expect(runBulk).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'trash', sessionIds: ['one', 'two'] }),
      [{ sessionId: 'one', activity: [{ kind: 'turn' }] }])
  })

  it('keeps checked rows across pages and asks about the exact selection before moving it', async () => {
    const rows = Array.from({ length: 52 }, (_, i) => summary(`id-${i}`, 52 - i, `Chat ${i}`))
    rows[0] = { ...rows[0]!, running: true }
    const { props } = mount({ ungrouped: true, sessions: {
      ...list, ids: rows.map(row => row.id), byId: Object.fromEntries(rows.map(row => [row.id, row])),
    } })
    expect(screen.getByText('Ungrouped')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Select' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chat 0' }))
    expect(screen.queryByText('Chat 51')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Show.*2/i }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chat 51' }))
    fireEvent.click(screen.getByRole('button', { name: 'Move to trash' }))
    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).toContain('Selected chats only. Chats affected: 2.')
    expect(dialog.textContent).toContain('Running: 1')
    expect(within(dialog).getByText('Chat 0')).toBeTruthy()
    expect(props.runBulk).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(props.runBulk).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Pin' }))
    await waitFor(() => { expect(screen.getByText('0 selected')).toBeTruthy() })
    expect(props.runBulk).toHaveBeenCalledWith(expect.objectContaining({
      action: 'pin', sessionIds: ['id-0', 'id-51'],
    }), undefined)
  })

  it('distinguishes matching rows from the header command and lists skips and errors by session', async () => {
    const runBulk = vi.fn(async (): Promise<SessionBulkOutcome> => ({ kind: 'done', count: 0, issues: [
      { kind: 'skipped', id: sid('one') }, { kind: 'failed', id: sid('two'), message: 'busy' },
    ] }))
    mount({ ungrouped: true, runBulk })
    fireEvent.click(screen.getByRole('button', { name: 'Select' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all 2 matching' }))
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }))
    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).toContain('All matching chats across all pages. Chats affected: 2.')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Skipped one')
    expect(alert.textContent).toContain('Failed for two: busy')
  })

  it('shows the header scope and includes hidden archived chats only after explicit confirmation', async () => {
    const confirm: SessionBulkPlan = { action: 'trash', scope: { kind: 'ungrouped' }, sessionIds: list.ids, skipped: [] }
    const { props } = mount({ ungrouped: true, confirm })
    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).toContain('All ungrouped chats. Chats affected: 3.')
    expect(dialog.textContent).toContain('This includes archived ungrouped chats.')
    expect(props.runBulk).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move to trash' }))
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    expect(props.runBulk).toHaveBeenCalledWith(confirm, undefined)
  })

  it('confines ungrouped counts, matching rows and message search to the same sidebar members', async () => {
    const searchContent = vi.fn(async () => ['one', 'two', 'other'].map(id => ({ sessionId: sid(id), field: 'response' as const, snippet: `hit ${id}`, highlights: [] })))
    mount({ ungrouped: true, searchContent, grouped: true })
    fireEvent.click(screen.getByRole('button', { name: 'Select' }))
    expect(screen.getByRole('checkbox', { name: 'Select all 1 matching' })).toBeTruthy()
    expect(screen.queryByText('Bug triage')).toBeNull()
    expect(screen.queryByText('Old plan')).toBeNull()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'deploy' } })
    await screen.findByText('hit one')
    expect(searchContent).toHaveBeenCalledWith('deploy', ['one'], expect.any(AbortSignal), expect.any(Function))
    expect(screen.queryByText('hit two')).toBeNull()
    expect(screen.queryByText('hit other')).toBeNull()
  })

  it('does not offer a batch restore for unrelated trash items', async () => {
    const restoreRecent = vi.fn(async () => ({ kind: 'done' as const, count: 1, issues: [] }))
    const items = ['mine', 'theirs'].map(id => ({ sessionId: sid(id), descendantIds: [], trashedAt: 1, purging: false }))
    mount({ view: 'trash', ungrouped: true, restoreRecent, trash: {
      phase: 'ready', items, retentionDays: 30, recent: [sid('mine')],
    } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Restore last ungrouped batch (1)' })) })
    expect(restoreRecent).toHaveBeenCalledExactlyOnceWith(['mine'])
  })

  it('reports a failed bulk action and keeps the selection', async () => {
    mount({ runBulk: vi.fn(async () => { throw new Error('storage unavailable') }) })
    fireEvent.click(screen.getByRole('button', { name: 'Select' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Release notes' }))
    fireEvent.click(screen.getByRole('button', { name: 'Export' }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('The action failed: storage unavailable') })
    expect(screen.getByText('1 selected')).toBeTruthy()
  })
})

describe('Trash view', () => {
  const item = {
    sessionId: sid('gone'), descendantIds: [sid('gone-child')], trashedAt: Date.UTC(2026, 11, 1), purgeAt: Date.UTC(2026, 11, 31),
    purging: false, title: 'Retired thread',
  }

  it('lists trashed Sessions with their purge date and restores one', async () => {
    const { props } = mount({ view: 'trash', trash: { phase: 'ready', items: [item], recent: [], retentionDays: 30 } })
    expect(screen.getByText('Sessions in the trash are deleted permanently after 30 days.')).toBeTruthy()
    expect(screen.getByText(/Deleted permanently on 2026/).textContent).toContain('Includes 1 child session')
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
    await waitFor(() => { expect(props.restoreSession).toHaveBeenCalledWith('gone') })
  })

  it('deletes permanently only after confirmation', async () => {
    const { props } = mount({ view: 'trash', trash: { phase: 'ready', items: [item], recent: [], retentionDays: 30 } })
    fireEvent.click(screen.getByRole('button', { name: 'Delete permanently' }))
    const dialog = screen.getByRole('dialog', { name: 'Delete this session permanently?' })
    expect(props.purgeSession).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Delete permanently' })) })
    expect(props.purgeSession).toHaveBeenCalledWith('gone')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('shows row placeholders while the trash loads', () => {
    mount({ view: 'trash' })
    const panel = screen.getByRole('tabpanel')
    expect(panel.querySelector('[aria-busy="true"]')?.childElementCount).toBe(3)
    expect(panel.textContent).toBe('')
  })

  it('offers a retry after a failed read and shows an empty trash', () => {
    const { props, trash } = mount({ view: 'trash', trash: { phase: 'error', message: 'offline' } })
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(props.refreshTrash).toHaveBeenCalledOnce()
    act(() => { trash.set({ phase: 'ready', items: [], recent: [], retentionDays: 0 }) })
    expect(screen.getByText('The trash is empty')).toBeTruthy()
    expect(screen.getByText('Sessions stay in the trash until you delete them permanently.')).toBeTruthy()
  })
})
