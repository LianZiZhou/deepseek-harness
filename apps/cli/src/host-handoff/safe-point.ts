/** Stops Agents at the boundary between two model steps while an update waits to restart the Host. */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentCancelCause } from '@deepseek-ai/dsh-agent'
import type { UserMessage } from '@deepseek-ai/dsh-session'
import { agentPlacement } from './agent-placement.ts'

/**
 * Cause logged for a turn that stops so its Session can continue in the next Host process. `hook` with this reason
 * keeps the turn apart from a user's Stop and from Agent disposal, which `session-auto-resume` continues by itself.
 */
export const PARK_CAUSE = { kind: 'hook', reason: 'desktop-update/parked' } as const satisfies AgentCancelCause

/** The step an Agent was about to enter when it stopped. */
export interface HeldStep {
  /** Position in the open turn; at 1 the turn has not reached a model request. */
  readonly step: number
  /** Messages the step took from the inbox, in order. */
  readonly messages: readonly UserMessage[]
}

/** Resolve when the gate opens or the turn is cancelled, whichever comes first. */
async function openedOrCancelled(opened: Promise<void>, signal: AbortSignal): Promise<void> {
  const cancelled = Promise.withResolvers<void>()
  const onAbort = (): void => { cancelled.resolve() }
  signal.addEventListener('abort', onAbort, { once: true })
  try { await Promise.race([opened, cancelled.promise]) }
  finally { signal.removeEventListener('abort', onAbort) }
}

/**
 * Admission of new steps for every Agent that a later Host process can continue. While the gate is closed, each one
 * waits before its next step: the previous step and its tool calls are complete and logged, and the next model request
 * has not been built. Subagents whose caller awaits their result run on. Cancelling a waiting turn ends the wait.
 * Disposing the owning context leaves the gate as it is; the Agents end with the Host.
 */
export class SafePointGate {
  /** Settles when the gate opens; present while it is closed. */
  private closing: PromiseWithResolvers<void> | undefined
  private lease: ReturnType<typeof setTimeout> | undefined
  private readonly waiting = new Map<Agent, HeldStep>()
  /** First step stopped per Agent; present while {@link stopTurns} runs. */
  private stopped: Map<Agent, HeldStep> | undefined

  /**
   * @param ctx - Host context that owns the listener and the lease timer.
   * @param leaseMs - Milliseconds after the latest {@link hold} before the gate opens by itself.
   * @param opened - called after each {@link release}, including the one at the end of the lease; it must not throw.
   */
  constructor(private readonly ctx: Context, private readonly leaseMs: number, private readonly opened: () => void = () => {}) {
    // Before every other listener, so compaction and goal checks run for the step that is really entered.
    ctx.on('agent/pre-step', async ({ agent, step, messages, signal }, next) => {
      if (agentPlacement(ctx, agent) !== undefined) await this.pass(agent, { step, messages }, signal)
      return next()
    }, { prepend: true })
    ctx.effect(() => () => { clearTimeout(this.lease) }, 'desktop update: safe-point lease')
  }

  /** Whether Agents wait before their next step. */
  get closed(): boolean { return this.closing !== undefined }

  /** Agents waiting at the gate, with the step each one was about to enter. */
  get held(): ReadonlyMap<Agent, HeldStep> { return this.waiting }

  /** Close the gate, or renew the lease of a closed one, and ask tools that only wait to end their Agent's step. */
  hold(): void {
    this.pin()
    this.ctx.emit('agent/step-end-requested')
    this.lease = setTimeout(() => { this.release() }, this.leaseMs)
  }

  /** Close the gate without a lease; only {@link release} opens it. */
  pin(): void {
    clearTimeout(this.lease)
    this.closing ??= Promise.withResolvers<void>()
  }

  /** Open the gate; waiting turns continue with the step they were about to enter. */
  release(): void {
    clearTimeout(this.lease)
    this.closing?.resolve()
    this.closing = undefined
    this.opened()
  }

  /**
   * End every waiting turn and return its messages to the inbox. A turn that opens before this settles, such as one
   * woken by a message sent meanwhile, ends the same way instead of waiting.
   * @param agents - Agents to wait for, all of which this gate can hold.
   * @returns the first step stopped for each Agent, once all of `agents` are idle.
   */
  async stopTurns(agents: readonly Agent[]): Promise<ReadonlyMap<Agent, HeldStep>> {
    const stopped = this.stopped = new Map(this.waiting)
    try {
      for (const agent of stopped.keys()) agent.cancel(PARK_CAUSE, { keepInbox: true })
      await Promise.all(agents.map(agent => agent.whenIdle()))
    } finally {
      this.stopped = undefined
    }
    return stopped
  }

  private async pass(agent: Agent, step: HeldStep, signal: AbortSignal): Promise<void> {
    if (this.stopped !== undefined) {
      if (!this.stopped.has(agent)) this.stopped.set(agent, step)
      agent.cancel(PARK_CAUSE, { keepInbox: true })
    }
    // A hold that begins while an earlier one ends keeps the turn waiting.
    while (this.closing !== undefined && !signal.aborted) {
      this.waiting.set(agent, step)
      try { await openedOrCancelled(this.closing.promise, signal) }
      finally { this.waiting.delete(agent) }
    }
    signal.throwIfAborted()
  }
}
