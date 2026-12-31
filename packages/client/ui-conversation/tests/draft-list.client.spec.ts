/** 草稿列表的内容：预览、归属、分组，以及哪些可以删除。 */
import { describe, expect, it } from 'vitest'
import { formatQuoteText } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { DraftSnapshot } from '../src/client/contract/draft-editor.ts'
import { draftEntries, draftPreview, groupDrafts, joinDrafts, removableDrafts, type DraftEntry } from '../src/client/drafts/draft-list.ts'
import { savedDraft, sessionList, sessionRow, workspaceList } from './draft-rows-fixture.client.ts'

const NAMES = { defaultWorkspace: 'Default', outside: 'Outside', missing: 'Gone' }

const quoted = (quote: string, rest: string): DraftSnapshot => {
  const spelling = formatQuoteText(quote)
  return { text: spelling + rest, references: [], quotes: [{ offset: 0, length: spelling.length, text: quote }] }
}

describe('draftPreview', () => {
  it('runs the lines together and cuts a very long text', () => {
    expect(draftPreview({ text: '\n\n  first line  \nsecond', references: [] })).toBe('first line second')
    expect(draftPreview({ text: 'x'.repeat(1000), references: [] })).toHaveLength(300)
  })

  it('leaves quotes out unless nothing else was written, and shows mentions by name', () => {
    expect(draftPreview(quoted('old words', 'my reply'))).toBe('my reply')
    expect(draftPreview(quoted('old words', ''))).toBe('> old words')
    const reference = { source: 'reference', ref: '@/src/app.ts', label: 'app.ts', clipboardText: '@/src/app.ts', offset: 5, length: 12 }
    expect(draftPreview({ text: 'read @/src/app.ts now', references: [reference] })).toBe('read app.ts now')
  })
})

describe('draftEntries and groupDrafts', () => {
  const sessions = sessionList([
    sessionRow('blank', { blank: true }), sessionRow('chat'), sessionRow('old'), sessionRow('loose'),
    sessionRow('aside', { origin: 'side', parentId: 'chat' as never }), sessionRow('orphan', { parentId: 'nowhere' as never }),
  ], [sessionRow('child', { origin: 'subagent', parentId: 'chat' as never })])
  const workspaces = workspaceList({ 'default-workspace': ['old'], 'beta': ['blank', 'chat'], 'empty': [] }, ['old'])
  const entries = draftEntries([
    savedDraft('chat', 'chat draft', 10), savedDraft('blank', 'blank draft', 30), savedDraft('old', 'old draft'), savedDraft('loose', 'loose', 5),
    savedDraft('gone', 'gone', 20), savedDraft('aside', 'aside', 1), savedDraft('orphan', 'orphan', 2), savedDraft('child', 'child', 3),
  ], sessions, workspaces)
  const entry = (key: string): DraftEntry => entries.find(item => item.key === key)!

  it('orders drafts by their last edit and names their Sessions', () => {
    expect(entries.map(item => item.key)).toEqual(['blank', 'gone', 'chat', 'loose', 'child', 'orphan', 'aside', 'old'])
    expect(entry('blank')).toMatchObject({ openable: true })
    expect(entry('blank').title).toBeUndefined()
    expect(entry('chat')).toMatchObject({ title: 'Title chat', openable: true, archived: false })
  })

  it('opens only Sessions the main view can show', () => {
    expect(entry('old')).toMatchObject({ archived: true, openable: false })
    for (const key of ['gone', 'aside', 'child']) expect(entry(key).openable).toBe(false)
    expect(entry('gone').title).toBeUndefined()
  })

  it('groups by Workspace, with children beside their parent, then the Sessions outside and the missing ones', () => {
    const groups = groupDrafts(entries, workspaces, NAMES)
    expect(groups.map(group => [group.title, group.items.map(item => item.key)])).toEqual([
      ['Default', ['old']], ['beta', ['blank', 'chat', 'child', 'aside']], ['Outside', ['loose', 'orphan']], ['Gone', ['gone']],
    ])
    expect(groupDrafts([entry('chat')], workspaces, NAMES).map(group => group.title)).toEqual(['beta'])
  })

  it('leaves out drafts that are being sent when picking what can be deleted', () => {
    const sending = draftEntries([savedDraft('chat', 'on its way', 1, 0, true), savedDraft('blank', 'still here')], sessions, workspaces)
    expect(removableDrafts(sending).map(item => item.key)).toEqual(['blank'])
  })

  it('joins the full texts with a divider', () => {
    expect(joinDrafts([entry('chat')])).toBe('chat draft')
    expect(joinDrafts([entry('chat'), entry('old')])).toBe('chat draft\n\n---\n\nold draft')
  })
})
