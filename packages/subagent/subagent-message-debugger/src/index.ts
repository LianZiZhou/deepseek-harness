/**
 * Subagent message debugger, Host half: the preferences that choose which
 * messages between agents are held, and the `subagent/before-message`
 * listener that holds each selected message on the forwarded
 * `subagent-debugger/intercept` waterfall until a browser sends, edits, or
 * interrupts it. The window is `@deepseek-ai/dsh-client-ui-subagent-debugger`.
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
import { holdsMessage, SubagentDebuggerSettingsFields } from './settings.ts'
import type { SubagentDebuggerDecision } from './types.ts'

export type * from './types.ts'

/** Live preferences projected to the browser. */
export interface Config {
  /** Hold requests: initial tasks and `send_message` follow-ups. */
  requests: Volatile<boolean>
  /** Hold responses: a subagent's settlement notice to its creator. */
  responses: Volatile<boolean>
  /** Hold messages from a creator to a subagent. */
  mainToSub: Volatile<boolean>
  /** Hold messages from a subagent to a creator. */
  subToMain: Volatile<boolean>
}

/** Live preferences projected to the browser. */
export const Config = z.object({
  requests: SubagentDebuggerSettingsFields.requests.volatile(),
  responses: SubagentDebuggerSettingsFields.responses.volatile(),
  mainToSub: SubagentDebuggerSettingsFields.mainToSub.volatile(),
  subToMain: SubagentDebuggerSettingsFields.subToMain.volatile(),
})

/**
 * Hold the selected messages of every subagent tree and present the settings form.
 * @param ctx - plugin context.
 * @param config - live preferences.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
  ctx.on('subagent/before-message', async (payload: SubagentBeforeMessagePayload, next) => {
    const settings = {
      requests: config.requests.get(),
      responses: config.responses.get(),
      mainToSub: config.mainToSub.get(),
      subToMain: config.subToMain.get(),
    }
    if (!holdsMessage(settings, payload.kind, payload.direction)) return next()
    const { text, attachments } = textOf(payload.content)
    const passThrough: SubagentDebuggerDecision = { action: 'send' }
    const answer = await ctx.waterfall(scopeTarget(payload.root, payload.root), 'subagent-debugger/intercept', {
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
      signal: payload.signal,
    }, () => Promise.resolve(passThrough))
    const decision = parseDecision(answer)
    if (decision.action === 'send' && decision.text === undefined) return next()
    return applyDecision(payload.content, decision)
  })
}
