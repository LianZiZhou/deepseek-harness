#!/usr/bin/env node
/**
 * Loader driver for the question-timeout e2e: stream one fixture turn, then
 * keep the process alive until the goal-round driver has either started the
 * next goal round and that round's turn has ended, or the goal can no longer
 * receive automatic rounds.
 */

import { resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { GoalView } from '@deepseek-ai/dsh-goal'
import { runFixtureTurn } from '@deepseek-ai/dsh-loader-smoke'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { bootProductionProfile } from '../../../../test-support/loader-smoke/tests/fixtures/production-profile.ts'

const NAME = 'question-timeout-driver'
const [configPath, ...taskParts] = process.argv.slice(2)
if (configPath === undefined || taskParts.length === 0 || taskParts.every(part => part.trim() === '')) {
  throw new Error(`${NAME}: expected <config-path> <task...>`)
}

/** Whether the goal-round driver may still queue a round for this goal. */
function drivable(goal: GoalView | undefined): boolean {
  return goal?.phase === 'active' && goal.activation === 'armed'
}

/**
 * Resolve once no automatic round can start, or once the first admitted goal
 * round's turn has ended and its events are flushed.
 * @param ctx - booted Loader context.
 * @param agent - root agent that ran the fixture turn.
 */
async function awaitNextRoundDecision(ctx: Context, agent: Agent): Promise<void> {
  const decided = Promise.withResolvers<'round' | 'stopped'>()
  const disposeRound = ctx.on('session/event', (session, event) => {
    if (session === agent.session && event.type === 'user/message'
      && event.data.source.kind === 'goal' && event.data.source.round > 0) decided.resolve('round')
  })
  const disposeGoal = ctx.on('goal/changed', ({ agent: subject }) => {
    if (subject === agent && !drivable(ctx.goals.get(agent))) decided.resolve('stopped')
  })
  try {
    if (!drivable(ctx.goals.get(agent))) return
    if (await decided.promise === 'stopped') return
  } finally {
    disposeRound()
    disposeGoal()
  }
  await agent.whenIdle()
  await ctx.sessions.flush(agent.session)
}

// Plain-Node `lib` runs resolve bare imports from this package, which does not
// depend on `dsh-app-boot`; the keyless fixture needs no `.env` loading.
let ctx: Context | undefined
try {
  ctx = await bootProductionProfile({
    binName: NAME,
    profile: 'headless',
    overlayPaths: [resolve(configPath)],
  })
  const result = await runFixtureTurn(ctx, {
    task: taskParts.join(' '),
    onEvent: (sessionId: string, event: SessionEvent) => {
      process.stdout.write(`${JSON.stringify({ type: 'session_event', sessionId, event })}\n`)
    },
  })
  const agent = ctx.agents.list().find(candidate => candidate.session.id === result.sessionId)
  if (agent === undefined) throw new Error(`${NAME}: fixture agent is no longer live`)
  await awaitNextRoundDecision(ctx, agent)
  process.stdout.write(`${JSON.stringify(result)}\n`)
} catch (error: unknown) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
} finally {
  await ctx?.fiber.dispose()
}
