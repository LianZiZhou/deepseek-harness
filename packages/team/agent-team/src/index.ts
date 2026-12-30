/** Shared task boards owned by subagent tree roots. */

import { Context, Service, type Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-subagent'
import { TeamError } from './error.ts'
import { TeamJournal } from './journal.ts'
import { teamProjectionDefinition, type TeamProjectionState } from './projection.ts'
import { TeamTaskBoard } from './task-board.ts'
import type { TeamTaskCompletedPayload, TeamTaskCompletingPayload, TeamTeammateIdlePayload } from './gate-payloads.ts'
import { TEAM_STOP_HOOK_BLOCK_CAP, TeamId, type TeamTaskId } from './types.ts'
import type {
  Config,
  CreateTeamTaskRequest,
  TeamGateDecision,
  TeamTaskView,
  UpdateTeamTaskRequest,
} from './types.ts'

export type * from './types.ts'
export type * from './gate-payloads.ts'
export { TeamId, TeamMessageId, TeamTaskId } from './types.ts'
export { TeamError } from './error.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    agentTeams: TeamService
  }
  interface Events {
    /**
     * Blocking gate fired right before a shared task transitions from `in_progress`
     * to `completed` (#13). Returning `{ kind: 'block', reason }` rejects the
     * mutation with `TEAM_TASK_COMPLETION_BLOCKED` so the task remains `in_progress`.
     * @param payload - the Team, root and calling agents, and the task about to complete.
     * @mode waterfall
     */
    'agent-team/task-completing'(
      this: TeamService,
      payload: TeamTaskCompletingPayload,
      next: () => Promise<TeamGateDecision>,
    ): Promise<TeamGateDecision>
    /**
     * Blocking gate fired at `agent/turn-stopping` when a Team member still owns
     * `in_progress` tasks (#13). Returning `{ kind: 'block', reason }` steers the
     * member with corrective feedback (up to {@link TEAM_STOP_HOOK_BLOCK_CAP} times).
     * @param payload - the Team, root and stopping agents, the member's in-progress tasks, and the bounce count and limit.
     * @mode waterfall
     */
    'agent-team/task-completed'(
      this: TeamService,
      payload: TeamTaskCompletedPayload,
      next: () => Promise<TeamGateDecision>,
    ): Promise<TeamGateDecision>
    /**
     * Blocking gate fired at `agent/turn-stopping` when a non-root teammate is
     * about to go idle (#13). Returning `{ kind: 'block', reason }` steers the
     * teammate back to work (up to {@link TEAM_STOP_HOOK_BLOCK_CAP} times).
     * @param payload - the Team, root agent and idling teammate, and the bounce count and limit.
     * @mode waterfall
     */
    'agent-team/teammate-idle'(
      this: TeamService,
      payload: TeamTeammateIdlePayload,
      next: () => Promise<TeamGateDecision>,
    ): Promise<TeamGateDecision>
  }
}

/** Plain options for direct construction or live settings supplied by Cordis. */
export type TeamServiceConfig = Config | ReturnType<typeof TeamService.Config>

const DEFAULT_MAX_TASKS = 256

/** Configuration keys removed when Team reused subagent creation and messaging. */
const REMOVED_CONFIG_KEYS = ['maxMembers', 'maxMessageBytes', 'disposalTimeoutMs'] as const

/** Validate one positive safe-integer deployment limit. */
function positiveLimit(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new TeamError(`${name} must be a positive safe integer`, 'TEAM_INVALID_CONFIG')
  }
  return value
}

/** Agent Teams service backed by the exact live Lead Session log. */
export class TeamService extends TypertRemoteService {
  static inject = ['agents', 'sessions', 'sessionPersistence', 'sessionProjections', 'subagents']

  static Config = z.object({
    maxTasks: z.number().step(1).min(1).default(DEFAULT_MAX_TASKS),
    defaultEnabled: z.boolean().default(false).volatile(),
  })

