import { describe, expect, it } from 'vitest'
import { Config } from '../src/index.ts'

describe('ui-workspace-grouping host', () => {
  it('stores no groups by default and keeps saved groups', () => {
    expect(Config({}).groups?.get()).toEqual([])
    const saved = [{ id: 'a', title: 'Work', collaboration: true, workspaceIds: ['w1'], sessionIds: ['s1'] }]
    expect(Config({ groups: saved }).groups?.get()).toEqual(saved)
  })

  it('fills missing member lists of a hand-written group', () => {
    // @ts-expect-error -- a hand-edited patch may leave the member lists out.
    expect(Config({ groups: [{ id: 'a', title: 'Work' }] }).groups?.get())
      .toEqual([{ id: 'a', title: 'Work', collaboration: false, workspaceIds: [], sessionIds: [] }])
  })

  it('rejects a group without an id or title', () => {
    // @ts-expect-error -- missing id.
    expect(() => Config({ groups: [{ title: 'Work', workspaceIds: [], sessionIds: [] }] })).toThrow()
    // @ts-expect-error -- missing title.
    expect(() => Config({ groups: [{ id: 'a', workspaceIds: [], sessionIds: [] }] })).toThrow()
  })
})
