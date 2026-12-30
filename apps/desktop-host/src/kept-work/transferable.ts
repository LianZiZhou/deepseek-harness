/** Selects the running jobs that can continue in a later Host process. */

import type { Context } from '@deepseek-ai/cordis'
import type { JobId } from '@deepseek-ai/dsh-jobs'
import { agentPlacement } from '../agent-placement.ts'

/** A job another process can continue. */
export interface TransferableJob {
  readonly id: JobId
  /** Whether a subagent owns it; that Session continues only with its parent. */
  readonly child: boolean
}

/**
 * List the jobs whose process can outlive this application and whose owner a later Host can continue.
 * @param ctx - booted Host context.
 * @param jobs - job registry.
 * @returns the jobs in registration order per owner.
 */
export function transferableJobs(ctx: Context, jobs: Context['jobs']): TransferableJob[] {
  const found = new Map<JobId, TransferableJob>()
  // Every owner's list repeats the unowned jobs.
  for (const job of jobs.list()) if (jobs.canHandOver(job.id)) found.set(job.id, { id: job.id, child: false })
  for (const agent of ctx.get('agents')?.list() ?? []) {
    const placement = agentPlacement(ctx, agent)
    if (placement === undefined) continue
    for (const job of jobs.list(agent.id)) {
      if (!found.has(job.id) && jobs.canHandOver(job.id)) found.set(job.id, { id: job.id, child: placement.depth > 0 })
    }
  }
  return [...found.values()]
}
