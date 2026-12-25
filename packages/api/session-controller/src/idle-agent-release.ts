/**
 * Stop Agents whose Sessions nobody follows or uses, so a long-running Host does not keep the complete log and
 * runtime of every Session opened since launch. The stored Session is unchanged and the next use resumes it.
 * @see [Use this package](../README.md#use-this-package)
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-terminal-controller'
import type {} from '@deepseek-ai/dsh-idle-context'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-terminal'
import type {} from '@deepseek-ai/dsh-workspace'
import type { ApiSessionAgentController } from './agent.ts'

/** Longest interval between two checks, in milliseconds. */
const MAX_CHECK_INTERVAL_MS = 60_000

/** Periodically releases the idle, unfollowed Agents that the Session controller started. */
export class IdleAgentRelease {
  /** Number of open holds per Session. */
  private readonly holds = new Map<SessionId, number>()
  /** Monotonic time of the last observed use; an Agent absent here is first seen by the next check. */
  private readonly usedAt = new WeakMap<Agent, number>()
  private checking = false

  /**
   * @param ctx - Host context carrying the Agent and Workspace registries.
   * @param agents - owner of the Agent handles.
   * @param idleMs - milliseconds without use after which an Agent is released; 0 keeps every Agent.
   * @param released - called after a check that released at least one Agent.
   */
  constructor(
    private readonly ctx: Context,
    private readonly agents: ApiSessionAgentController,
    private readonly idleMs: number,
    private readonly released: () => void = () => {},
  ) {}

  /** Register use observers and the periodic check; both end with the context's fiber. */
  start(): void {
    if (this.idleMs === 0) return
    const { ctx } = this
    ctx.on('agent/status', ({ agent }) => { this.touch(agent) }, { global: true })
    ctx.on('session/event', (session) => { this.touchSession(session.id) }, { global: true })
    ctx.effect(() => {
      const timer = setInterval(() => {
        void this.check().catch((error: unknown) => {
          ctx.logger.warn(`session-controller: idle Agent check failed: ${String(error)}`)
        })
      }, Math.min(MAX_CHECK_INTERVAL_MS, this.idleMs))
      timer.unref()
      return () => { clearInterval(timer) }
    }, 'session-controller: idle Agent release')
  }

  /**
   * Keep the Agents of the given Sessions while a caller follows them. Ending the last hold restarts the idle period.
   * @param sessionIds - Sessions to keep.
   * @returns the hold; disposing it more than once has no further effect.
   */
  hold(...sessionIds: SessionId[]): Disposable {
    for (const id of sessionIds) this.holds.set(id, (this.holds.get(id) ?? 0) + 1)
    let open = true
    return {
      [Symbol.dispose]: () => {
        if (!open) return
        open = false
        for (const id of sessionIds) {
          const rest = (this.holds.get(id) ?? 1) - 1
          if (rest > 0) this.holds.set(id, rest)
          else this.holds.delete(id)
          this.touchSession(id)
        }
      },
    }
  }

  /**
   * Restart an Agent's idle period.
   * @param agent - Agent a caller is about to use.
   */
  touch(agent: Agent): void {
    this.usedAt.set(agent, performance.now())
  }

  private touchSession(sessionId: SessionId): void {
    // A follow can end after the Agent registry stopped during Host teardown.
    const agent = this.ctx.get('agents')?.get(sessionId)
    if (agent !== undefined) this.touch(agent)
  }

  /** Release every Agent that has been idle long enough; a check still running makes this call a no-op. */
  async check(): Promise<void> {
    // Without storage a released Session could not be resumed.
    if (this.checking || this.ctx.get('sessionPersistence') === undefined) return
    this.checking = true
    let released = false
    try {
      for (const agent of this.ctx.agents.list()) {
        const usedAt = this.usedAt.get(agent)
        if (usedAt === undefined) this.touch(agent)
        else if (this.releasable(agent) && !await this.busy(agent)) {
          // The Agent may have been used while its activity was read.
          if (this.usedAt.get(agent) === usedAt && this.releasable(agent)) {
            await this.agents.releaseIdle(agent)
            released = true
          }
        }
      }
    } finally {
      this.checking = false
      if (released) this.released()
    }
  }

  private releasable(agent: Agent): boolean {
    const { ctx } = this
    return ctx.agents.get(agent.id) === agent
      && this.agents.owns(agent)
      && performance.now() - (this.usedAt.get(agent) ?? Infinity) >= this.idleMs
      && !this.holds.has(agent.id)
      && agent.status === 'idle'
      && agent.inbox.nextTurn.length === 0 && agent.inbox.nextStep.length === 0
      // New Session reuses a blank Session in place.
      && !ctx.sessionQuery.getListMetadata(agent.session).blank
      // Closing an Agent closes the terminals it owns, and those the user opened beside its Session.
      && (ctx.get('terminals')?.list(agent).length ?? 0) === 0
      && (ctx.get('terminalController')?.list(agent.id).length ?? 0) === 0
      // A planned cache refresh or idle compaction needs the Agent.
      && ctx.get('idleContext')?.pending(agent.id) !== true
      // A live child needs the root of its tree.
      && !ctx.agents.list().some(other => other.session.header.origin === 'subagent'
        && other.session.header.parentSession === agent.id)
  }

  /** Whether maintenance, such as compaction, or any work that refuses archiving still needs the Agent. */
  private async busy(agent: Agent): Promise<boolean> {
    let settled = false
    const settle = (): void => { settled = true }
    void agent.whenIdle().then(settle, settle)
    const activity = await this.ctx.waterfall('workspace/session-activity', { sessionId: agent.id }, () => Promise.resolve([]))
    await new Promise<void>((resolve) => { setImmediate(resolve) })
    return activity.length > 0 || !settled
  }
}
