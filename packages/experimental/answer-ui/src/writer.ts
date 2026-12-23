/** Has a subagent write one interface program, and reports its text while it arrives. */
import type {} from '@deepseek-ai/dsh-tool-subagent/model-selection-settings'
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentOptions } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { errorMessage, HarnessError } from '@deepseek-ai/dsh-error'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm/types'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { parentAgentOptionsForDelegation, type SubagentActivation } from '@deepseek-ai/dsh-subagent'

/** What the main model asks for. */
export interface UiRequest {
  readonly title: string
  readonly brief: string
  readonly data: string
}

/** Failure of an interface request with a stable code. */
export class AnswerUiError extends HarnessError {}

/** Read the program in the first code fence of a reply, which can still be arriving; empty before the fence opens. */
function fencedProgram(reply: string): string {
  return /(?:^|\n)```[^\n`]*\n([\s\S]*?)(?:\n```|$)/.exec(reply)?.[1] ?? ''
}

/** Choose the user's default subagent model, or the parent's, with the configured effort or the least that the model offers. */
async function writerModel(ctx: Context, parent: Agent, effort: string | undefined, signal: AbortSignal): Promise<AgentOptions> {
  const { provider, model } = ctx.get('subagentModelSelection')?.defaultRoute() ?? parentAgentOptionsForDelegation(parent)
  /* v8 ignore next -- an Agent that calls a tool has a model */
  if (provider === undefined || model === undefined) return {}
  if (effort !== undefined) return { provider, model, reasoningEffort: brandString<ReasoningEffortId>(effort) }
  const { reasoning } = await ctx.llm.resolveModelInfo(provider, model, signal)
  return { provider, model, reasoningEffort: reasoning?.efforts[0]?.id }
}

/**
 * Start a subagent without tools that writes one program, and wait for it.
 * @param ctx - plugin context with `ctx.subagents`.
 * @param options.parent - Agent whose answer shows the interface.
 * @param options.instructions - program format and rules, placed before the request.
 * @param options.request - what the interface shows.
 * @param options.effort - reasoning effort of the subagent; omitted, the least that its model offers.
 * @param options.onText - receives the whole program text so far after each change.
 * @param options.signal - ends the subagent when it aborts.
 * @returns the program.
 * @throws the `SubagentError` of a subagent that does not start, and {@link AnswerUiError} `ANSWER_UI_UNFINISHED` or
 * `ANSWER_UI_NO_PROGRAM` for one that stops early or replies without a program.
 */
export async function writeInterface(ctx: Context, options: {
  readonly parent: Agent
  readonly instructions: string
  readonly request: UiRequest
  readonly effort: string | undefined
  readonly onText: (text: string) => void
  readonly signal: AbortSignal
}): Promise<string> {
  const { parent, request, signal } = options
  const childId = brandString<SessionId>(randomUUID())
  const maxDepth = ctx.subagents.resolveMaxDepth()
  const agentOptions = await writerModel(ctx, parent, options.effort, signal)
  const listeners = [
    // The request comes from a model and needs no tool, so the writer cannot act and never asks for approval.
    ctx.on('agent/created', ({ agent }) => {
      if (agent.session.id === childId) agent.ctx.tools.restrict({ allow: [] })
      return undefined
    }),
    followReply(ctx, childId, options.onText),
  ]
  let activation: SubagentActivation | undefined
  const stop = async (): Promise<void> => {
    await activation?.dispose().catch((error: unknown) => {
      ctx.logger.warn('answer-ui: the subagent did not stop cleanly: %s', errorMessage(error))
    })
  }
  const onAbort = (): void => { void stop() }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    activation = await ctx.subagents.startActivation({
      provider: 'spawn', label: request.title, delivery: 'caller', childId, parent, signal, agentOptions,
      /* v8 ignore next -- the depth setting always holds a number; only an external provider's tool has none */
      ...maxDepth === undefined ? {} : { maxDepth },
      prompt: [{
        type: 'text',
        text: `${options.instructions}\n\nWrite this interface:\n\n${request.title}\n\n${request.brief}${request.data === '' ? '' : `\n\nData, which the program declares itself:\n${request.data}`}`,
      }],
    })
    signal.throwIfAborted()
    const { stopReason, diagnostic, output } = await activation.result
    signal.throwIfAborted()
    if (stopReason !== 'completed') throw new AnswerUiError(`it stopped early: ${diagnostic ?? stopReason}`, 'ANSWER_UI_UNFINISHED')
    const reply = output.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
    const program = (fencedProgram(reply) || reply).trim()
    if (!/<[A-Z]/.test(program)) throw new AnswerUiError('its reply contains no interface', 'ANSWER_UI_NO_PROGRAM')
    return program
  } finally {
    signal.removeEventListener('abort', onAbort)
    for (const dispose of listeners) dispose()
    await stop()
  }
}

/** Report the program of the reply the writer is streaming; a retried reply starts again. */
function followReply(ctx: Context, childId: SessionId, onText: (text: string) => void): () => void {
  let reply = ''
  let program = ''
  return ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    if (agent.session.id !== childId) return
    if (frame.type === 'start') reply = ''
    if (frame.type !== 'chunk' || frame.chunk.type !== 'text-delta') return
    reply += frame.chunk.text
    const next = fencedProgram(reply)
    if (next === program) return
    program = next
    onText(program)
  })
}
