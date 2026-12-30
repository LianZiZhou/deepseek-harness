/** Host-only payloads for the blocking Agent Teams completion and idle gates. */

import type { Agent } from '@deepseek-ai/dsh-agent'
import type { TeamId, TeamTaskView } from './types.ts'

/** Payload handed to `agent-team/task-completing` before a task transitions to `completed`. */
export interface TeamTaskCompletingPayload {
  readonly teamId: TeamId
  readonly root: Agent
  readonly caller: Agent
  readonly task: TeamTaskView
  readonly signal?: AbortSignal
}

/** Payload handed to `agent-team/task-completed` when a member with in-progress tasks stops. */
export interface TeamTaskCompletedPayload {
  readonly teamId: TeamId
  readonly root: Agent
  readonly agent: Agent
  readonly turn: number
  readonly tasks: readonly TeamTaskView[]
  readonly bounceCount: number
  readonly maxBounces: number
  readonly signal: AbortSignal
}

/** Payload handed to `agent-team/teammate-idle` when a non-root teammate is about to go idle. */
export interface TeamTeammateIdlePayload {
  readonly teamId: TeamId
  readonly root: Agent
  readonly teammate: Agent
  readonly turn: number
  readonly bounceCount: number
  readonly maxBounces: number
  readonly signal: AbortSignal
}
