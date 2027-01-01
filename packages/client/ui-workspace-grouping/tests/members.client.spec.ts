import { describe, expect, it } from 'vitest'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { EnvironmentId, WorkspaceId, WorkspaceSnapshot, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceGroupRecord } from '../src/types.ts'
import { groupMemberRows, memberCandidates, memberKey } from '../src/client/members.ts'

const sid = (id: string) => id as SessionId
const workspace = (id: string, sessionIds: string[] = []): WorkspaceView => ({
  workspaceId: id as WorkspaceId, defaultEnvironmentId: `env-${id}` as EnvironmentId, path: `/repo/${id}`, title: id.toUpperCase(), sessionIds: sessionIds.map(sid),
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
})
const snapshot = (items: WorkspaceView[], archived: string[] = []): WorkspaceSnapshot => ({
  items, archivedSessionIds: archived.map(sid), pinnedSessionIds: [],
  deletingSessionIds: [], capabilities: { sessionDelete: false }, state: 'idle', phase: 'ready', error: null,
})
const summary = (id: string, extra: Partial<SessionSummary> = {}): SessionSummary => ({
  id: sid(id), title: `Chat ${id}`, displayTitle: id, running: false, blank: false, updatedAt: 0, retainedBy: {}, ...extra,
})
const list = (...items: SessionSummary[]): SessionListState => ({
  ids: items.map(item => item.id), byId: Object.fromEntries(items.map(item => [item.id, item])),
  phase: 'ready', projectionsBySession: {},
})
const group = (id: string, workspaceIds: string[], sessionIds: string[]): WorkspaceGroupRecord => ({
  id, title: id, collaboration: false, workspaceIds, sessionIds,
})

describe('group members', () => {
  it('keys members by kind and id', () => {
    expect(memberKey({ kind: 'workspace', id: 'w' })).toBe('workspace:w')
    expect(memberKey({ kind: 'session', id: 's' })).toBe('session:s')
  })

  it('lists Workspaces before Sessions and marks gone or re-homed members missing', () => {
    const rows = groupMemberRows(
      group('g', ['w1', 'gone'], ['s1', 's2', 'old']),
      snapshot([workspace('w1', ['s2'])]),
      list(summary('s1'), summary('s2')),
    )
    expect(rows.map(row => [row.ref.kind, row.ref.id, row.title, row.missing])).toEqual([
      ['workspace', 'w1', 'W1', false],
      ['workspace', 'gone', 'gone', true],
      ['session', 's1', 'Chat s1', false],
      ['session', 's2', 'Chat s2', true],
      ['session', 'old', '', true],
    ])
  })

  it('offers loose ordinary Sessions and every Workspace outside the target group, naming their current group', () => {
    const candidates = memberCandidates(
      'target',
      [group('target', ['w1'], ['s1']), group('other', ['w2'], ['s2'])],
      snapshot([workspace('w1'), workspace('w2'), workspace('w3', ['inside'])], ['archived']),
      list(
        summary('s1'), summary('s2'), summary('s3'), summary('inside'), summary('archived'),
        summary('blank', { blank: true }), summary('child', { origin: 'subagent' }),
      ),
    )
    expect(candidates.workspaces.map(row => [row.ref.id, row.groupId])).toEqual([['w2', 'other'], ['w3', undefined]])
    expect(candidates.sessions.map(row => [row.ref.id, row.groupId])).toEqual([['s2', 'other'], ['s3', undefined]])
  })
})
