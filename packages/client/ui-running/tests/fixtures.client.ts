import { brandString } from '@deepseek-ai/dsh-brand'
import type { RunningJobView } from '@deepseek-ai/dsh-api-job-controller/types'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { RunningTerminal, WebTerminalId } from '@deepseek-ai/dsh-api-terminal-controller/types'
import type { SessionStatus } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { JobId } from '@deepseek-ai/dsh-jobs/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

export const sid = (id: string): SessionId => brandString<SessionId>(id)

export function row(id: string, fields: Partial<SessionSummary> = {}): SessionSummary {
  return { id: sid(id), displayTitle: `Title ${id}`, running: false, retainedBy: {}, blank: false, updatedAt: 0, ...fields }
}

export function sessionList(...rows: SessionSummary[]): SessionListState {
  return { ids: rows.map(item => item.id), byId: Object.fromEntries(rows.map(item => [item.id, item])), phase: 'ready', projectionsBySession: {} }
}

export function status(running: boolean, waiting = false): SessionStatus {
  return {
    running, completionUnread: false, completionFailed: false,
    pendingInteraction: waiting ? { kind: 'question', id: 'q' } as never : undefined,
  }
}

export function job(id: string, fields: Partial<RunningJobView> = {}): RunningJobView {
  return { id: brandString<JobId>(id), kind: 'bash', label: `run ${id}`, status: 'running', foreground: false, startedAt: 1_000, ...fields }
}

export function terminal(id: string, session: string, fields: Partial<RunningTerminal> = {}): RunningTerminal {
  return { id: brandString<WebTerminalId>(id), sessionId: sid(session), title: `shell ${id}`, cwd: '/work', origin: 'user', control: 'user', ...fields }
}
