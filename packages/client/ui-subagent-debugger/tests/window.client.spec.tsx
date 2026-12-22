// @vitest-environment jsdom
/** The debugger window: popup lifecycle, message types, editing, search and replace, Send and Interrupt. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { EditorView } from '@codemirror/view'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { DebuggerWindow } from '../src/client/DebuggerWindow.tsx'
import type { DebuggerPopup, OpenDebuggerPopup } from '../src/client/popup.ts'
import { createPopupController } from '../src/client/popup-controller.ts'
import { createDebuggerStore } from '../src/client/store.ts'
import { t } from './locale.client.ts'
import { hook, request } from './harness.client.ts'

afterEach(() => { cleanup() })

/** A popup stand-in: a container in this document, closable as the user would. */
function fakePopups() {
  const opened: { root: HTMLElement; onClosed: () => void; closed: boolean }[] = []
  let blocked = false
  const open: OpenDebuggerPopup = (_title, onClosed) => {
    if (blocked) return undefined
    const root = document.createElement('div')
    document.body.append(root)
    const record = { root, onClosed, closed: false }
    opened.push(record)
    const popup: DebuggerPopup = { root, focus: vi.fn(), close: () => { record.closed = true; root.remove() } }
    return popup
  }
  return {
    open,
    opened,
    block: (value: boolean) => { blocked = value },
    closeByUser: () => {
      const last = opened.at(-1)!
      last.root.remove()
      last.closed = true
      last.onClosed()
    },
  }
}

function mount(popups = fakePopups()) {
  const store = createDebuggerStore()
  const controller = createPopupController(store, popups.open, () => t('title'))
  const detach = controller.attach()
  const docked = createSnapshotStore(false)
  const props = {
    useDebugger: hook(store.state),
    useDebuggerPopup: hook(controller.state),
    useLauncherDocked: hook(docked),
    answer: store.answer, setOpen: store.setOpen, select: store.select, clearAnswered: store.clearAnswered, t,
  } as never as ComponentProps<typeof DebuggerWindow>
  render(<DebuggerWindow {...props} />)
  return { store, popups, detach, docked }
}

function editorView(): EditorView {
  const content = screen.getByRole('textbox', { name: t('message') })
  return EditorView.findFromDOM(content.closest('.cm-editor') as HTMLElement)!
}

