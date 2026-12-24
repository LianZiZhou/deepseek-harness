/**
 * Carries stopped turns and queued input across a Host restart. Parking stores one record per Session after its turn
 * ended at a step boundary; the next Host process continues each Session from its log and deletes the record first, so
 * a Session continues at most once.
 */

import type { Context } from '@deepseek-ai/cordis'
import { resumeDecision, type Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-goal'
import type { GoalId, GoalRef } from '@deepseek-ai/dsh-goal/types'
import { SESSION_FORMAT_VERSION, type SessionId, type UserMessage } from '@deepseek-ai/dsh-session'
import { defineDomain, type Domain, type DomainTableSpec, type KvTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import type {} from '@deepseek-ai/dsh-subagent'
import { agentPlacement } from './agent-placement.ts'
import type { HeldStep, SafePointGate } from './safe-point.ts'
import { hasQueuedInput, inspectUpdateActivity } from './update-activity.ts'
import { DesktopUpdateTaskError } from './update-task-error.ts'

/** Age after which a record is dropped: by then the user no longer expects the Session to start by itself. */
const RECORD_LIFETIME_MS = 24 * 60 * 60 * 1000

type MessageId = UserMessage['id']

/** What continues one Session in a later Host process. */
interface ParkedSession {
  /** Session format of the stored messages; another version's messages cannot be inserted into a log. */
  readonly sessionFormat: number
  /** Epoch milliseconds. */
  readonly parkedAt: number
  /** Latest turn when the Session was parked; a later one means the Session already went on. */
  readonly turn: number
  /** Pending inbox input in delivery order. */
  readonly nextStep: readonly UserMessage[]
  readonly nextTurn: readonly UserMessage[]
  /**
   * Present when a turn was stopped and must continue. `prompt` names the head of `nextTurn` when that message opened
   * the stopped turn; every other `nextTurn` message waits for a turn of its own.
   */
  readonly stopped?: { readonly prompt?: MessageId }
  /** Goal that was starting rounds by itself. */
  readonly goal?: GoalRef
  /** Present for a subagent, which continues below its live root. */
  readonly child?: {
    readonly root: SessionId
    /** Creation links between the root and the child. */
    readonly depth: number
  }
}

const messagesSchema = z.array(z.custom<UserMessage>(
  value => typeof value === 'object' && value !== null && 'id' in value && typeof value.id === 'string',
))

const sessionsTable: DomainTableSpec<SessionId, ParkedSession> = {
  valueSchema: z.strictObject({
    sessionFormat: z.int(),
    parkedAt: z.number(),
    turn: z.int().nonnegative(),
    nextStep: messagesSchema,
    nextTurn: messagesSchema,
    stopped: z.strictObject({ prompt: z.string().transform(brandString<MessageId>).exactOptional() }).exactOptional(),
    goal: z.strictObject({ id: z.string().transform(brandString<GoalId>), revision: z.int().positive() }).exactOptional(),
    child: z.strictObject({ root: z.string().transform(brandString<SessionId>), depth: z.int().positive() }).exactOptional(),
  }),
}

/** Records of the Sessions parked by the latest update, keyed by Session. */
export const parkedSessionsDomain = defineDomain({
  name: 'desktop_parked_sessions',
  version: 1,
  tables: { sessions: sessionsTable },
})

type ParkedTable = KvTable<SessionId, ParkedSession>

/** Whether a message starts a goal round; the goal driver accepts it only from the process that queued it. */
function isGoalRound(message: UserMessage): boolean {
  return message.source.kind === 'goal' && message.source.round > 0
}

/** Host-scoped parking and continuation; callers run one operation at a time. */
export class ParkedSessions {
  /** Agents parked by this process: their live inbox is newer than the record. */
  private readonly parkedHere = new WeakSet<Agent>()
  /** Lets parked subagents settle again; present after a successful {@link park}. */
  private releaseSettlements: (() => void) | undefined

  /**
   * @param ctx - booted Host context.
   * @param gate - step gate that keeps Agents at a step boundary.
   * @param stopping - aborted when the Host stops; records stored by then stay for the next process.
   */
  constructor(private readonly ctx: Context, private readonly gate: SafePointGate, private readonly stopping: AbortSignal) {}

  /**
   * End every held turn and store what continues it, together with queued input and automatically continuing goals.
   * Afterwards the gate stays closed without a lease, parked subagents no longer settle, and the Host can stop without
   * losing Session work. A failure leaves no record and continues every stopped turn, which then waits at the gate
   * again.
   * @param lock - admission lock the caller holds; losing it fails the operation.
   * @returns after all records are stored and all Session logs are flushed.
   * @throws {@link DesktopUpdateTaskError} `DESKTOP_UPDATE_WORK_RUNNING` when a turn is between boundaries, a
   * subagent is reporting its result, or a maintenance task or background work runs; nothing changed then.
   */
  async park(lock: AbortSignal): Promise<void> {
    // Held before the inspection: a child that settled afterwards would notify a parent whose record is stored.
    const releaseSettlements = this.ctx.get('subagents')?.holdSettlements()
    try {
      await this.parkAgents(lock)
    } catch (error) {
      releaseSettlements?.()
      throw error
    }
    this.releaseSettlements = releaseSettlements
  }

  private async parkAgents(lock: AbortSignal): Promise<void> {
    await this.withRecords(async (table) => {
      const activity = await inspectUpdateActivity(this.ctx, this.gate)
      lock.throwIfAborted()
      if (activity.agents !== activity.held || activity.ending.tasks > 0) {
        throw new DesktopUpdateTaskError('desktop update: work that cannot be parked is still running', 'DESKTOP_UPDATE_WORK_RUNNING')
      }
      const agents = this.ctx.agents.list().filter(agent => agentPlacement(this.ctx, agent) !== undefined)
      this.gate.pin()
      // Disarmed first: ending an armed goal's round would pause the goal, and an idle goal would start its next round.
      const goals = this.disarmGoals(agents)
      const parked = new Map<Agent, ParkedSession>()
      try {
        const stopped = await this.gate.stopTurns(agents)
        for (const agent of agents) {
          const record = this.capture(agent, stopped.get(agent), goals.get(agent))
          if (record !== undefined) parked.set(agent, record)
        }
        const saved = await Promise.allSettled([...parked].map(([agent, record]) => this.save(table, agent, record)))
        for (const result of saved) if (result.status === 'rejected') throw result.reason
        lock.throwIfAborted()
      } catch (error) {
        if (!this.stopping.aborted) await this.undo(table, parked)
        throw error
      }
      for (const agent of parked.keys()) this.parkedHere.add(agent)
    })
  }

  /**
   * Continue every parked Session. One is skipped when it no longer exists, went on by itself, or was parked more than a
   * day ago. One that fails to load is logged; a root keeps its record for the next call, and the parent of a subagent
   * is told that no result will follow.
   * @param adopt - lists kept jobs once their owners are live; continued turns do not enter a step before it settles.
   * @returns after every continued turn has started and every skipped record is deleted.
   */
  async resume(adopt: (resolveRoot: (id: SessionId) => Promise<Agent | undefined>) => Promise<void>): Promise<void> {
    try {
      await this.withRecords(async (table) => {
        const records = [...table.entries()]
        // Continued turns wait before their first step until all Sessions are live, so no subagent can finish while its
        // parent is still missing.
        this.gate.pin()
        try {
          const depths = [...new Set(records.map(([, { child }]) => child?.depth ?? 0))].sort((a, b) => a - b)
          for (const depth of depths) {
            // Together: the previous process held all of these Sessions in memory at once.
            await Promise.all(records.filter(([, { child }]) => (child?.depth ?? 0) === depth).map(async ([sessionId, record]) => {
              try {
                await this.resumeSession(table, sessionId, record)
              } catch (error) {
                this.ctx.logger.warn(`desktop update: parked session "${sessionId}" could not continue`, error)
              }
            }))
          }
          await adopt(id => this.resolveRoot(id))
        } finally {
          this.gate.release()
        }
      })
    } finally {
      this.releaseSettlements?.()
      this.releaseSettlements = undefined
    }
  }

  /** Open the records for one operation. */
  private async withRecords(operation: (table: ParkedTable) => Promise<void>): Promise<void> {
    const storage = this.ctx.get('storageDomain')
    if (storage === undefined) {
      throw new DesktopUpdateTaskError('desktop update: session storage is unavailable', 'DESKTOP_UPDATE_SERVICES_UNAVAILABLE')
    }
    const domain: Domain<typeof parkedSessionsDomain> = await storage.open(parkedSessionsDomain)
    try { await operation(domain.table('sessions')) }
    finally { await domain.close() }
  }

  /** Stop automatic goal rounds and return the goals that had them. */
  private disarmGoals(agents: readonly Agent[]): ReadonlyMap<Agent, GoalRef> {
    const armed = new Map<Agent, GoalRef>()
    const service = this.ctx.get('goals')
    if (service === undefined) return armed
    for (const agent of agents) {
      try {
        const goal = service.get(agent)
        if (goal?.phase !== 'active' || goal.activation !== 'armed') continue
        service.disarm(agent)
        armed.set(agent, { id: goal.id, revision: goal.revision })
      } catch (error) {
        // An unreadable goal never starts rounds; the Session's turn and queue are still carried over.
        this.ctx.logger.warn(`desktop update: goal of session "${agent.id}" cannot be read`, error)
      }
    }
    return armed
  }

  /**
   * Arrange a stopped or idle Agent's inbox for continuation and describe it.
   * @param agent - idle Agent.
   * @param step - step at which its turn was stopped, absent when it was idle.
   * @param goal - goal disarmed for parking.
   * @returns the record, or undefined when nothing is left to continue.
   */
  private capture(agent: Agent, step: HeldStep | undefined, goal: GoalRef | undefined): ParkedSession | undefined {
    const { inbox } = agent
    // The re-armed goal queues its round again.
    for (const { id } of [...inbox.nextStep, ...inbox.nextTurn].filter(isGoalRound)) inbox.remove(id)
    const claimed = step?.messages.filter(message => !isGoalRound(message)) ?? []
    const opensGoalRound = step !== undefined && claimed.length < step.messages.length
    const prompt = step?.step === 1 && !opensGoalRound ? claimed.at(-1)?.id : undefined
    // Stopping put the step's messages at the head of the turn queue, where each would open a turn of its own.
    const joined = prompt === undefined
      ? claimed.filter(({ id }) => inbox.remove(id))
      : inbox.splice('next-turn', 0, Math.max(0, inbox.nextTurn.findIndex(({ id }) => id === prompt)), [])
    if (joined.length > 0) inbox.splice('next-step', 0, 0, joined)
    const opening = prompt === undefined ? {} : { prompt }
    const stopped = step === undefined || opensGoalRound ? undefined : opening
    if (stopped === undefined && goal === undefined && !hasQueuedInput(agent)) return undefined
    const placement = agentPlacement(this.ctx, agent)
    return {
      sessionFormat: SESSION_FORMAT_VERSION,
      parkedAt: Date.now(),
      turn: this.ctx.agents.turnBoundaryOf(agent.session).lastTurn,
      nextStep: inbox.nextStep,
      nextTurn: inbox.nextTurn,
      ...stopped === undefined ? {} : { stopped },
      ...goal === undefined ? {} : { goal },
      ...placement === undefined || placement.depth === 0 ? {} : { child: { root: placement.root.id, depth: placement.depth } },
    }
  }

  private async save(table: ParkedTable, agent: Agent, record: ParkedSession): Promise<void> {
    await this.flush(agent)
    await table.put(agent.id, record)
  }

  private async flush(agent: Agent): Promise<void> {
    if (await this.ctx.sessions.flush(agent.session)) return
    throw new DesktopUpdateTaskError(`desktop update: session "${agent.id}" was not saved`, 'DESKTOP_UPDATE_SESSION_UNSAVED')
  }

  /** Put stopped Agents back at the gate after a failed parking. */
  private async undo(table: ParkedTable, parked: ReadonlyMap<Agent, ParkedSession>): Promise<void> {
    // An unlock that caused the failure has already opened the gate.
    if (this.gate.closed) this.gate.hold()
    try {
      await table.deleteMany([...parked.keys()].map(agent => agent.id))
    } catch (error) {
      // A surviving record is skipped later, because each turn continued below is newer than it.
      this.ctx.logger.warn('desktop update: records of a failed parking remain stored', error)
    }
    for (const [agent, record] of parked) {
      try { this.continueAgent(agent, record) }
      catch (error) { this.ctx.logger.warn(`desktop update: session "${agent.id}" could not continue after a failed parking`, error) }
    }
  }

  private async resumeSession(table: ParkedTable, sessionId: SessionId, record: ParkedSession): Promise<void> {
    if (Date.now() - record.parkedAt > RECORD_LIFETIME_MS) { await this.forget(table, sessionId, 'the record expired'); return }
    if (record.sessionFormat !== SESSION_FORMAT_VERSION) { await this.forget(table, sessionId, 'the Session format changed'); return }
    const root = await this.resolveRoot(record.child?.root ?? sessionId)
    if (root === undefined) { await this.forget(table, sessionId, 'the Session no longer exists'); return }
    const live = record.child === undefined ? root : this.ctx.agents.get(sessionId)
    if (live !== undefined) { await this.continueSession(table, live, record); return }
    const { subagents } = this.ctx
    let continued: boolean
    try {
      continued = await subagents.continueChild(root, sessionId, child => this.continueSession(table, child, record), this.stopping)
    } catch (error) {
      // Its parent has been told that the subagent failed; a record would start it again later.
      if (!this.stopping.aborted) await table.delete(sessionId)
      throw error
    }
    if (!continued) await this.forget(table, sessionId, 'the subagent runs already')
  }

  /**
   * Load a root Session.
   * @param sessionId - root Session.
   * @returns its Agent, or undefined when the Session no longer exists.
   */
  private async resolveRoot(sessionId: SessionId): Promise<Agent | undefined> {
    const controller = this.ctx.get('sessionController')
    if (controller === undefined) {
      throw new DesktopUpdateTaskError('desktop update: session restoration is unavailable', 'DESKTOP_UPDATE_SERVICES_UNAVAILABLE')
    }
    const resolved = await controller.resolveAgent(sessionId)
    if (!('error' in resolved)) return resolved.agent
    if (resolved.error.code !== 'session/not-found') throw resolved.error
    return undefined
  }

  private async forget(table: ParkedTable, sessionId: SessionId, reason: string): Promise<void> {
    this.ctx.logger.info(`desktop update: parked session "${sessionId}" is not continued: ${reason}`)
    await table.delete(sessionId)
  }

  /** Return the recorded input to a live Agent, delete its record, and start its stopped turn. */
  private async continueSession(table: ParkedTable, agent: Agent, record: ParkedSession): Promise<void> {
    const unchanged = (): boolean => agent.status === 'idle'
      && this.ctx.agents.turnBoundaryOf(agent.session).lastTurn === record.turn
    if (unchanged()) await maintenanceFinished(agent)
    if (!unchanged()) { await this.forget(table, agent.id, 'a newer turn exists'); return }
    if (!this.parkedHere.has(agent)) restoreInput(agent, record)
    await this.flush(agent)
    this.stopping.throwIfAborted()
    await table.delete(agent.id)
    // Input that arrived while the record was being deleted continued the Session.
    if (unchanged()) this.continueAgent(agent, record)
  }

  /** Re-arm the goal and start the stopped turn's successor; an Agent that was idle only has its queue back. */
  private continueAgent(agent: Agent, record: ParkedSession): void {
    if (record.goal !== undefined) this.rearmGoal(agent, record.goal)
    if (record.stopped === undefined) return
    const { inbox } = agent
    const { prompt } = record.stopped
    if (prompt !== undefined && inbox.nextTurn[0]?.id !== prompt) return
    const decision = resumeDecision(agent)
    if (decision.kind === 'unavailable') {
      this.ctx.logger.warn(`desktop update: session "${agent.id}" cannot continue: ${decision.reason}`)
      return
    }
    // The new turn takes the head of the turn queue with its first step; follow-ups must wait until that turn ends.
    const followups = inbox.splice('next-turn', prompt === undefined ? 0 : 1, Infinity, [])
    try { decision.resume() }
    finally { if (followups.length > 0) inbox.splice('next-turn', Infinity, 0, followups) }
  }

  private rearmGoal(agent: Agent, ref: GoalRef): void {
    try {
      this.ctx.get('goals')?.resume(agent, ref)
    } catch (error) {
      // The user changed the goal, or it has no rounds left; the stopped turn still continues.
      this.ctx.logger.warn(`desktop update: goal of session "${agent.id}" stays stopped`, error)
    }
  }
}

/**
 * Wait until an idle Agent can start a turn: a maintenance task, such as a compaction, refuses one. A turn started by
 * other input ends the wait.
 */
async function maintenanceFinished(agent: Agent): Promise<void> {
  const started = Promise.withResolvers<void>()
  const dispose = agent.ctx.on('agent/status', () => { started.resolve() })
  try { await Promise.race([agent.whenIdle(), started.promise]) }
  finally { dispose() }
}

/** Queue the recorded messages the inbox lacks; Agent disposal discarded them with the previous process. */
function restoreInput(agent: Agent, record: ParkedSession): void {
  const { inbox } = agent
  const queued = new Set([...inbox.nextStep, ...inbox.nextTurn].map(message => message.id))
  const missing = (messages: readonly UserMessage[]): UserMessage[] => messages.filter(message => !queued.has(message.id))
  const nextStep = missing(record.nextStep)
  if (nextStep.length > 0) inbox.splice('next-step', 0, 0, nextStep)
  const nextTurn = missing(record.nextTurn)
  if (nextTurn.length > 0) inbox.splice('next-turn', 0, 0, nextTurn)
}