  private projection!: ProjectionHandle<TeamProjectionState>
  private readonly maxTasks: number
  private readonly defaultEnabled: Volatile<boolean>
  private readonly stopHookBounces = new WeakMap<Session, number>()
  private journal!: TeamJournal
  private tasks!: TeamTaskBoard

  constructor(ctx: Context, config: TeamServiceConfig = {}) {
    super(ctx, 'agentTeams')
    for (const key of REMOVED_CONFIG_KEYS) {
      if (Object.hasOwn(config, key)) {
        throw new TeamError(
          `agent-team: ${key} is no longer supported; teammates are subagents, so subagent limits and inbox delivery apply`,
          'TEAM_INVALID_CONFIG',
        )
      }
    }
    this.maxTasks = positiveLimit('maxTasks', config.maxTasks ?? DEFAULT_MAX_TASKS)
    const { defaultEnabled = false } = config
    this.defaultEnabled = typeof defaultEnabled === 'boolean' ? TeamService.Config({ defaultEnabled }).defaultEnabled : defaultEnabled
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx
    this.projection = await ctx.sessionProjections.register(teamProjectionDefinition)
    this.journal = new TeamJournal(ctx, this.projection)
    this.tasks = new TeamTaskBoard(ctx, this.journal, this.maxTasks, async (caller, root, task, signal) => {
      return await ctx.waterfall(
        this,
        'agent-team/task-completing',
        { teamId: TeamId(root.id), root, caller, task, ...signal === undefined ? {} : { signal } },
        () => Promise.resolve<TeamGateDecision>({ kind: 'allow' }),
      )
    })

    // Reset consecutive turn-stopping gate bounces whenever the agent performs tool work.
    ctx.on('session/event', (session, event) => {
      if (event.type === 'tool/result') {
        this.stopHookBounces.delete(session)
      }
    })

    // Enforce blocking TaskCompleted and TeammateIdle gates at turn-stopping boundary (#13).
    ctx.on('agent/turn-stopping', async ({ agent, turn, signal }) => {
      if (signal.aborted) return
      let root: Agent
      try {
        root = ctx.subagents.rootOf(agent)
      } catch {
        return
      }
      if (this.projection.stateOf(root.session).enabled !== true) return

      const bounceCount = this.stopHookBounces.get(agent.session) ?? 0
      if (bounceCount >= TEAM_STOP_HOOK_BLOCK_CAP) return

      const ownedInProgress = this.tasks.list(root)
        .filter(task => task.status === 'in_progress' && task.ownerId === agent.id)
      const isTeammate = agent !== root
      if (ownedInProgress.length === 0 && !isTeammate) return

      await ctx.sessions.flush(agent.session)
      signal.throwIfAborted()

      const teamId = TeamId(root.id)
      if (ownedInProgress.length > 0) {
        const decision = await ctx.waterfall(
          this,
          'agent-team/task-completed',
          {
            teamId,
            root,
            agent,
            turn,
            tasks: ownedInProgress,
            bounceCount,
            maxBounces: TEAM_STOP_HOOK_BLOCK_CAP,
            signal,
          },
          () => Promise.resolve<TeamGateDecision>({ kind: 'allow' }),
        )
        signal.throwIfAborted()
        if (decision.kind === 'block') {
          const nextBounce = bounceCount + 1
          this.stopHookBounces.set(agent.session, nextBounce)
          agent.steer(createUserMessage({
            content: [{ type: 'text', text: decision.reason }],
            source: { kind: 'team-gate-feedback', gate: 'task-completed', bounce: nextBounce },
          }))
          return
        }
      }

      if (isTeammate) {
        const decision = await ctx.waterfall(
          this,
          'agent-team/teammate-idle',
          {
            teamId,
            root,
            teammate: agent,
            turn,
            bounceCount,
            maxBounces: TEAM_STOP_HOOK_BLOCK_CAP,
            signal,
          },
          () => Promise.resolve<TeamGateDecision>({ kind: 'allow' }),
        )
        signal.throwIfAborted()
        if (decision.kind === 'block') {
          const nextBounce = bounceCount + 1
          this.stopHookBounces.set(agent.session, nextBounce)
          agent.steer(createUserMessage({
            content: [{ type: 'text', text: decision.reason }],
            source: { kind: 'team-gate-feedback', gate: 'teammate-idle', bounce: nextBounce },
          }))
        }
      }
    })

    ctx.on('agent/created', async ({ agent, source, signal }) => {
      // Child activation ownership is registered after agent/created settles.
      if (source !== 'startup' || agent.session.header.origin === 'subagent') return
      if (!this.defaultEnabled.get() || this.projection.stateOf(agent.session).enabled !== undefined) return
      await this.setEnabled(agent, true, signal)
    })
  }

