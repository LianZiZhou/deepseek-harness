// @vitest-environment jsdom
/** The launcher row of the composer area: where it docks, what it shows, and when the floating launcher returns. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { ComposerLauncher } from '../src/client/ComposerLauncher.tsx'
import type { PopupState } from '../src/client/popup-controller.ts'
import { createDebuggerStore } from '../src/client/store.ts'
import { t } from './locale.client.ts'
import { hook, request } from './harness.client.ts'

afterEach(() => { cleanup() })

/** A composer area whose dock entry sits in a wrapper that a takeover hides, as in the Conversation. */
function mount(options: { blank?: boolean; variant?: 'embedded'; takenOver?: boolean } = {}) {
  const store = createDebuggerStore()
  const popup = createSnapshotStore<PopupState>({ root: undefined, blocked: false })
  const session = createSnapshotStore({ blank: options.blank ?? false })
  const setDocked = vi.fn()
  const setOpen = vi.fn()
  const props = {
    useSession: hook(session), useDebugger: hook(store.state), useDebuggerPopup: hook(popup), setOpen, setDocked, t,
  } as never as ComponentProps<typeof ComposerLauncher>
  const view = render(
    <section data-conversation-variant={options.variant}>
      <div data-composer-seat="">
        <div style={{ display: options.takenOver === true ? 'none' : undefined }}><ComposerLauncher {...props} /></div>
      </div>
    </section>,
  )
  return { store, popup, session, setDocked, setOpen, view }
}

describe('composer launcher', () => {
  it('counts the waiting messages above the composer and reopens the window', () => {
    const { store, setDocked, setOpen } = mount()
    expect(setDocked).toHaveBeenLastCalledWith(true)
    expect(screen.queryByRole('button')).toBeNull()
    act(() => { void store.hold(request('a'), undefined) })
    fireEvent.click(screen.getByRole('button', { name: t('launcher', { count: '1' }) }))
    expect(setOpen).toHaveBeenCalledWith(true)
    act(() => { store.answer('a', { action: 'interrupt' }) })
    expect(screen.getByRole('button', { name: t('launcherIdle') })).toBeTruthy()
  })

  it('stays visible while a question or an approval replaces the composer', () => {
    const { store } = mount({ takenOver: true })
    act(() => { void store.hold(request('a'), undefined) })
    expect(screen.getByRole('button', { name: t('launcher', { count: '1' }) })).toBeTruthy()
  })

  it('leaves the new-task screen to the floating launcher until the Session starts', () => {
    const { store, session, setDocked } = mount({ blank: true })
    act(() => { void store.hold(request('a'), undefined) })
    expect(screen.queryByRole('button')).toBeNull()
    expect(setDocked).not.toHaveBeenCalled()
    act(() => { session.set({ blank: false }) })
    expect(setDocked).toHaveBeenLastCalledWith(true)
    expect(screen.getByRole('button', { name: t('launcher', { count: '1' }) })).toBeTruthy()
  })

  it('does not dock in a Conversation embedded in the right sidebar', () => {
    const { store, setDocked } = mount({ variant: 'embedded' })
    act(() => { void store.hold(request('a'), undefined) })
    expect(screen.queryByRole('button')).toBeNull()
    expect(setDocked).not.toHaveBeenCalled()
  })

  it('hides while the window is open and undocks when the Conversation closes', () => {
    const { store, popup, setDocked, view } = mount()
    act(() => { void store.hold(request('a'), undefined) })
    act(() => { popup.set({ root: document.createElement('div'), blocked: false }) })
    expect(screen.queryByRole('button')).toBeNull()
    act(() => { popup.set({ root: undefined, blocked: true }) })
    expect(screen.getByRole('button', { name: t('popupBlocked') })).toBeTruthy()
    view.unmount()
    expect(setDocked).toHaveBeenLastCalledWith(false)
  })
})
