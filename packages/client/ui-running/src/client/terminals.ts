/** Running terminals of every Session: the Host's set, and opening and closing one through the right Sidebar. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-terminal-controller/client'
import type { RunningTerminal } from '@deepseek-ai/dsh-api-terminal-controller/types'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-terminal/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { followHostSet } from './host-set.ts'
import { TerminalOpener, type RequestedTerminal, type TerminalOpenerInjected } from './TerminalOpener.tsx'

/** Kind of the terminal plugin's right Sidebar tab. */
const TERMINAL_TAB = 'terminal'

/** What the page does with one terminal. */
export interface TerminalActions {
  /** Show the terminal's Session and the terminal in its Sidebar. */
  readonly open: (terminal: RequestedTerminal) => void
  /** Close the terminal; resolves to whether the request was accepted. */
  readonly stop: (terminal: RequestedTerminal) => Promise<boolean>
}

/**
 * Follow the running terminals into `terminals` while the current Peer may read them; the set is empty otherwise.
 * @param ctx - Context whose fiber injects the terminal and right Sidebar services and owns the installation.
 * @param terminals - receives the Host's set.
 * @param openSession - shows a Session's conversation.
 * @returns the terminal actions.
 */
export function installTerminals(
  ctx: Context, terminals: SnapshotStore<readonly RunningTerminal[]>, openSession: (id: SessionId) => void,
): TerminalActions {
  const { sidebarRight, sidebarRightTabs, webTerminals } = ctx
  const { terminal: terminalRemote } = ctx.remote
  const requested = createSnapshotStore<RequestedTerminal | undefined>(undefined)
  const tabOf = ({ id, sessionId }: RequestedTerminal) => sidebarRight.tabsIn(sessionId)
    .find(tab => tab.kind === TERMINAL_TAB && webTerminals.boundTerminal(sessionId, tab.contentId) === id)
  const reveal = (sessionId: SessionId): void => {
    const terminal = requested.getSnapshot()
    if (terminal?.sessionId !== sessionId || sidebarRight.mounted.getSnapshot() !== sessionId) return
    requested.set(undefined)
    const shown = tabOf(terminal)
    if (shown !== undefined) {
      if (!sidebarRight.isExpanded()) sidebarRight.toggleExpanded()
      sidebarRight.focus(shown.id)
      return
    }
    // Without the terminal plugin no tab kind can show the terminal, and the open Session is all there is to show.
    if (sidebarRightTabs.get(TERMINAL_TAB) === undefined) return
    const before = new Set(sidebarRight.tabsIn(sessionId).map(tab => tab.id))
    sidebarRight.openTab(TERMINAL_TAB, { params: { terminalId: terminal.id } })
    // Binding before the body mounts keeps the tab attached to this terminal across reload.
    const opened = sidebarRight.tabsIn(sessionId).find(tab => tab.kind === TERMINAL_TAB && !before.has(tab.id))
    if (opened !== undefined) webTerminals.bind(sessionId, opened.contentId, terminal.id)
  }
  ctx.effect(() => ctx.remoteAccess.whenAccess('terminal/watchRunning', function* () {
    const host = followHostSet(ctx.remote, {
      name: 'running terminals', open: signal => terminalRemote.watchRunning(signal), read: (frame: RunningTerminal[]) => frame,
    })
    const sync = (): void => { terminals.set(host.set.getSnapshot()) }
    const release = host.set.subscribe(sync)
    yield () => {
      release()
      host.dispose()
      terminals.set([])
    }
    yield ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
      name: 'conversation.session.header.actions', id: 'running-terminal-opener',
      inject: (sessionId): TerminalOpenerInjected => ({ hooks: { requested }, reveal: () => { reveal(sessionId) } }),
    }, TerminalOpener))
  }), 'ui-running: terminals')
  return {
    open: (terminal) => {
      requested.set(terminal)
      openSession(terminal.sessionId)
    },
    stop: async (terminal) => {
      // Closing the tab that shows it also ends the terminal, and leaves no tab of an ended terminal behind.
      const shown = tabOf(terminal)
      if (shown === undefined) return (await terminalRemote.close(terminal.sessionId, terminal.id)).ok
      sidebarRight.closeIn(terminal.sessionId, shown.id)
      return true
    },
  }
}
