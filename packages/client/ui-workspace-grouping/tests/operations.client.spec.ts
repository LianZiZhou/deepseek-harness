import { describe, expect, it } from 'vitest'
import type { WorkspaceGroupRecord } from '../src/types.ts'
import { normalizeGroups } from '../src/groups.ts'
import {
  assignMembers, createGroup, deleteGroups, moveGroups, orderSessions, pruneMembers, renameGroup,
} from '../src/client/operations.ts'

const record = (id: string, workspaceIds: string[] = [], sessionIds: string[] = []): WorkspaceGroupRecord => ({
  id, title: id.toUpperCase(), collaboration: false, workspaceIds, sessionIds,
})

describe('workspace group operations', () => {
  it('keeps the first listing of a group id and of each member', () => {
    expect(normalizeGroups([
      record('a', ['w1', 'w1'], ['s1']),
      record('b', ['w1', 'w2'], ['s1', 's2']),
      record('a', ['w3']),
    ])).toEqual([record('a', ['w1'], ['s1']), record('b', ['w2'], ['s2'])])
  })

  it('creates a group last and moves the chosen members out of their old group', () => {
    const groups = createGroup([record('a', ['w1', 'w2'], ['s1'])], 'b', 'New', [
      { kind: 'workspace', id: 'w2' }, { kind: 'session', id: 's1' },
    ])
    expect(groups).toEqual([record('a', ['w1']), { ...record('b', ['w2'], ['s1']), title: 'New' }])
  })

  it('renames and deletes groups without touching the others', () => {
    const groups = [record('a'), record('b'), record('c')]
    expect(renameGroup(groups, 'b', 'Renamed')[1]?.title).toBe('Renamed')
    expect(renameGroup(groups, 'missing', 'X')).toEqual(groups)
    expect(deleteGroups(groups, ['a', 'c'])).toEqual([record('b')])
  })

  it('appends assigned members to the target group and ungroups them with a null target', () => {
    const groups = [record('a', ['w1'], ['s1']), record('b', ['w2'])]
    const moved = assignMembers(groups, [{ kind: 'workspace', id: 'w1' }, { kind: 'session', id: 's1' }], 'b')
    expect(moved).toEqual([record('a'), record('b', ['w2', 'w1'], ['s1'])])
    expect(assignMembers(moved, [{ kind: 'workspace', id: 'w2' }], null)).toEqual([record('a'), record('b', ['w1'], ['s1'])])
  })

  it('saves a Session order and keeps unlisted members after the listed ones', () => {
    const groups = [record('a', [], ['s1', 's2', 's3'])]
    expect(orderSessions(groups, 'a', ['s3', 'other', 's1'])[0]?.sessionIds).toEqual(['s3', 's1', 's2'])
  })

  it('moves selected groups one step and leaves a group at the edge in place', () => {
    const groups = [record('a'), record('b'), record('c'), record('d')]
    expect(moveGroups(groups, ['b', 'd'], -1).map(group => group.id)).toEqual(['b', 'a', 'd', 'c'])
    expect(moveGroups(groups, ['a', 'b'], -1).map(group => group.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(moveGroups(groups, ['a', 'c'], 1).map(group => group.id)).toEqual(['b', 'a', 'd', 'c'])
  })

  it('prunes members that no longer exist', () => {
    const groups = [record('a', ['w1', 'gone'], ['s1', 'old'])]
    const alive = new Set(['workspace:w1', 'session:s1'])
    expect(pruneMembers(groups, member => alive.has(`${member.kind}:${member.id}`))).toEqual([record('a', ['w1'], ['s1'])])
  })
})
