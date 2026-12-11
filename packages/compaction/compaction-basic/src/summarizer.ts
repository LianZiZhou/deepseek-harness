/**
 * Default one-shot summarization and durable checkpoint framing.
 *
 * @module @deepseek-ai/dsh-compaction-basic/summarizer
 */

import type { Context } from '@deepseek-ai/cordis'
import { CONTEXT_WINDOW_EXCEEDED_CODE, contentHasImage, BlockAssembler, LlmError } from '@deepseek-ai/dsh-llm'
import { deepFreeze } from '@deepseek-ai/dsh-util-values'
import type {
  ContentBlock, FinishReason, GenerateOptions, Message, RequestMessage, TokenUsage, ToolSchema,
} from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'

/** Maximum progressive head-trimming retries when the summarizer itself hits prompt-too-long (#14). */
export const MAX_PTL_RETRIES = 3

/** Fraction of oldest non-system message groups dropped on each PTL retry. */
export const PTL_TRIM_RATIO = 0.2

interface SummaryConfig {
  readonly summarizationProvider: string
  readonly summarizationModel: string
  readonly maxTokens: number
}

/** Exact provider/model pair that receives one summarization request. */
export type SummaryRoute = Pick<GenerateOptions, 'provider' | 'model'>

/** Tags wrapping the structured summary inside the landed checkpoint node. */
const SUMMARY_OPEN_TAG = '<compacted-summary>'
const SUMMARY_CLOSE_TAG = '</compacted-summary>'

/**
 * The summarization directive, delivered as the FINAL user message after the
 * replayed conversation rather than as a distinct summarizer system prompt.
 * Keeping the conversation's own system prompt, tools, and message prefix in
 * front of it makes the auxiliary call a genuine prefix of the last routed
 * request, so the provider's KV cache is reused instead of invalidated.
 */
const COMPACTION_INSTRUCTION = [
  'You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.',
  '',
  'Include:',
  '- Current progress and key decisions made',
  '- Important context, constraints, or user preferences',
  '- What remains to be done (clear next steps)',
  '- Any critical data, examples, or references needed to continue',
  '',
  'Be concise, structured, and focused on helping the next LLM seamlessly continue the work.',
  '',
  '- Output only the checkpoint text: do not call any tool.',
  `- If the conversation contains an earlier ${SUMMARY_OPEN_TAG} block, preserve facts that are still true and merge newer information into this summary instead of copying it forward.`,
  '',
].join('\n')

/** Framing that makes the replacement user message established context. */
const CHECKPOINT_PREAMBLE =
  'This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context. Treat the captured context as established background and build on it without restating it. Continue the task directly from the messages that follow, without acknowledging this checkpoint.'

/**
 * The replayed conversation surface the summarizer condenses. Reproducing the
 * last routed request's system prompt, tools, and leading messages verbatim
 * lets the auxiliary call reuse the provider's warm prefix cache; the trailing
 * compaction instruction is then the only novel input.
 */
export interface SummarizationInput {
  /** The conversation's tool schemas, reused for prefix-cache alignment; absent when the request carried none. */
  readonly tools?: readonly ToolSchema[]
  /** The derived system head, when present, followed by the shadowed region in surface order. */
  readonly messages: readonly Message[]
}

/** Safe summary content plus the exact auxiliary call envelope recorded with it. */
export type SummaryResult = {
  summary: ContentBlock[]
  provider: string
  model: string
  maxTokens?: number
  /** Provider-reported usage for this summarization request. */
  usage?: TokenUsage
} & (
  | {
    /** Complete provider output before the text-only summary projection. */
    rawOutput: ContentBlock[]
    /** Identifies exactly one call through this context's `ctx.llm.stream()`. */
    llmStreamCall: true
  }
  | {
    /** Optional complete output from an unmarked template, remote, or other summarizer. */
    rawOutput?: ContentBlock[]
    /** An unmarked result does not identify a call through this context's LLM seam. */
    llmStreamCall?: never
  }
)

/**
 * Drop the oldest `ratio` fraction of non-system message groups while keeping
 * leading system messages intact and never splitting an assistant tool-call
 * message from its following tool-result messages.
 * @returns the trimmed message sequence, or `null` when fewer than 2 non-system groups remain.
 */
export function trimOldestMessageGroups(
  messages: readonly Message[],
  ratio = PTL_TRIM_RATIO,
): Message[] | null {
  const systemPrefix: Message[] = []
  let index = 0
  while (index < messages.length && messages[index]?.role === 'system') {
    // oxlint-disable-next-line typescript/no-non-null-assertion -- bounded index
    systemPrefix.push(messages[index]!)
    index += 1
  }

  const groups: Message[][] = []
  while (index < messages.length) {
    // oxlint-disable-next-line typescript/no-non-null-assertion -- bounded index
    const current = messages[index]!
    const group: Message[] = [current]
    index += 1
    if (
      current.role === 'assistant'
      && current.content.some(block => block.type === 'tool-call')
    ) {
      while (index < messages.length && messages[index]?.role === 'tool') {
        // oxlint-disable-next-line typescript/no-non-null-assertion -- bounded index
        group.push(messages[index]!)
        index += 1
      }
    }
    groups.push(group)
  }

  if (groups.length <= 1) return null
  const dropCount = Math.min(groups.length - 1, Math.max(1, Math.ceil(groups.length * ratio)))
  return [...systemPrefix, ...groups.slice(dropCount).flat()]
}

