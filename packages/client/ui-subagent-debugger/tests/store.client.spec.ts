/** Debugger store: arrival order, selection, answers, and holds whose sender stops waiting. */
import { describe, expect, it } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { createDebuggerStore } from '../src/client/store.ts'
import { request } from './harness.client.ts'

describe('debugger store', () => {
  it('opens on a held message and keeps the selected pending message selected', () => {
    const store = createDebuggerStore()
    void store.hold(request('a'), 'root' as SessionId)
    void store.hold(request('b'), undefined)
    const state = store.state.getSnapshot()
    expect(state.open).toBe(true)
    expect(state.selected).toBe('a')
    expect(state.entries.map(entry => [entry.id, entry.status])).toEqual([['a', 'pending'], ['b', 'pending']])
    expect(state.entries[0]!.rootSessionId).toBe('root')
  })

  it('resolves each answer and moves the selection to the next pending message', async () => {
    const store = createDebuggerStore()
    const first = store.hold(request('a'), undefined)
    const second = store.hold(request('b'), undefined)
    const third = store.hold(request('c'), undefined)
    store.answer('a', { action: 'send', text: 'EDITED' })
    store.answer('b', { action: 'interrupt' })
    store.answer('c', { action: 'send' })
    await expect(first).resolves.toEqual({ action: 'send', text: 'EDITED' })
    await expect(second).resolves.toEqual({ action: 'interrupt' })
    await expect(third).resolves.toEqual({ action: 'send' })
    const entries = store.state.getSnapshot().entries
    expect(entries.map(entry => entry.status)).toEqual(['edited', 'interrupted', 'sent'])
    expect(entries[0]!.sentText).toBe('EDITED')
  })

  it('marks a hold cancelled when its signal aborts and ignores a later answer', async () => {
    const store = createDebuggerStore()
    const controller = new AbortController()
    const held = store.hold({ ...request('a'), signal: controller.signal }, undefined)
    controller.abort()
    await expect(held).resolves.toEqual({ action: 'send' })
    store.answer('a', { action: 'interrupt' })
    expect(store.state.getSnapshot().entries[0]!.status).toBe('cancelled')
  })

  it('lists a read-only message without opening the window or moving the selection', async () => {
    const store = createDebuggerStore()
    void store.hold(request('a'), undefined)
    store.setOpen(false)
    await expect(store.hold(request('b', { readOnly: true }), undefined)).resolves.toEqual({ action: 'send' })
    const state = store.state.getSnapshot()
    expect(state.open).toBe(false)
    expect(state.selected).toBe('a')
    expect(state.entries.map(entry => [entry.id, entry.status])).toEqual([['a', 'pending'], ['b', 'observed']])
    store.answer('b', { action: 'interrupt' })
    expect(store.state.getSnapshot().entries[1]!.status).toBe('observed')
  })

  it('clears answered messages and keeps pending ones', () => {
    const store = createDebuggerStore()
    void store.hold(request('a'), undefined)
    void store.hold(request('b'), undefined)
    store.answer('a', { action: 'send' })
    store.clearAnswered()
    expect(store.state.getSnapshot().entries.map(entry => entry.id)).toEqual(['b'])
    store.setOpen(false)
    expect(store.state.getSnapshot().open).toBe(false)
  })
})
