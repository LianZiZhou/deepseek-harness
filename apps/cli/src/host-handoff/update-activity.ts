/** Counts the work a Host restart would interrupt and the part of it that an update can carry over. */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-jobs'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-subprocess'
import type {} from '@deepseek-ai/dsh-api-terminal-controller'
import { agentPlacement, isTreeChild } from './agent-placement.ts'
import { transferableJobs } from './kept-work/transferable.ts'
import type { SafePointGate } from './safe-point.ts'
import type { DesktopHostActivity } from './types.ts'
import { DesktopUpdateTaskError } from './update-task-error.ts'

/**
 * Whether messages wait in an Agent's inbox; stopping the Host discards them.
 * @param agent - live Agent.
 * @returns true when either pending list holds a message.
 */
export function hasQueuedInput(agent: Agent): boolean {
  return agent.inbox.nextTurn.length > 0 || agent.inbox.nextStep.length > 0
}

/**
 * Idle Agents that run a maintenance task, such as a manual compaction. Their status stays `idle`, but `whenIdle()`
 * settles only after the task, so one macrotask tells them from Agents without work.
 */
async function maintainingAgents(agents: readonly Agent[]): Promise<ReadonlySet<Agent>> {
  const pending = new Set(agents.filter(agent => agent.status === 'idle'))
  for (const agent of pending) {
    const settle = (): void => { pending.delete(agent) }
    void agent.whenIdle().then(settle, settle)
  }
  await new Promise<void>((resolve) => { setImmediate(resolve) })
  return new Set(pending)
}

/**
 * Running jobs that no Agent turn waits for. A shell command an Agent waits for is a job as well, but it belongs to
 * the turn, which is counted as the Agent.
 */
function backgroundJobs(jobs: Context['jobs'], agents: readonly Agent[]): number {
  const running = new Set<string>()
  // Every owner's list repeats the unowned jobs.
  for (const caller of [undefined, ...agents.map(agent => agent.id)]) {
    for (const job of jobs.list(caller)) {
      if ((job.status === 'running' || job.status === 'stopping') && !jobs.hasForegroundWaiter(job.id)) running.add(job.id)
    }
  }
  return running.size
}

/**
 * Subagent slots without a live Agent: external executions, and children that are starting or stopping. Children with
 * an Agent are counted as Agents.
 */
function agentlessSubagents(subagents: Context['subagents'], agents: readonly Agent[]): number {
  const liveChildren = new Map<Agent, number>()
  for (const agent of agents) {
    let root: Agent
    try { root = subagents.rootOf(agent) }
    catch (_outsideSubagentTrees) {
      // A subagent Session opened without its parent runs in no tree and occupies no slot.
      continue
    }
    liveChildren.set(root, (liveChildren.get(root) ?? 0) + (root === agent ? 0 : 1))
  }
  let count = 0
  for (const [root, children] of liveChildren) count += Math.max(0, subagents.capacityOf(root).running - children)
  return count
}

/**
 * Read the services every update action depends on.
 * @param ctx - booted Host context.
 * @returns the Agent and job registries.
 * @throws {@link DesktopUpdateTaskError} when either is not loaded; the Host's activity is unknown then.
 */
export function updateTaskServices(ctx: Context): Pick<Context, 'agents' | 'jobs'> {
  const agents = ctx.get('agents')
  const jobs = ctx.get('jobs')
  if (agents === undefined || jobs === undefined) {
    throw new DesktopUpdateTaskError('desktop update: task services are unavailable', 'DESKTOP_UPDATE_SERVICES_UNAVAILABLE')
  }
  return { agents, jobs }
}

/**
 * Inspect the work of every live Agent, job, subagent and terminal.
 * @param ctx - booted Host context.
 * @param gate - step gate whose waiting Agents are at a safe point.
 * @returns the activity, with `held` counting the Agents that wait at the gate or are idle with queued input and that
 * a later Host process can continue, and `ending` counting the tasks and terminals that none can. A subagent about to
 * report its result counts as running. The caller reports `held` only while the gate is closed, because nothing else
 * keeps an Agent at that point.
 * @throws {@link DesktopUpdateTaskError} when the Agent or job service is not loaded.
 */
export async function inspectUpdateActivity(ctx: Context, gate: SafePointGate): Promise<DesktopHostActivity> {
  const { agents: registry, jobs } = updateTaskServices(ctx)
  const maintaining = await maintainingAgents(registry.list())
  const agents = registry.list()
  const subagents = ctx.get('subagents')
  const busy = agents.filter(agent => agent.status === 'running' || maintaining.has(agent) || hasQueuedInput(agent)
    || (subagents !== undefined && isTreeChild(subagents, agent)))
  const held = busy.filter(agent => agentPlacement(ctx, agent) !== undefined
    && (gate.held.has(agent) || (agent.status === 'idle' && !maintaining.has(agent) && hasQueuedInput(agent))))
  const providers = [...new Set([ctx.get('subprocess'), ...agents.map(agent => agent.ctx.get('subprocess'))])]
  const terminalController = ctx.get('terminalController')
  const tasks = backgroundJobs(jobs, agents) + (subagents === undefined ? 0 : agentlessSubagents(subagents, agents))
  const transferable = terminalController?.transferable()
  return {
    agents: busy.length,
    held: held.length,
    tasks,
    terminals: terminalController?.running === true || providers.some(provider => provider?.hasRunningTerminals?.() === true),
    ending: {
      tasks: tasks - transferableJobs(ctx, jobs).length,
      terminals: providers.some(provider => provider?.hasRunningTerminals?.(transferable) === true),
    },
  }
}
