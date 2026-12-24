/** The list of everything that runs, joined from the Session list, Session status, and the Host's command and terminal sets. */

import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { RunningJobView } from '@deepseek-ai/dsh-api-job-controller/types'
import type { RunningTerminal } from '@deepseek-ai/dsh-api-terminal-controller/types'
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** What an item is, in page order. */
export const RUNNING_KINDS = ['agent', 'subagent', 'command', 'terminal'] as const

/** One group of the page. */
export type RunningKind = typeof RUNNING_KINDS[number]

/** One agent, subagent, command, or terminal that runs now. */
export interface RunningItem {
  readonly kind: RunningKind
  /** The Session id of an agent or subagent, the job id of a command, or the terminal id. */
  readonly id: string
  readonly name: string
  /** The Session the item is, or the one that owns it; absent for a command no Session owns. */
  readonly sessionId?: SessionId
  /** Display title of the Session an item other than an agent belongs to. */
  readonly owner?: string
  /** Further quiet texts, such as a folder or a progress line. */
  readonly facts: readonly string[]
  /** Epoch ms when it started; absent when the Client does not know. */
  readonly since?: number
  /** Whether it waits for the user's answer. */
  readonly waiting?: true
  /** Whether an accepted stop request has not taken effect yet. */
  readonly stopping?: true
  /** Whether a tool call awaits the command. */
  readonly foreground?: true
  /** Whether an Agent opened the terminal. */
  readonly byAgent?: true
}

/** The observables the list joins. */
export interface RunningSources {
  readonly sessions: ObservableSnapshot<SessionListState>
  readonly status: ObservableSnapshot<SessionStatusSnapshot>
  readonly jobs: ObservableSnapshot<readonly RunningJobView[]>
  readonly terminals: ObservableSnapshot<readonly RunningTerminal[]>
}

function folderName(path: string): string {
  return path.split(/[\\/]+/u).findLast(part => part !== '') ?? path
}

function agentItem(row: SessionSummary, waiting: boolean, titleOf: (id: SessionId) => string | undefined): RunningItem {
  const common = { id: row.id, sessionId: row.id, name: row.displayTitle, ...waiting ? { waiting: true as const } : {} }
  if (row.origin !== 'subagent') {
    return { ...common, kind: 'agent', facts: row.cwd === undefined ? [] : [folderName(row.cwd)] }
  }
  const since = row.projectionValues?.subagentTiming?.active?.since
  const owner = row.parentId === undefined ? undefined : titleOf(row.parentId)
  return {
    ...common, kind: 'subagent', facts: [],
    ...owner === undefined ? {} : { owner }, ...since === undefined ? {} : { since },
  }
}

/**
 * Join the current values into items grouped by kind; commands and terminals keep the Host's order.
 * @param sessions - Session list with titles and lineage.
 * @param status - running state and pending request of every known Session.
 * @param jobs - unsettled jobs of every Session.
 * @param terminals - running terminals of every Session.
 * @returns the items in page order.
 */
export function runningItems(
  sessions: SessionListState,
  status: SessionStatusSnapshot,
  jobs: readonly RunningJobView[],
  terminals: readonly RunningTerminal[],
): readonly RunningItem[] {
  const titleOf = (id: SessionId): string | undefined => sessions.byId[id]?.displayTitle
  const agents: RunningItem[] = []
  for (const [id, state] of status) {
    const row = sessions.byId[id]
    if (state.running === true && row !== undefined) agents.push(agentItem(row, state.pendingInteraction !== undefined, titleOf))
  }
  const commands = jobs.map((job): RunningItem => {
    const owner = job.owner === undefined ? undefined : titleOf(job.owner)
    return {
      kind: 'command', id: job.id, name: job.description ?? job.label, since: job.startedAt,
      facts: [...job.description === undefined ? [] : [job.label], ...job.progress === undefined ? [] : [job.progress]],
      ...job.owner === undefined ? {} : { sessionId: job.owner },
      ...owner === undefined ? {} : { owner },
      ...job.status === 'stopping' ? { stopping: true } : {},
      ...job.foreground ? { foreground: true } : {},
    }
  })
  const shells = terminals.map((terminal): RunningItem => {
    const owner = titleOf(terminal.sessionId)
    return {
      kind: 'terminal', id: terminal.id, name: terminal.title, sessionId: terminal.sessionId, facts: [terminal.cwd],
      ...owner === undefined ? {} : { owner },
      ...terminal.origin === 'agent' ? { byAgent: true } : {},
    }
  })
  return [
    ...agents.filter(item => item.kind === 'agent'),
    ...agents.filter(item => item.kind === 'subagent').sort((left, right) => (left.since ?? 0) - (right.since ?? 0)),
    ...commands, ...shells,
  ]
}

/**
 * Follow the sources into one list whose reference changes only when an item does, so the frequent Session list
 * updates of a running Turn do not render the page again.
 * @param sources - the observables to join.
 * @returns the list and the disposer of its subscriptions.
 */
export function followRunningItems(sources: RunningSources): {
  readonly items: ObservableSnapshot<readonly RunningItem[]>
  readonly dispose: () => void
} {
  const read = (): readonly RunningItem[] => runningItems(
    sources.sessions.getSnapshot(), sources.status.getSnapshot(), sources.jobs.getSnapshot(), sources.terminals.getSnapshot(),
  )
  const items = createSnapshotStore(read())
  let shown = JSON.stringify(items.getSnapshot())
  const update = (): void => {
    const next = read()
    const key = JSON.stringify(next)
    if (key === shown) return
    shown = key
    items.set(next)
  }
  const releases = [sources.sessions, sources.status, sources.jobs, sources.terminals].map(source => source.subscribe(update))
  return { items, dispose: () => { for (const release of releases) release() } }
}
