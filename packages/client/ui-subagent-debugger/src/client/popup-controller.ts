/**
 * Keeps the debugger popup in step with the store's `open` flag: opens the
 * popup when the window is requested, closes it when the request ends, and
 * records a browser block so the launcher can ask for a click.
 */

import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { DebuggerPopup, OpenDebuggerPopup } from './popup.ts'
import type { DebuggerStore } from './store.ts'

/** Popup state shown to the window component. */
export interface PopupState {
  /** Portal target inside the open popup, or undefined while none is open. */
  readonly root: HTMLElement | undefined
  /** Whether the browser blocked the most recent automatic open. */
  readonly blocked: boolean
}

/** The popup state and the subscription that drives it. */
export interface PopupController {
  readonly state: ObservableSnapshot<PopupState>
  /**
   * Start following the store.
   * @returns a disposer that stops following and closes the popup.
   */
  readonly attach: () => () => void
}

/**
 * Create the popup owner; it follows the store once attached.
 * @param store - debugger store whose `open` flag requests the window.
 * @param open - opens the popup; returns undefined when the browser blocks it.
 * @param title - current popup title.
 * @returns the popup state and teardown.
 */
export function createPopupController(store: DebuggerStore, open: OpenDebuggerPopup, title: () => string): PopupController {
  let snapshot: PopupState = { root: undefined, blocked: false }
  const listeners = new Set<() => void>()
  const publish = (next: PopupState): void => {
    if (next.root === snapshot.root && next.blocked === snapshot.blocked) return
    snapshot = next
    for (const listener of listeners) listener()
  }
  let popup: DebuggerPopup | undefined
  let pending = 0

  const sync = (): void => {
    const state = store.state.getSnapshot()
    const nextPending = state.entries.filter(entry => entry.status === 'pending').length
    if (state.open && popup === undefined) {
      const opened = open(title(), () => {
        popup = undefined
        publish({ root: undefined, blocked: false })
        store.setOpen(false)
      })
      if (opened === undefined) {
        publish({ root: undefined, blocked: true })
        store.setOpen(false)
        return
      }
      popup = opened
      publish({ root: opened.root, blocked: false })
    } else if (!state.open && popup !== undefined) {
      const closing = popup
      popup = undefined
      closing.close()
      publish({ root: undefined, blocked: false })
    }
    if (popup !== undefined && nextPending > pending) popup.focus()
    pending = nextPending
  }
  return {
    state: {
      getSnapshot: () => snapshot,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    },
    attach: () => {
      const unsubscribe = store.state.subscribe(sync)
      sync()
      return () => {
        unsubscribe()
        const closing = popup
        popup = undefined
        closing?.close()
        publish({ root: undefined, blocked: false })
      }
    },
  }
}
