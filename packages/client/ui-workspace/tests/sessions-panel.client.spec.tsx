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
  SessionBulkOutcome, SessionsPanelInjected, SessionsPanelProps, SessionsPanelTarget, SessionsTrashState,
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
    workspaceId: WID, path: '/projects/alpha', title: 'Alpha', sessionIds: sessions.map(row => row.id),
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }],
  archivedSessionIds: [sid('three')], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null,
}
function hook<T>(snapshot: T) {
  return function select<S>(selector: (state: T) => S): S { return selector(snapshot) }
}

function mount(overrides: Partial<SessionsPanelInjected> & { view?: SessionsPanelTarget['view']; trash?: SessionsTrashState } = {}) {
  const target = createSnapshotStore<SessionsPanelTarget | null>({ workspaceId: WID, view: overrides.view ?? 'sessions' })
  const trash = createSnapshotStore<SessionsTrashState>(overrides.trash ?? { phase: 'loading' })
  const runBulk = vi.fn(async (): Promise<SessionBulkOutcome> => ({ kind: 'done', count: 1, failed: 0 }))
  const props = {
    usePanelTarget: bindSnapshotSelector(target),
    useExportAvailable: bindSnapshotSelector(createSnapshotStore(true)),
    useTrash: bindSnapshotSelector(trash),
    useSessions: hook(list),
    useWorkspaces: hook(workspaces),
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
    const searchContent = vi.fn(async () => [{ sessionId: sid('two'), snippet: 'deploy the fix' }])
    mount({ searchContent })
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search titles and messages' }), { target: { value: 'deploy' } })
    await waitFor(() => { expect(screen.getByText('deploy the fix')).toBeTruthy() })
    expect(searchContent).toHaveBeenCalledWith('deploy', ['one', 'two'], expect.any(AbortSignal))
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
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select “Bug triage”' }))
    fireEvent.click(within(bar).getByRole('button', { name: 'Archive' }))
    await waitFor(() => { expect(within(bar).getByText('0 selected')).toBeTruthy() })
    expect(props.runBulk).toHaveBeenCalledWith('archive', ['two'], {})
  })

  it('asks once to stop running work and repeats the action with stopActivity', async () => {
    const runBulk = vi.fn(async (): Promise<SessionBulkOutcome> => ({ kind: 'done', count: 2, failed: 0 }))
      .mockResolvedValueOnce({ kind: 'active', sessions: [{ sessionId: sid('one'), activity: [{ kind: 'turn' }] }] })
    mount({ runBulk })
    fireEvent.click(screen.getByRole('button', { name: 'Select' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all 2 matching' }))
    fireEvent.click(screen.getByRole('button', { name: 'Move to trash' }))
    const dialog = await screen.findByRole('dialog', { name: 'Stop and move the selected sessions to the trash?' })
    expect(dialog.textContent).toContain('Release notes')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stop and move to trash' }))
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    expect(runBulk).toHaveBeenLastCalledWith('trash', ['one', 'two'], { stopActivity: true })
  })

  it('reports a failed bulk action and keeps the selection', async () => {
    mount({ runBulk: vi.fn(async () => { throw new Error('storage unavailable') }) })
    fireEvent.click(screen.getByRole('button', { name: 'Select' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select “Release notes”' }))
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
    const { props } = mount({ view: 'trash', trash: { phase: 'ready', items: [item], retentionDays: 30 } })
    expect(screen.getByText('Sessions in the trash are deleted permanently after 30 days.')).toBeTruthy()
    expect(screen.getByText(/Deleted permanently on 2026/).textContent).toContain('Includes 1 child session')
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
    await waitFor(() => { expect(props.restoreSession).toHaveBeenCalledWith('gone') })
  })

  it('deletes permanently only after confirmation', async () => {
    const { props } = mount({ view: 'trash', trash: { phase: 'ready', items: [item], retentionDays: 30 } })
    fireEvent.click(screen.getByRole('button', { name: 'Delete permanently' }))
    const dialog = screen.getByRole('dialog', { name: 'Delete this session permanently?' })
    expect(props.purgeSession).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Delete permanently' })) })
    expect(props.purgeSession).toHaveBeenCalledWith('gone')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('offers a retry after a failed read and shows an empty trash', () => {
    const { props, trash } = mount({ view: 'trash', trash: { phase: 'error', message: 'offline' } })
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(props.refreshTrash).toHaveBeenCalledOnce()
    act(() => { trash.set({ phase: 'ready', items: [], retentionDays: 0 }) })
    expect(screen.getByText('The trash is empty')).toBeTruthy()
    expect(screen.getByText('Sessions stay in the trash until you delete them permanently.')).toBeTruthy()
  })
})
