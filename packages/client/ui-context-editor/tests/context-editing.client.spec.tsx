// @vitest-environment jsdom
/** Context reads keep only the newest response, and an apply needs a loaded snapshot and an open confirmation. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import type { SessionContextValue } from '@deepseek-ai/dsh-api-session-controller/types'
import { applyDraft, useContextLoader } from '../src/client/use-context-editing.ts'
import { CONTEXT_EDITOR_IDLE } from '../src/client/store.ts'
import { editorStore } from './harness.client.ts'

afterEach(() => { cleanup() })

const value = (cursor: number): SessionContextValue => ({ cursor, messages: [] })

describe('context editing', () => {
  it('drops a read that a newer read superseded', async () => {
    const editor = editorStore()
    const pending: ((cursor: number) => void)[] = []
    const load = vi.fn(() => new Promise<{ ok: true; value: SessionContextValue }>((resolve) => {
      pending.push((cursor) => { resolve({ ok: true, value: value(cursor) }) })
    }))
    const { result } = renderHook(() => useContextLoader({
      active: false, revision: 0, state: editor.store.getSnapshot(), actions: editor.actions, load,
    }))
    act(() => {
      result.current()
      result.current()
    })
    await act(async () => {
      pending[1]!(2)
      pending[0]!(1)
      await Promise.resolve()
    })
    expect(editor.store.getSnapshot().snapshot?.cursor).toBe(2)
  })

  it('applies nothing without a snapshot or a confirmation', async () => {
    const editor = editorStore()
    const rewrite = vi.fn()
    await applyDraft(CONTEXT_EDITOR_IDLE, editor.actions, rewrite, false)
    await applyDraft({ ...CONTEXT_EDITOR_IDLE, confirm: { kind: 'apply' } }, editor.actions, rewrite, false)
    expect(rewrite).not.toHaveBeenCalled()
  })
})

describe('context editing failures', () => {
  it('keeps the draft and reports a refused rewrite', async () => {
    const editor = editorStore()
    editor.actions.setSnapshot({ value: value(4), cursor: 4, messages: [], bySeq: {}, callOwner: {}, callResult: {} }, null)
    const rewrite = vi.fn(() => Promise.resolve({ ok: false as const, error: { message: 'moved on' } as never }))
    await applyDraft({ ...editor.store.getSnapshot(), confirm: { kind: 'apply' } }, editor.actions, rewrite, false)
    expect(editor.store.getSnapshot()).toMatchObject({ error: 'moved on', busy: false })
  })
})
