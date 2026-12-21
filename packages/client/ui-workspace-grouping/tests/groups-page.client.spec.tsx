// @vitest-environment jsdom
/** The Workspace groups page as the Plugins page renders it: group list, batch actions, and member management. */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId, WorkspaceSnapshot, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceGroupRecord } from '../src/types.ts'
import type { GroupingState } from '../src/client/model.ts'
import type {} from '../src/client/index.ts'
import { GroupsPage, type GroupsPageProps } from '../src/client/GroupsPage.tsx'
import { zh } from '../src/client/locales.ts'

afterEach(cleanup)

const t = makeTranslate(zh) as GroupsPageProps['t']
const sid = (id: string) => id as SessionId
const workspace = (id: string): WorkspaceView => ({
  workspaceId: id as WorkspaceId, path: `/repo/${id}`, title: id, sessionIds: [],
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
})
const workspaces: WorkspaceSnapshot = {
  items: [workspace('alpha'), workspace('beta')], archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null,
}
const summary = (id: string): SessionSummary => ({
  id: sid(id), title: id, displayTitle: id, running: false, blank: false, updatedAt: 0, retainedBy: {},
})
const sessionRows = [summary('chat-1'), summary('chat-2')]
const sessions: SessionListState = {
  ids: sessionRows.map(row => row.id), byId: Object.fromEntries(sessionRows.map(row => [row.id, row])),
  phase: 'ready', projectionsBySession: {},
}
const record = (id: string, title: string, workspaceIds: string[] = [], sessionIds: string[] = []): WorkspaceGroupRecord => ({
  id, title, collaboration: false, workspaceIds, sessionIds,
})

function mount(initial: WorkspaceGroupRecord[], editable = true, view: GroupsPageProps['view'] = 'page') {
  const state = createSnapshotStore<GroupingState>({ records: initial, groups: [], editable, loading: false }, { flush: 'sync' })
  const edit = vi.fn(async (change: (records: readonly WorkspaceGroupRecord[]) => WorkspaceGroupRecord[]) => {
    state.set({ ...state.getSnapshot(), records: change(state.getSnapshot().records) })
  })
  let next = 0
  const props = {
    view, t, edit, newGroupId: () => `new-${++next}`,
    useGrouping: bindSnapshotSelector(state),
    useWorkspaceList: bindSnapshotSelector(createSnapshotStore(workspaces)),
    useSessionList: bindSnapshotSelector(createSnapshotStore(sessions)),
  } as GroupsPageProps
  const rendered = render(<GroupsPage {...props} />)
  return { rendered, state, edit, ids: () => state.getSnapshot().records.map(group => group.id) }
}
const card = (id: string) => document.querySelector(`[data-group-id="${id}"]`) as HTMLElement

describe('GroupsPage', () => {
  it('renders the description as the summary line', () => {
    mount([record('a', 'A')], true, 'summary')
    expect(screen.getByText(zh.description)).toBeTruthy()
  })

  it('creates a numbered group and shows the empty state before it', () => {
    const page = mount([])
    expect(screen.getByText(zh['groups.empty'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '新建分组' }))
    expect(page.state.getSnapshot().records).toEqual([record('new-1', '分组 1')])
    expect(within(card('new-1')).getByText(zh['members.empty'])).toBeTruthy()
  })

  it('changes collaboration for the expanded group only', () => {
    const groups = [record('a', 'A', ['alpha']), record('b', 'B')]
    const page = mount(groups)
    fireEvent.click(screen.getByRole('button', { name: '展开 A' }))
    const toggle = screen.getByRole('switch', { name: zh['group.collaboration'] })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(page.state.getSnapshot().records).toEqual([{ ...groups[0], collaboration: true }, groups[1]])
    fireEvent.click(toggle)
    expect(page.state.getSnapshot().records).toEqual(groups)
  })

  it('moves and deletes the selected groups together', () => {
    const page = mount([record('a', 'A'), record('b', 'B'), record('c', 'C')])
    fireEvent.click(screen.getByRole('checkbox', { name: 'C' }))
    fireEvent.click(screen.getByRole('button', { name: '上移' }))
    expect(page.ids()).toEqual(['a', 'c', 'b'])
    fireEvent.click(screen.getByRole('checkbox', { name: '全选分组' }))
    fireEvent.click(screen.getByRole('button', { name: '删除所选（3）' }))
    expect(page.ids()).toEqual([])
  })

  it('adds members from the dialog and removes the checked ones', () => {
    const page = mount([record('a', 'A', ['alpha']), record('b', 'B')])
    fireEvent.click(within(card('b')).getByRole('button', { name: '添加成员' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText('在“A”中，添加后会移出')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'alpha' }))
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'chat-2' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '添加（2）' }))
    expect(page.state.getSnapshot().records).toEqual([record('a', 'A'), record('b', 'B', ['alpha'], ['chat-2'])])

    fireEvent.click(within(card('b')).getByRole('checkbox', { name: 'chat-2' }))
    fireEvent.click(within(card('b')).getByRole('button', { name: '移出分组（1）' }))
    expect(page.state.getSnapshot().records[1]).toEqual(record('b', 'B', ['alpha']))
  })

  it('renames a group and refuses a blank title', () => {
    const page = mount([record('a', 'A')])
    fireEvent.click(screen.getByRole('button', { name: '重命名' }))
    const field = screen.getByRole('textbox', { name: '分组名称' })
    fireEvent.change(field, { target: { value: '  ' } })
    expect(screen.getByRole('button', { name: '保存' })).toHaveProperty('disabled', true)
    fireEvent.change(field, { target: { value: '客户' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(page.state.getSnapshot().records[0]?.title).toBe('客户')
  })

  it('disables editing and explains why when the Host refuses writes', () => {
    mount([record('a', 'A')], false)
    expect(screen.getByRole('alert').textContent).toBe(zh['error.unavailable'])
    expect(screen.getByRole('button', { name: '新建分组' })).toHaveProperty('disabled', true)
    fireEvent.click(screen.getByRole('button', { name: '展开 A' }))
    expect(screen.getByRole('switch')).toHaveProperty('disabled', true)
  })

  it('reports a refused save', async () => {
    const page = mount([])
    page.edit.mockRejectedValueOnce(new Error('refused'))
    fireEvent.click(screen.getByRole('button', { name: '新建分组' }))
    expect((await screen.findByRole('alert')).textContent).toBe(zh['error.save'])
  })
})
