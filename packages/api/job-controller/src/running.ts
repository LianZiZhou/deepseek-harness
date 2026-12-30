/** Unsettled jobs of every live Session, replaced whole after each change of the set or of a listed field. */

import type { AgentRegistry } from '@deepseek-ai/dsh-agent'
import type { JobRegistry, JobView } from '@deepseek-ai/dsh-jobs'
import type { RunningJobsFrame, RunningJobView } from './types.ts'
import { OutputWaiter, sleep } from './wake.ts'

/** Cadence and admission bounds for one running-jobs generation. */
export interface RunningJobsOptions {
  /** Coalescing window after a lifecycle event before the next read, in milliseconds. */
  readonly flushMs: number
  /** Age at which a job a tool call still awaits enters the set, in milliseconds. */
  readonly foregroundAfterMs: number
}

function isRunning(job: JobView): job is JobView & { readonly status: RunningJobView['status'] } {
  return job.status === 'running' || job.status === 'stopping'
}

/**
 * Stream the unsettled jobs of every live Agent plus the unowned ones: one
 * frame on open, then one after each coalesced burst of lifecycle commits that
 * changed the listed fields. Output appends never cause a frame. A job a tool
 * call still awaits is listed once it is `foregroundAfterMs` old, so short
 * foreground commands do not cause frames.
 * @param registry - the live job registry.
 * @param agents - the live Agents whose jobs are listed.
 * @param options - the coalescing window and the foreground age.
 * @param signal - generation cancellation owned by the Remote stream carrier.
 * @returns the frame sequence for one generation, jobs ordered by start time.
 */
export async function* streamRunningJobs(
  registry: JobRegistry,
  agents: Pick<AgentRegistry, 'list'>,
  options: RunningJobsOptions,
  signal: AbortSignal,
): AsyncIterable<RunningJobsFrame> {
  signal.throwIfAborted()
  const waiter = new OutputWaiter()
  let admission: ReturnType<typeof setTimeout> | undefined
  // Subscribe before the first read so a commit between the read and the wait cannot be missed.
  const unsubscribe = registry.events.subscribe({ owners: 'all' }, (event) => {
    if (event.type !== 'output') waiter.wake()
  })
  const read = (): RunningJobView[] => {
    clearTimeout(admission)
    const now = Date.now()
    const listed = new Map<JobView['id'], RunningJobView>()
    let nextAdmission = Number.POSITIVE_INFINITY
    // Each caller sees its own jobs and the unowned ones; no caller sees only the unowned ones.
    for (const caller of [undefined, ...agents.list().map(agent => agent.id)]) {
      for (const job of registry.list(caller)) {
        if (!isRunning(job) || listed.has(job.id)) continue
        const foreground = job.attached === true
        const remaining = foreground ? job.startedAt + options.foregroundAfterMs - now : 0
        if (remaining > 0) {
          nextAdmission = Math.min(nextAdmission, remaining)
          continue
        }
        listed.set(job.id, {
          id: job.id, kind: job.kind, label: job.label, status: job.status, foreground, startedAt: job.startedAt,
          ...job.description === undefined ? {} : { description: job.description },
          ...job.owner === undefined ? {} : { owner: job.owner },
          ...job.progress === undefined ? {} : { progress: job.progress },
        })
      }
    }
    if (Number.isFinite(nextAdmission)) admission = setTimeout(() => { waiter.wake() }, nextAdmission)
    return [...listed.values()].sort((left, right) => left.startedAt - right.startedAt)
  }
  try {
    let jobs = read()
    let sent = JSON.stringify(jobs)
    yield { type: 'running', jobs }
    while (true) {
      await waiter.wait(signal)
      // Let a burst of commits settle into one frame.
      await sleep(options.flushMs, signal)
      if (signal.aborted) return
      jobs = read()
      const next = JSON.stringify(jobs)
      if (next === sent) continue
      sent = next
      yield { type: 'running', jobs }
    }
  } finally {
    clearTimeout(admission)
    unsubscribe()
  }
}
