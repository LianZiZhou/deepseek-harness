/**
 * Registers the sidebar entry and the page that list everything running across Sessions: agents and subagents from the
 * Client's Session status, commands and terminals from two Host streams.
 * @see [Understand the implementation](../../README.md#understand-the-implementation)
 */

import type { Context } from '@deepseek-ai/cordis'
import type { RunningJobsFrame } from '@deepseek-ai/dsh-api-job-controller/types'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type { RunningTerminal, WebTerminalId } from '@deepseek-ai/dsh-api-terminal-controller/types'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-status/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { JobId } from '@deepseek-ai/dsh-jobs/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { followHostSet } from './host-set.ts'
import { de, en, es, fr, ja, NS, pt, ru, zh, type RunningKey } from './locales.ts'
import { followRunningItems, type RunningItem } from './running-items.ts'
import { RunningNavCount, RunningNavIcon, type RunningNavCountInjected } from './RunningNav.tsx'
import { RunningPage, type RunningPageInjected } from './RunningPage.tsx'
import { installTerminals, type TerminalActions } from './terminals.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Copy of the running page and its sidebar entry. */
    running: RunningKey
  }
}

/** Main panel and sidebar entry id of the running page. */
const PANEL_ID = 'running' as MainPanelId

/** Required services; terminals join the page only while the terminal services are available. */
export const inject = [
  'slots', 'locale', 'remote', 'remote:job', 'remote:session', 'remote:subagents', 'remoteAccess', 'sessions',
  'uiSession', 'uiSession:sessionStatus', 'uiWorkspace',
]

/**
 * Register the sidebar entry, its count, and the page while the current Peer may read every Session's commands.
 * @param ctx - Client root Context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-running: dictionaries')
  const t = ctx.locale.bind(NS)
  const { remote, sessions, uiSession: { sessionStatus }, uiWorkspace } = ctx
  const { session: sessionRemote, subagents, job: jobRemote } = remote
  const terminals = createSnapshotStore<readonly RunningTerminal[]>([])
  const openSession = (id: SessionId): void => { uiWorkspace.openSession(sessions.subagentAddress(id) ?? id) }
  let terminalActions: TerminalActions | undefined
  ctx.inject(['remote:terminal', 'webTerminals', 'sidebarRight', 'sidebarRightTabs'], (scope) => {
    scope.effect(() => {
      terminalActions = installTerminals(scope, terminals, openSession)
      return () => { terminalActions = undefined }
    }, 'ui-running: terminal actions')
  })

  const open = (item: RunningItem): void => {
    if (item.sessionId === undefined) return
    if (item.kind === 'terminal') terminalActions?.open({ id: item.id as WebTerminalId, sessionId: item.sessionId })
    else openSession(item.sessionId)
  }
  const stop = async (item: RunningItem): Promise<boolean> => {
    const { sessionId } = item
    if (sessionId === undefined) return false
    switch (item.kind) {
      case 'agent': return (await sessionRemote.cancel({ sessionId })).ok
      case 'subagent': return (await subagents.interruptByUser(sessionId)).ok
      case 'command': return (await jobRemote.kill({ sessionId, jobId: item.id as JobId })).ok
      case 'terminal': return await terminalActions?.stop({ id: item.id as WebTerminalId, sessionId }) ?? false
      /* v8 ignore next -- the switch covers every kind. */
      default: return assertNever(item.kind)
    }
  }

  ctx.remoteAccess.whenAccess('job/watchRunning', function* () {
    const jobs = followHostSet(remote, {
      name: 'running commands', open: signal => jobRemote.watchRunning(signal), read: (frame: RunningJobsFrame) => frame.jobs,
    })
    yield jobs.dispose
    const running = followRunningItems({ sessions: sessions.list, status: sessionStatus, jobs: jobs.set, terminals })
    yield running.dispose
    const hooks = { items: running.items }
    yield ctx.slots.inject('main', () => ctx.slots.register({
      name: 'main', key: PANEL_ID, locale: NS, inject: (): RunningPageInjected => ({ hooks, open, stop }),
    }, RunningPage))
    yield ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist', id: PANEL_ID, order: 12, locale: NS, label: () => t('panel'),
    }, RunningNavIcon))
    yield ctx.slots.inject('sidebar.panellist.trailing', () => ctx.slots.register({
      name: 'sidebar.panellist.trailing', id: PANEL_ID, locale: NS, inject: (): RunningNavCountInjected => ({ hooks }),
    }, RunningNavCount))
  })
}
