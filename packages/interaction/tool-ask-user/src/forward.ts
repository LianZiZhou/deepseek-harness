/**
 * Delivery of a subagent's `ask_user_question` call to the agent that
 * delegated it, through the same subagent messaging that `send_message` uses.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-subagent'
import '@deepseek-ai/dsh-user-questions'

/** Question fields as the model wrote them in the tool arguments. */
export interface ToolQuestion {
  readonly id: string
  readonly question: string
  readonly header?: string
  readonly options?: readonly { readonly label: string; readonly description?: string }[]
  readonly multi_select?: boolean
}

/** Result returned to a subagent whose questions went to its delegating agent. */
export interface ForwardedQuestionResult {
  readonly forwarded: true
  /** Name of the delegating agent that received the questions. */
  readonly to: string
  readonly message: string
}

/** Output schema variant shared by the blocking and timed tool definitions. */
export const forwardedResultSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    forwarded: {
      type: 'boolean', enum: [true], required: true,
      description: 'True when the questions went to the agent that delegated you instead of the user.',
    },
    to: { type: 'string', required: true, description: 'Name of the agent that received the questions.' },
    message: { type: 'string', required: true, description: 'How the answers arrive and how to continue meanwhile.' },
  },
} as const

/**
 * Model-visible text the delegating agent receives.
 * @param from - The asking subagent's name.
 * @param callId - The asking call, so a reply can name it.
 * @param questions - Questions in the tool's own argument fields.
 * @returns The JSON message text.
 */
function leadMessage(from: string, callId: string, questions: readonly ToolQuestion[]): string {
  return JSON.stringify({
    kind: 'question_from_subagent',
    from,
    callId,
    questions: questions.map(question => ({
      id: question.id,
      question: question.question,
      ...question.header !== undefined ? { header: question.header } : {},
      ...question.options !== undefined
        ? {
          options: question.options.map(option => ({
            label: option.label,
            ...option.description !== undefined ? { description: option.description } : {},
          })),
        }
        : {},
      ...question.multi_select !== undefined ? { multi_select: question.multi_select } : {},
    })),
    instructions: `Agent ${JSON.stringify(from)} needs these answers to continue its task. `
      + `If you can answer them yourself, send the answers to ${JSON.stringify(from)} with send_message. `
      + `Otherwise ask the user with ask_user_question, then send the user's answers to ${JSON.stringify(from)} with send_message. `
      + `If no answer is available, tell ${JSON.stringify(from)} so it can continue without one.`,
  })
}

/**
 * Send a subagent's questions to its delegating agent when the user allows it.
 * @param ctx - Context carrying `userQuestions` and, optionally, `subagents`.
 * @param questions - Model-supplied questions in tool-argument form.
 * @param exec - Execution owning the calling agent, call id, and cancellation.
 * @returns The forwarded result, or `undefined` when the call is not a
 *   subagent's, the setting is off, the composition carries no subagent
 *   service, or the caller has no delegating agent; the caller then asks the
 *   user, and `ctx.userQuestions` refuses a subagent with `DELEGATED_CALLER`.
 * @throws Errors from subagent name resolution or delivery, such as an
 *   unavailable subagent tree root or cancellation.
 */
export async function forwardToDelegator(
  ctx: Context,
  questions: readonly ToolQuestion[],
  exec: Pick<ToolExecution, 'agent' | 'callId' | 'signal'>,
): Promise<ForwardedQuestionResult | undefined> {
  const agent = exec.agent
  if (agent?.session.header.origin !== 'subagent' || !ctx.userQuestions.subagentQuestionsAllowed()) return undefined
  const subagents = ctx.get('subagents')
  if (subagents === undefined) return undefined
  const names = subagents.namesOf(agent)
  if (names.parent === undefined) return undefined
  const targetId = await subagents.resolveName(agent, names.parent, exec.signal)
  await subagents.sendMessage(agent, targetId, [{ type: 'text', text: leadMessage(names.self, exec.callId, questions) }], { signal: exec.signal })
  return {
    forwarded: true,
    to: names.parent,
    message: `The user is not reachable from here, so these questions went to agent ${JSON.stringify(names.parent)}, `
      + 'which will answer them or ask the user. The answers will arrive as a message from that agent. '
      + 'Continue independent work meanwhile; if nothing else can proceed without the answers, end your turn, '
      + 'and that message will start a new turn. Do not treat this as permission.',
  }
}
