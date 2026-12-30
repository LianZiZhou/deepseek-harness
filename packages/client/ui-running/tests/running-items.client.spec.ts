import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { RunningJobView } from '@deepseek-ai/dsh-api-job-controller/types'
import type { RunningTerminal } from '@deepseek-ai/dsh-api-terminal-controller/types'
import { expect, it, vi } from 'vitest'
import { followRunningItems, runningItems } from '../src/client/running-items.ts'
import { job, row, sessionList, sid, status, terminal } from './fixtures.client.ts'

const SESSIONS = sessionList(
  row('main', { cwd: '/home/me/app/', running: true }),
  row('idle'),
  row('late', { parentId: sid('main'), origin: 'subagent', projectionValues: { subagentTiming: { settledMs: 0, active: { since: 20, through: 30 } } } }),
  row('early', { parentId: sid('late'), origin: 'subagent', projectionValues: { subagentTiming: { settledMs: 0, active: { since: 10, through: 30 } } } }),
  row('orphan', { origin: 'subagent' }),
)
const STATUS: SessionStatusSnapshot = new Map([
  [sid('late'), status(true, true)], [sid('main'), status(true)], [sid('idle'), status(false)],
  [sid('early'), status(true)], [sid('orphan'), status(true)], [sid('unlisted'), status(true)],
])

it('joins the running Sessions, commands, and terminals in page order', () => {
  expect(runningItems(SESSIONS, STATUS, [
    job('j1', { owner: sid('late'), description: 'Watch tests', progress: '3/10', foreground: true }),
    job('j2', { status: 'stopping' }),
    job('j3', { owner: sid('gone') }),
  ], [terminal('t1', 'main', { origin: 'agent' }), terminal('t2', 'gone')])).toEqual([
    { kind: 'agent', id: 'main', sessionId: 'main', name: 'Title main', facts: ['app'] },
    { kind: 'subagent', id: 'orphan', sessionId: 'orphan', name: 'Title orphan', facts: [] },
    { kind: 'subagent', id: 'early', sessionId: 'early', name: 'Title early', owner: 'Title late', since: 10, facts: [] },
    { kind: 'subagent', id: 'late', sessionId: 'late', name: 'Title late', owner: 'Title main', since: 20, waiting: true, facts: [] },
    { kind: 'command', id: 'j1', sessionId: 'late', name: 'Watch tests', owner: 'Title late', since: 1_000, foreground: true, facts: ['run j1', '3/10'] },
    { kind: 'command', id: 'j2', name: 'run j2', since: 1_000, stopping: true, facts: [] },
    { kind: 'command', id: 'j3', sessionId: 'gone', name: 'run j3', since: 1_000, facts: [] },
    { kind: 'terminal', id: 't1', sessionId: 'main', name: 'shell t1', owner: 'Title main', byAgent: true, facts: ['/work'] },
    { kind: 'terminal', id: 't2', sessionId: 'gone', name: 'shell t2', facts: ['/work'] },
  ])
  expect(runningItems(sessionList(row('bare')), new Map([[sid('bare'), status(true)]]), [], [])).toMatchObject([{ kind: 'agent', facts: [] }])
})

it('publishes only changes of a listed item and stops after disposal', () => {
  const sessions = createSnapshotStore(SESSIONS)
  const states = createSnapshotStore(STATUS)
  const jobs = createSnapshotStore<readonly RunningJobView[]>([])
  const terminals = createSnapshotStore<readonly RunningTerminal[]>([])
  const running = followRunningItems({ sessions, status: states, jobs, terminals })
  const listener = vi.fn()
  running.items.subscribe(listener)
  const before = running.items.getSnapshot()
  sessions.set({ ...SESSIONS, byId: { ...SESSIONS.byId, [sid('idle')]: row('idle', { updatedAt: 5 }) } })
  states.set(new Map(STATUS))
  expect(listener).not.toHaveBeenCalled()
  expect(running.items.getSnapshot()).toBe(before)
  jobs.set([job('j1')])
  terminals.set([terminal('t1', 'main')])
  expect(listener).toHaveBeenCalledTimes(2)
  expect(running.items.getSnapshot()).toHaveLength(before.length + 2)
  running.dispose()
  jobs.set([])
  expect(listener).toHaveBeenCalledTimes(2)
})
