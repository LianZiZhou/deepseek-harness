// @vitest-environment jsdom
/** The debugger window: rows in arrival order, editing, Send and Interrupt, and the launcher. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import type { ComponentProps } from 'react'
import { DebuggerWindow } from '../src/client/DebuggerWindow.tsx'
import { createDebuggerStore, type DebuggerState } from '../src/client/store.ts'
import { t } from './locale.client.ts'
import { request } from './harness.client.ts'

afterEach(() => { cleanup() })

function mount() {
  const store = createDebuggerStore()
  function useDebugger<R>(select: (state: DebuggerState) => R): R {
    return select(useSyncExternalStore(listener => store.state.subscribe(listener), () => store.state.getSnapshot()))
  }
  const props = {
    useDebugger, answer: store.answer, setOpen: store.setOpen, select: store.select, clearAnswered: store.clearAnswered, t,
  } as never as ComponentProps<typeof DebuggerWindow>
  render(<DebuggerWindow {...props} />)
  return store
}

describe('debugger window', () => {
  it('renders nothing before a message is held', () => {
    mount()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('opens on a held message and sends the edited text', async () => {
    const store = mount()
    let held!: ReturnType<typeof store.hold>
    act(() => { held = store.hold(request('a'), undefined) })
    expect(screen.getByRole('dialog', { name: t('title') })).toBeTruthy()
    expect(screen.getByText(t('hint.initial'))).toBeTruthy()
    const editor = screen.getByRole('textbox', { name: t('message') })
    expect((editor as HTMLTextAreaElement).value).toBe('TASK a')
    fireEvent.change(editor, { target: { value: 'EDITED' } })
    fireEvent.click(screen.getByRole('button', { name: t('send') }))
    await expect(held).resolves.toEqual({ action: 'send', text: 'EDITED' })
    expect(screen.getByRole('textbox', { name: t('message') })).toHaveProperty('readOnly', true)
    expect(screen.queryByRole('button', { name: t('send') })).toBeNull()
  })

  it('interrupts a response and reopens from the launcher', async () => {
    const store = mount()
    let held!: ReturnType<typeof store.hold>
    act(() => { held = store.hold(request('a', { kind: 'response', direction: 'sub-to-main', initial: false }), undefined) })
    expect(screen.getByText(t('hint.response'))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: t('interrupt') }))
    await expect(held).resolves.toEqual({ action: 'interrupt' })
    fireEvent.click(screen.getByRole('button', { name: t('close') }))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: t('launcherIdle') }))
    expect(screen.getByRole('dialog')).toBeTruthy()
  })
})