function isContextWindowError(error: unknown): boolean {
  return error instanceof LlmError && error.code === CONTEXT_WINDOW_EXCEEDED_CODE
}

/**
 * Run the default cache-reusing `ctx.llm.stream()` summarization call: replay
 * the conversation prefix, then append the compaction instruction as the final
 * user message so the provider's warm prefix cache is reused. If the
 * summarization request itself hits `CONTEXT_WINDOW_EXCEEDED`, progressively
 * trims the oldest 20% of non-system message groups (up to {@link MAX_PTL_RETRIES}
 * retries) while preserving tool-call/result pairing.
 * @param ctx - context providing the LLM service.
 * @param config - resolved backend configuration.
 * @param input - replayed conversation prefix (system, tools, and leading messages) to condense.
 * @param agent - supplies tool history and session id.
 * @param conversation - route used when `config` names no summary target; `undefined` when the conversation has none.
 * @param signal - optional cancellation forwarded to the adapter.
 * @returns safe text-only summary blocks and the exact call envelope and output.
 */
export async function summarizeWithLlm(
  ctx: Context,
  config: SummaryConfig,
  input: SummarizationInput,
  agent: Agent,
  conversation: SummaryRoute | undefined,
  signal?: AbortSignal,
): Promise<SummaryResult> {
  const configured = config.summarizationProvider.length === 0
    ? undefined
    : { provider: config.summarizationProvider, model: config.summarizationModel }
  const target = configured ?? conversation
  if (target === undefined) {
    throw new Error(
      'no provider/model available for summarization: set both BasicCompactionConfig summarization fields, route one request, or set both AgentOptions fields',
    )
  }

  let currentMessages: readonly Message[] = input.messages
  for (let ptlAttempt = 0; ptlAttempt <= MAX_PTL_RETRIES; ptlAttempt += 1) {
    const assembler = new BlockAssembler()
    const messages: RequestMessage[] = [
      ...currentMessages,
      deepFreeze({
        role: 'user',
        content: [{ type: 'text', text: COMPACTION_INSTRUCTION }],
      }),
    ]
    const options: GenerateOptions = {
      provider: target.provider,
      model: target.model,
      messages,
      toolHistory: agent.session.toolHistory(),
      ...input.tools === undefined ? {} : { tools: [...input.tools] },
      maxTokens: config.maxTokens,
      sessionId: agent.session.id,
      purpose: 'compaction',
      ...signal === undefined ? {} : { signal },
    }
    try {
      for await (const chunk of ctx.llm.stream(options)) assembler.push(chunk)
      const error = finishError(assembler.finish)
      if (error !== undefined) throw error
    } catch (error: unknown) {
      if (signal?.aborted !== true && isContextWindowError(error) && ptlAttempt < MAX_PTL_RETRIES) {
        const trimmed = trimOldestMessageGroups(currentMessages, PTL_TRIM_RATIO)
        if (trimmed !== null) {
          ctx.logger.warn(
            `compaction summarization hit context window limit (attempt ${ptlAttempt + 1}/${MAX_PTL_RETRIES}); `
            + `trimming oldest message groups (${currentMessages.length} -> ${trimmed.length} messages)`,
          )
          currentMessages = trimmed
          continue
        }
      }
      throw error
    }

    const rawOutput = assembler.blocks()
    const summary = summaryText(rawOutput)
    if (!summary.some(block => block.text.trim().length > 0)) {
      throw new Error('summarization produced no text summary content')
    }
    return {
      summary,
      rawOutput,
      llmStreamCall: true,
      provider: options.provider,
      model: options.model,
      maxTokens: config.maxTokens,
      ...(assembler.usage === undefined ? {} : { usage: assembler.usage }),
    }
  }
  /* v8 ignore next -- loop always returns or throws */
  throw new Error('compaction summarization exceeded PTL retry limit')
}

/**
 * Wrap raw summary blocks in the durable checkpoint framing.
 * @param summary - safe text-only model output.
 * @returns content for the synthesized replacement user message.
 */
export function frameSummary(summary: readonly ContentBlock[]): ContentBlock[] {
  return [
    { type: 'text', text: `${CHECKPOINT_PREAMBLE}\n\n${SUMMARY_OPEN_TAG}` },
    ...summary,
    { type: 'text', text: SUMMARY_CLOSE_TAG },
  ]
}

/** Map a terminal summarization finish to its fail-closed error. */
function finishError(finish: FinishReason): Error | undefined {
  switch (finish.kind) {
    case 'error':
    case 'aborted': {
      return LlmError.fromFailure(finish.failure)
    }
    case 'max-tokens': {
      const error = new Error('summarization truncated at the token cap (incomplete checkpoint)') as Error & { code?: string }
      error.code = 'MAX_TOKENS'
      return error
    }
    default:
      return undefined
  }
}

/** Reject visual output and keep only text before synthesizing a user message. */
function summaryText(
  blocks: readonly ContentBlock[],
): Array<Extract<ContentBlock, { type: 'text' }>> {
  if (contentHasImage(blocks)) {
    throw new LlmError('compaction summary cannot contain image output', 'UNSUPPORTED_CONTENT')
  }
  return blocks.filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
}
