/** 草稿移动：完整带走，且绝不覆盖目标已有的草稿。 */
import { describe, expect, it, vi } from 'vitest'
import { holdsDraft, moveDraft } from '../src/client/drafts/transfer.ts'
import { FakeDraftShell } from './draft-shell-fixture.client.ts'

const REFERENCED = {
  text: 'see @a',
  references: [{ source: 'reference', ref: '@a', label: 'a', appearance: 'file' as const, clipboardText: '@a', offset: 4, length: 2 }],
}

describe('moveDraft', () => {
  it('moves text, references, and attachments, and rebinds before the source lets go', () => {
    const from = new FakeDraftShell(REFERENCED, ['f1', 'f2'])
    const to = new FakeDraftShell('  ')
    const rebind = vi.fn(() => { expect(from.attachmentIds).toEqual(['f1', 'f2']) })
    expect(moveDraft(from, to, rebind)).toBe('moved')
    expect(rebind).toHaveBeenCalledExactlyOnceWith(['f1', 'f2'])
    expect(to.draftSnapshot).toEqual(REFERENCED)
    expect(to.attachmentIds).toEqual(['f1', 'f2'])
    expect(holdsDraft(from)).toBe(false)
  })

  it('replaces placed text in the target and never moves placed text out of the source', () => {
    const from = new FakeDraftShell('mine')
    const to = new FakeDraftShell('placed')
    to.placed = 'placed'
    expect(holdsDraft(to)).toBe(false)
    expect(moveDraft(to, from, vi.fn())).toBe('nothing')
    expect(moveDraft(from, to, vi.fn())).toBe('moved')
    expect([from.draftSnapshot.text, to.draftSnapshot.text]).toEqual(['', 'mine'])
  })

  it('moves the attachments beside placed text and leaves the text', () => {
    const from = new FakeDraftShell('placed', ['f1'])
    from.placed = 'placed'
    const to = new FakeDraftShell('also placed')
    to.placed = 'also placed'
    expect(moveDraft(from, to, vi.fn())).toBe('moved')
    expect([from.draftSnapshot.text, to.draftSnapshot.text]).toEqual(['placed', 'also placed'])
    expect(to.attachmentIds).toEqual(['f1'])
  })

  it('moves attachments alone without touching the target text', () => {
    const from = new FakeDraftShell('', ['f1'])
    const to = new FakeDraftShell()
    const write = vi.spyOn(to, 'setDraft')
    expect(moveDraft(from, to, vi.fn())).toBe('moved')
    expect(write).not.toHaveBeenCalled()
    expect(to.attachmentIds).toEqual(['f1'])
  })

  it.each([
    ['text', new FakeDraftShell('mine')],
    ['attachments', new FakeDraftShell('', ['own'])],
  ])('keeps both drafts when the target already holds %s', (_label, to) => {
    const from = new FakeDraftShell('theirs', ['f1'])
    const before = [to.draftSnapshot, to.attachmentIds]
    const rebind = vi.fn()
    expect(moveDraft(from, to, rebind)).toBe('kept')
    expect([to.draftSnapshot, to.attachmentIds]).toEqual(before)
    expect(from.draftSnapshot.text).toBe('theirs')
    expect(from.attachmentIds).toEqual(['f1'])
    expect(rebind).not.toHaveBeenCalled()
  })

  it('keeps the draft in place when the target refuses attachments', () => {
    const from = new FakeDraftShell('theirs', ['f1'])
    const to = new FakeDraftShell()
    to.phase = 'sending'
    expect(moveDraft(from, to, vi.fn())).toBe('kept')
    expect(from.draftSnapshot.text).toBe('theirs')
    expect(to.draftSnapshot.text).toBe('')
  })

  it.each(['adjudicating', 'submitting', 'sending'] as const)('leaves a draft alone while it is %s', (phase) => {
    const from = new FakeDraftShell('in flight')
    from.phase = phase
    const to = new FakeDraftShell()
    expect(moveDraft(from, to, vi.fn())).toBe('nothing')
    expect(from.draftSnapshot.text).toBe('in flight')
  })

  it('does nothing for a blank source', () => {
    expect(moveDraft(new FakeDraftShell(' \n'), new FakeDraftShell('mine'), vi.fn())).toBe('nothing')
  })
})
