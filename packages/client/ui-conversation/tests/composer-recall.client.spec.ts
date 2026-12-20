/** Recalling a message into the composer sets the current draft aside instead of replacing it. */
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import { expect, it, vi } from 'vitest'
import { SessionInputShell } from '../src/client/input/facade.ts'

function shell(): SessionInputShell {
  return new SessionInputShell({ actx: new Context(), defaultSink: vi.fn(), commandAttachments: {
    serialize: async () => [], release: () => {}, unsupportedNotice: () => '',
  } })
}

const SENT = brandString<MessageId>('sent-message')

it('sets a nonblank draft aside and swaps it back on restore', () => {
  const input = shell()
  try {
    input.setDraft('half-written idea')
    expect(input.recallDraft('withdrawn steering')).toBe(true)
    expect(input.state.getSnapshot().draft).toBe('withdrawn steering')
    const [aside] = input.recall.getSnapshot().setAside
    expect(aside?.draft.text).toBe('half-written idea')
    expect(input.restoreSetAside(aside?.id ?? -1)).toBe(true)
    expect(input.state.getSnapshot().draft).toBe('half-written idea')
    expect(input.recall.getSnapshot().setAside.map(entry => entry.draft.text)).toEqual(['withdrawn steering'])
  } finally { input.dispose() }
})

it('keeps a blank draft out of the set-aside list and discards entries on request', () => {
  const input = shell()
  try {
    input.setDraft('  ')
    input.recallDraft('first')
    expect(input.recall.getSnapshot().setAside).toEqual([])
    input.recallDraft('second')
    const [aside] = input.recall.getSnapshot().setAside
    input.discardSetAside(aside?.id ?? -1)
    expect(input.recall.getSnapshot().setAside).toEqual([])
    expect(input.state.getSnapshot().draft).toBe('second')
  } finally { input.dispose() }
})

it('tracks a revision until it is cancelled', () => {
  const input = shell()
  try {
    input.recallDraft('sent text', { messageId: SENT, original: 'sent text' })
    expect(input.recall.getSnapshot().revising).toEqual({ messageId: SENT, original: 'sent text' })
    input.cancelRevision()
    expect(input.recall.getSnapshot().revising).toBeNull()
    expect(input.state.getSnapshot().draft).toBe('')
  } finally { input.dispose() }
})

it('refuses recall after disposal', () => {
  const input = shell()
  input.dispose()
  expect(input.recallDraft('late')).toBe(false)
})
