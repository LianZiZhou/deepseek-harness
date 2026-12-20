import { describe, expect, it } from 'vitest'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import {
  GROUP_KEY_PREFIX, groupKeyOf, groupMembership, groupSearchIndex, type WorkspaceGroupId, type WorkspaceGroupView,
} from '../src/client/grouping.ts'

const group = (id: string, title: string, workspaceIds: string[] = [], sessionIds: string[] = []): WorkspaceGroupView => ({
  id: id as WorkspaceGroupId,
  title,
  workspaceIds: workspaceIds.map(value => value as WorkspaceId),
  sessionIds: sessionIds.map(value => value as SessionId),
})

describe('Workspace group helpers', () => {
  it('keys group headers apart from Workspace keys', () => {
    expect(groupKeyOf('a' as WorkspaceGroupId)).toBe(`${GROUP_KEY_PREFIX}a`)
  })

  it('gives a member listed by two groups to the first', () => {
    const membership = groupMembership([group('a', 'A', ['w1'], ['s1']), group('b', 'B', ['w1', 'w2'], ['s1'])])
    expect([...membership.workspaces]).toEqual([['w1', 'a'], ['w2', 'b']])
    expect([...membership.sessions]).toEqual([['s1', 'a']])
  })

  it('finds groups by title prefix before fuzzy matches', () => {
    const index = groupSearchIndex([group('a', 'Personal notes'), group('b', 'Work'), group('c', 'Workshop')])
    expect(index.search('work').map(view => view.id)).toEqual(['b', 'c'])
    expect(index.search('zzz')).toEqual([])
  })
})