  /**
   * Read the Team selection shared by the caller's subagent tree.
   * @param caller - exact live root or descendant.
   * @returns whether Team tools and guidance are enabled.
   */
  isEnabled(caller: Agent): boolean {
    const root = this.ctx.subagents.rootOf(caller)
    return this.projection.stateOf(root.session).enabled === true
  }

  /**
   * Save a root Session's Team selection without stopping children or deleting tasks.
   * The selection takes effect before awaiting persistence. The Team tool provider updates the
   * tree's tools from the logged selection; prompt providers read the selection when evaluated. Task mutations
   * check the current mode when their queued operation starts; admitted operations finish.
   * @param agent - exact live root whose tree receives the selection.
   * @param enabled - selected Team mode.
   * @param signal - cancellation checked before changing the selection.
   * @returns fulfillment after the selection flushes.
   * @throws when called by a descendant or persistence fails. An appended selection remains active;
   * retrying the same selection flushes without a duplicate event.
   */
  @Remote
  async setEnabled(agent: Agent, enabled: boolean, signal?: AbortSignal): Promise<void> {
    const root = this.ctx.subagents.rootOf(agent)
    if (root !== agent) throw new TeamError('change Team mode from the root Session', 'TEAM_LEAD_REQUIRED')
    signal?.throwIfAborted()
    if (this.isEnabled(root) !== enabled) root.session.append('team/mode', { enabled })
    await this.ctx.sessions.flush(root.session)
  }

  /**
   * Create one unowned pending task in the Team Lead log.
   * @param caller - exact live Team member creating the task.
   * @param request - task text, blockers, and advisory write scopes.
   * @param signal - cancellation before the task event is appended; omitted means no cancellation.
   * @returns the revision-one task view.
   * @throws TEAM_TASK_PERSISTENCE_UNCONFIRMED when the task is visible but durability is unknown; read it before retrying.
   */
  async createTask(caller: Agent, request: CreateTeamTaskRequest, signal?: AbortSignal): Promise<TeamTaskView> {
    return await this.tasks.create(caller, this.ctx.subagents.rootOf(caller), request, signal)
  }

  /**
   * Return one task, including a deleted tombstone.
   * @param caller - exact live Team member reading the task.
   * @param id - Team-local task identity.
   * @returns the latest task value and derived readiness diagnostics.
   */
  getTask(caller: Agent, id: TeamTaskId): TeamTaskView {
    return this.tasks.get(this.ctx.subagents.rootOf(caller), id)
  }

  /**
   * List current non-deleted tasks in numeric creation order.
   * @param caller - exact live Team member reading the board.
   * @returns detached current task views.
   */
  listTasks(caller: Agent): TeamTaskView[] {
    return this.tasks.list(this.ctx.subagents.rootOf(caller))
  }

  /**
   * Compare-and-set one authorized task transition.
   * @param caller - exact live Team member authorizing the mutation.
   * @param request - task identity, expected revision, action, and action fields.
   * @param signal - cancellation before the task event is appended; omitted means no cancellation.
   * @returns the committed next task revision.
   * @throws TEAM_TASK_PERSISTENCE_UNCONFIRMED when the task is visible but durability is unknown; read it before retrying.
   */
  async updateTask(caller: Agent, request: UpdateTeamTaskRequest, signal?: AbortSignal): Promise<TeamTaskView> {
    return await this.tasks.update(caller, this.ctx.subagents.rootOf(caller), request, signal)
  }

}

export default TeamService
