/** Tells which live Agents a later Host process can continue, and where in their subagent tree each one belongs. */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SubagentContinuation } from '@deepseek-ai/dsh-subagent'

/** Whether an Agent runs an ordinary Session, which the Session controller can reopen by itself. */
function isRootAgent(agent: Agent): boolean {
  return agent.session.header.origin !== 'subagent'
}

/**
 * Locate an Agent that can stop at a step boundary and continue in a later Host process.
 * @param ctx - booted Host context.
 * @param agent - live Agent.
 * @returns its tree position, with depth 0 for a root; undefined for a subagent that has to run on, because the code
 * that started it awaits the result or its tree is not live.
 */
export function agentPlacement(ctx: Context, agent: Agent): SubagentContinuation | undefined {
  return isRootAgent(agent) ? { root: agent, depth: 0 } : ctx.get('subagents')?.continuationOf(agent)
}

/**
 * Whether an Agent is a member of a live subagent tree below its root. Such a child settles as soon as it is idle
 * without queued input, so in that state it is about to report its result to its parent.
 * @param subagents - subagent service.
 * @param agent - live Agent.
 * @returns false for roots and for subagent Sessions outside every live tree.
 */
export function isTreeChild(subagents: Context['subagents'], agent: Agent): boolean {
  if (isRootAgent(agent)) return false
  try { return subagents.rootOf(agent) !== agent }
  catch (_outsideSubagentTrees) { return false }
}
