/** Test-only Loader plugin that creates an armed goal at the first real step edge. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-goal'

export const name = 'seed-armed-goal'
export const inject = ['goals']

/**
 * Create the goal whose automatic continuation the question timeout must stop.
 * @param ctx - fixture plugin context.
 */
export function apply(ctx: Context): void {
  ctx.on('agent/pre-step', ({ agent }, next) => {
    if (ctx.goals.get(agent) === undefined) {
      ctx.goals.create(agent, { objective: 'Ship the release after the user picks a target', maxGoalRounds: 5 })
    }
    return next()
  })
}
