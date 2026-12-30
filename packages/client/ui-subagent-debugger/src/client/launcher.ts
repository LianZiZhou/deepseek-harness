/** What the button that reopens the closed debugger window shows. */

import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { PopupState } from './popup-controller.ts'
import type { DebuggerState } from './store.ts'

/** Label and urgency of the launcher. */
export interface Launcher {
  readonly label: string
  /** Messages wait, or the browser needs a click to open the window. */
  readonly waiting: boolean
}

/**
 * Describe the launcher.
 * @param state - held messages.
 * @param popup - state of the debugger's popup window.
 * @param t - translator.
 * @returns the launcher, or undefined while the window is open or has nothing to show.
 */
export function launcherOf(state: DebuggerState, popup: PopupState, t: TranslateNS<'subagentDebugger'>): Launcher | undefined {
  if (popup.root !== undefined) return undefined
  if (popup.blocked) return { label: t('popupBlocked'), waiting: true }
  if (state.entries.length === 0) return undefined
  const pending = state.entries.filter(entry => entry.status === 'pending').length
  return pending > 0
    ? { label: t('launcher', { count: String(pending) }), waiting: true }
    : { label: t('launcherIdle'), waiting: false }
}
