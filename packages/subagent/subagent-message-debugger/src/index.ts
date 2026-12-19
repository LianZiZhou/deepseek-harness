/**
 * Subagent message debugger, Host half: the preferences that choose which
 * messages between agents are held, and the `subagent/before-message`
 * listener that holds each selected message on the forwarded
 * `subagent-debugger/intercept` waterfall until a browser sends, edits, or
 * interrupts it, and optionally shows the other messages read-only. The window is `@deepseek-ai/dsh-client-ui-subagent-debugger`.
 *
 * @module @deepseek-ai/dsh-subagent-message-debugger
 */
import type {} from '@deepseek-ai/dsh-settings'

import { randomUUID } from 'node:crypto'
import type { Context, Volatile } from '@deepseek-ai/cordis'
import { scopeTarget } from '@deepseek-ai/dsh-scope'
import type { SubagentBeforeMessagePayload } from '@deepseek-ai/dsh-subagent'
import z from '@deepseek-ai/schemastery'
import { applyDecision, parseDecision, textOf } from './decision.ts'
import { messageTypeOf, SubagentDebuggerSettingsFields, treatmentOf } from './settings.ts'
import type { SubagentDebuggerDecision, SubagentDebuggerInterceptRequest } from './types.ts'

export type * from './types.ts'

/** Live preferences projected to the browser. */
export interface Config {
  /** Hold a new subagent's initial task. */
  initialTasks: Volatile<boolean>
  /** Hold `send_message` messages between agents. */
  agentMessages: Volatile<boolean>
  /** Hold a subagent's settlement notice to its creator. */
  settlements: Volatile<boolean>
  /** Hold messages from a creator to a subagent. */
  mainToSub: Volatile<boolean>
  /** Hold messages from a subagent to a creator. */
  subToMain: Volatile<boolean>
  /** Show messages that are not held as read-only entries. */
  showUnheld: Volatile<boolean>
}

/** Live preferences projected to the browser. */
export const Config = z.object({
  initialTasks: SubagentDebuggerSettingsFields.initialTasks.volatile(),
  agentMessages: SubagentDebuggerSettingsFields.agentMessages.volatile(),
  settlements: SubagentDebuggerSettingsFields.settlements.volatile(),
  mainToSub: SubagentDebuggerSettingsFields.mainToSub.volatile(),
  subToMain: SubagentDebuggerSettingsFields.subToMain.volatile(),
  showUnheld: SubagentDebuggerSettingsFields.showUnheld.volatile(),
})

/**
 * Hold the selected messages of every subagent tree, show the others when
 * asked, and present the settings form.
 * @param ctx - plugin context.
 * @param config - live preferences.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
  ctx.on('subagent/before-message', async (payload: SubagentBeforeMessagePayload, next) => {
    const settings = {
      initialTasks: config.initialTasks.get(),
      agentMessages: config.agentMessages.get(),
      settlements: config.settlements.get(),
      mainToSub: config.mainToSub.get(),
      subToMain: config.subToMain.get(),
      showUnheld: config.showUnheld.get(),
    }
    const treatment = treatmentOf(settings, messageTypeOf(payload.kind, payload.initial), payload.direction)
    if (treatment === 'skip') return next()
    const { text, attachments } = textOf(payload.content)
    const passThrough: SubagentDebuggerDecision = { action: 'send' }
    const request: SubagentDebuggerInterceptRequest = {
      agent: payload.root,
      id: randomUUID(),
      kind: payload.kind,
      direction: payload.direction,
      initial: payload.initial,
      senderSessionId: payload.senderSessionId,
      senderName: payload.senderName,
      ...payload.targetSessionId === undefined ? {} : { targetSessionId: payload.targetSessionId },
      targetName: payload.targetName,
      text,
      attachments,
      subagent: payload.subagent,
      readOnly: treatment === 'show',
      signal: payload.signal,
    }
    const target = scopeTarget(payload.root, payload.root)
    if (treatment === 'show') {
      // Showing never delays delivery: the answer is ignored and a failed forward only loses the entry.
      void ctx.waterfall(target, 'subagent-debugger/intercept', request, () => Promise.resolve(passThrough))
        .catch((error: unknown) => {
          ctx.logger.debug(`subagent-debugger: a read-only message was not shown: ${error instanceof Error ? error.message : String(error)}`)
        })
      return next()
    }
    const answer = await ctx.waterfall(target, 'subagent-debugger/intercept', request, () => Promise.resolve(passThrough))
    const decision = parseDecision(answer)
    if (decision.action === 'send' && decision.text === undefined) return next()
    return applyDecision(payload.content, decision)
  })
}