describe('debugger window', () => {
  it('renders nothing before a message is held', () => {
    const { popups } = mount()
    expect(popups.opened).toHaveLength(0)
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('opens the popup on a held message and sends the edited text', async () => {
    const { store, popups } = mount()
    let held!: ReturnType<typeof store.hold>
    act(() => { held = store.hold(request('a'), undefined) })
    expect(popups.opened).toHaveLength(1)
    const popup = within(popups.opened[0]!.root)
    expect(popup.getAllByText(t('type.task')).length).toBeGreaterThan(0)
    expect(popup.getByText(t('hint.initial'))).toBeTruthy()
    const view = editorView()
    expect(view.state.doc.toString()).toBe('TASK a')
    act(() => { view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'EDITED' } }) })
    fireEvent.click(popup.getByRole('button', { name: t('send') }))
    await expect(held).resolves.toEqual({ action: 'send', text: 'EDITED' })
    expect(editorView().state.readOnly).toBe(true)
    expect(popup.queryByRole('button', { name: t('send') })).toBeNull()
  })

  it('shows the subagent title and details beside its endpoints', () => {
    const { store, popups } = mount()
    act(() => {
      void store.hold(request('a', {
        kind: 'response', direction: 'sub-to-main', initial: false,
        senderSessionId: 'child-1' as SessionId, senderName: 'researcher', targetSessionId: 'root' as SessionId, targetName: 'lead',
        subagent: {
          id: 'child-1' as SessionId, name: 'researcher', label: 'Research the API', stopReason: 'max-tokens',
          placement: { provider: 'spawn', local: true, creatorName: 'lead', depth: 2 },
        },
      }), undefined)
    })
    const popup = within(popups.opened[0]!.root)
    expect(popup.getAllByText('Research the API').length).toBeGreaterThan(1)
    const info = within(popup.getByLabelText(t('info.heading')))
    expect(info.getAllByText('child-1').length).toBeGreaterThan(0)
    expect(info.getByText(t('stopReason.maxTokens'))).toBeTruthy()
    expect(info.getByText(`spawn · ${t('info.local')}`)).toBeTruthy()
    expect(info.getByText('2')).toBeTruthy()
  })

  it('shows a read-only message without actions and labels an unknown stop reason verbatim', () => {
    const { store, popups } = mount()
    act(() => { void store.hold(request('a'), undefined) })
    act(() => {
      void store.hold(request('b', {
        readOnly: true, kind: 'response', direction: 'sub-to-main', initial: false,
        subagent: { id: 'child-2' as SessionId, name: 'child-2', stopReason: 'timeout' },
      }), undefined)
    })
    const popup = within(popups.opened[0]!.root)
    fireEvent.click(popup.getByText('child-2', { selector: 'span' }))
    expect(popup.getAllByText(t('status.observed')).length).toBeGreaterThan(0)
    expect(popup.getByText(t('hint.observed'))).toBeTruthy()
    expect(popup.getByText('timeout')).toBeTruthy()
    expect(popup.queryByRole('button', { name: t('send') })).toBeNull()
    expect(editorView().state.readOnly).toBe(true)
  })

  it('replaces every match from the search and replace panel', async () => {
    const { store, popups } = mount()
    let held!: ReturnType<typeof store.hold>
    act(() => { held = store.hold(request('a', { text: 'alpha beta alpha', initial: false }), undefined) })
    const popup = within(popups.opened[0]!.root)
    expect(popup.getAllByText(t('type.message')).length).toBeGreaterThan(0)
    fireEvent.click(popup.getByRole('button', { name: t('searchReplace') }))
    fireEvent.change(popup.getByPlaceholderText(t('search.find')), { target: { value: 'alpha' } })
    fireEvent.change(popup.getByPlaceholderText(t('search.replace')), { target: { value: 'gamma' } })
    fireEvent.click(popup.getByRole('button', { name: t('search.replaceAll') }))
    expect(editorView().state.doc.toString()).toBe('gamma beta gamma')
    fireEvent.click(popup.getByRole('button', { name: t('send') }))
    await expect(held).resolves.toEqual({ action: 'send', text: 'gamma beta gamma' })
  })

  it('interrupts a settlement notice and reopens the closed popup from the launcher', async () => {
    const { store, popups } = mount()
    let held!: ReturnType<typeof store.hold>
    act(() => { held = store.hold(request('a', { kind: 'response', direction: 'sub-to-main', initial: false }), undefined) })
    const popup = within(popups.opened[0]!.root)
    expect(popup.getAllByText(t('type.settlement')).length).toBeGreaterThan(0)
    fireEvent.click(popup.getByRole('button', { name: t('interrupt') }))
    await expect(held).resolves.toEqual({ action: 'interrupt' })
    act(() => { popups.closeByUser() })
    fireEvent.click(screen.getByRole('button', { name: t('launcherIdle') }))
    expect(popups.opened).toHaveLength(2)
    expect(popups.opened[0]!.closed).toBe(true)
  })

  it('asks for a click when the browser blocks the popup', () => {
    const popups = fakePopups()
    popups.block(true)
    const { store } = mount(popups)
    act(() => { void store.hold(request('a'), undefined) })
    expect(popups.opened).toHaveLength(0)
    popups.block(false)
    fireEvent.click(screen.getByRole('button', { name: t('popupBlocked') }))
    expect(popups.opened).toHaveLength(1)
    expect(screen.queryByRole('button', { name: t('popupBlocked') })).toBeNull()
  })

  it('leaves the floating launcher out while the composer area holds it', () => {
    const popups = fakePopups()
    popups.block(true)
    const { store, docked } = mount(popups)
    act(() => { void store.hold(request('a'), undefined) })
    expect(screen.getByRole('button', { name: t('popupBlocked') })).toBeTruthy()
    act(() => { docked.set(true) })
    expect(screen.queryByRole('button', { name: t('popupBlocked') })).toBeNull()
  })

  it('closes the popup when the plugin detaches', () => {
    const { store, popups, detach } = mount()
    act(() => { void store.hold(request('a'), undefined) })
    act(() => { detach() })
    expect(popups.opened[0]!.closed).toBe(true)
  })
})
