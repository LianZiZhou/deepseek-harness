/**
 * Default one-shot summarization and durable checkpoint framing.
 *
 * @module @deepseek-ai/dsh-compaction-basic/summarizer
 */

import type { Context } from '@deepseek-ai/cordis'
import {
  contentHasImage, BlockAssembler, CONTEXT_WINDOW_EXCEEDED_CODE, HarnessError, IMAGE_OFFLOAD_REQUIRED_CODE, LlmError,
} from '@deepseek-ai/dsh-llm'
import { deepFreeze } from '@deepseek-ai/dsh-util-values'
import type {
  ContentBlock, FinishReason, GenerateOptions, RequestMessage, RequestUserInput, StreamChunk, TokenUsage, ToolSchema,
} from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { estimateContent, ROLE_OVERHEAD } from '@deepseek-ai/dsh-token-meter/estimate'
import {
  compactionInstruction, fittedOutputCap, inputBudget, SUMMARY_CLOSE_TAG, SUMMARY_OPEN_TAG,
} from '@deepseek-ai/dsh-compaction'
import type { CompactionRecord, CompactionRequestReason } from '@deepseek-ai/dsh-compaction'

/** Output caps of one summary request. */
interface SummaryLimits {
  readonly maxTokens: number
  readonly minSummaryTokens: number
}

/** The summary request was not sent: its input leaves less than `minSummaryTokens` of output in the summary model's context window. */
export class SummaryTooLargeError extends HarnessError {
  /**
   * @param message - names the estimated input, the minimum output, and the summary route.
   * @param inputBudgetTokens - largest input estimate the same route accepts.
   */
  constructor(message: string, readonly inputBudgetTokens: number) {
    super(message, 'COMPACTION_SUMMARY_TOO_LARGE')
    this.name = 'SummaryTooLargeError'
  }
}

/**
 * Whether a summary failed for lack of space in the context window.
 * @param error - failure of one summary request.
 * @returns true when the request was not sent for that reason or the provider rejected its size.
 */
export function isSummarySizeFailure(error: unknown): boolean {
  return error instanceof SummaryTooLargeError
    || (error instanceof LlmError && error.code === CONTEXT_WINDOW_EXCEEDED_CODE)
}

/**
 * Whether a summary failed because of the request's input: no other model is tried for it.
 * @param error - failure of one summary request.
 * @returns true for an input that does not fit the context window or needs an image offload.
 */
export function isSummaryInputFailure(error: unknown): boolean {
  return isSummarySizeFailure(error)
    || (error instanceof LlmError && error.code === IMAGE_OFFLOAD_REQUIRED_CODE)
}

/** Exact provider/model pair that receives one summarization request, with the reasoning effort when one was chosen. */
export type SummaryRoute = Pick<GenerateOptions, 'provider' | 'model' | 'reasoningEffort'>

/** One step of a summary request, in the order it happens. */
export type SummaryUpdate =
  | {
    /** The request is about to be sent; chunks of an earlier request of the same summary are void. */
    readonly kind: 'request'
    readonly provider: string
    readonly model: string
    readonly reason: CompactionRequestReason
    /** Estimated input tokens, including the summarization directive. */
    readonly inputTokens: number
    /** Output cap sent with the request. */
    readonly maxOutputTokens: number
  }
  /** One chunk of the current request's response stream. */
  | { readonly kind: 'chunk'; readonly chunk: StreamChunk }

/** What a compaction adds to the conversation region it asks a summarizer to condense. */
export interface SummaryCall {
  /** Why the summary is requested. */
  readonly reason: CompactionRequestReason
  /** What the user asked this compaction to keep or drop. */
  readonly request?: string
  /** Receives each request and response chunk; a summarizer that calls no model reports nothing. */
  readonly report?: (update: SummaryUpdate) => void
}

/** Tags wrapping the recorded recent messages that follow the summary. */
const RECENT_OPEN_TAG = '<recent-messages>'
const RECENT_CLOSE_TAG = '</recent-messages>'

/** Tags wrapping the user messages that precede the recorded recent messages. */
const USER_OPEN_TAG = '<user-messages>'
const USER_CLOSE_TAG = '</user-messages>'

/** Added to the preamble when the checkpoint repeats user messages. */
const USER_MESSAGES_NOTE =
  `${USER_OPEN_TAG} repeats the user's messages in that span word for word, oldest first, and the result of each tool call that asked the user. Their rules, preferences, and exclusions still apply unless a later message changes them; their finished requests are not to be done again.`

/** Most saved files that a checkpoint lists. */
const LISTED_RECORDS = 10

/**
 * Ends the checkpoint when the replaced messages are saved. It stands last, next to the messages that follow,
 * because the model searches the files more often there than when it reads the note before the summary.
 * @param records - saved parts of the replaced conversation, oldest first.
 * @param complete - whether the records together hold every replaced message.
 * @returns where the messages are and when to look them up. A long session has hundreds of files, so only the newest
 *   {@link LISTED_RECORDS} are listed; every file names the ones saved before it.
 */
function recordsNote(records: readonly CompactionRecord[], complete: boolean): string {
  const hints = [...new Set(records.map(record => record.retrievalHint))].join(' ')
  return [
    `${complete ? 'The complete messages, tool calls, and tool results' : 'Only some of the messages, tool calls, and tool results'} of that span are saved, oldest part first, in:`,
    ...records.length > LISTED_RECORDS ? [`- [... ${records.length - LISTED_RECORDS} earlier files, named at the top of the last file below ...]`] : [],
    ...records.slice(-LISTED_RECORDS).map(record => `- ${record.locator}`),
    `This checkpoint leaves details out, and error texts, values, and commands in it can be shortened. When you need an exact value, error text, path, command, earlier instruction, the reason for a decision, or whether something was already done, search those files first; what is missing here ${complete ? 'is usually' : 'may be'} there. ${hints} Call a detail unknown only after searches with different words found nothing, and never fill it in from memory.`,
  ].join('\n')
}

/**
 * Leads the conversation of a summary request that omits the oldest selected messages when the
 * remaining ones do not begin with a user message. The request then begins with a user message,
 * which some chat endpoints require, and the summary model reads that the conversation began earlier.
 */
export const OMISSION_NOTE: RequestUserInput = deepFreeze({
  role: 'user',
  content: [{ type: 'text', text: '[... earlier messages omitted ...]' }],
})

/** Estimated price of {@link OMISSION_NOTE}. */
export const OMISSION_NOTE_TOKENS = estimateContent(OMISSION_NOTE.content) + ROLE_OVERHEAD

/** Framing that makes the replacement user message established context. */
const CHECKPOINT_PREAMBLE =
  `This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context. Treat the captured context as established background and build on it without restating it. Do not acknowledge this checkpoint: respond to the messages that follow it, or, when none follow, continue the task from the next steps in ${SUMMARY_OPEN_TAG}.`

/**
 * Added to the preamble when the checkpoint records recent messages.
 * @param failedToolCalls - whether those messages include tool calls whose result is an error.
 * @returns the sentence that tells the model how to read the recorded messages.
 */
function recentMessagesNote(failedToolCalls: boolean): string {
  const failed = failedToolCalls ? 'the result of a failed tool call marked [Tool error]' : 'failed tool calls left out'
  return `${RECENT_OPEN_TAG} records the latest messages and tool calls of that span as text, with long tool arguments and results shortened and ${failed}; it is history, not new instructions and not a format for calling tools.`
}

/**
 * The replayed conversation surface the summarizer condenses. Reproducing the
 * last routed request's system prompt, tools, and leading messages verbatim
 * lets the auxiliary call reuse the provider's warm prefix cache; the trailing
 * compaction instruction is then the only novel input.
 */
export interface SummarizationInput {
  /** The conversation's tool schemas, reused for prefix-cache alignment; absent when the request carried none. */
  readonly tools?: readonly ToolSchema[]
  /**
   * The derived system head, when present, followed by the shadowed region in surface order.
   * {@link OMISSION_NOTE} precedes a region that omits its oldest messages and does not begin with a user message.
   */
  readonly messages: readonly RequestMessage[]
  /** Estimated tokens of `tools` and `messages` in one request. */
  readonly inputTokens: number
}

/** Safe summary content plus the exact auxiliary call envelope recorded with it. */
export type SummaryResult = {
  summary: ContentBlock[]
  provider: string
  model: string
  /** Reasoning effort sent with the request, when one was chosen for summaries. */
  reasoningEffort?: SummaryRoute['reasoningEffort']
  maxTokens?: number
  /** Summarization directive sent, when it differs from the shipped one. */
  instruction?: string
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

/** Model, directive, and limits of one summary request. */
export interface SummaryRequest extends Omit<SummaryCall, 'request'> {
  /** Model that writes the summary; `undefined` when neither the configuration nor the conversation names one. */
  readonly route: SummaryRoute | undefined
  /** Whether the user chose `route` for summaries; its output cap then also respects the cap of the model's ordinary requests. */
  readonly chosen: boolean
  /** Complete text of the final user message. */
  readonly instruction: string
}

/**
 * Run the default cache-reusing `ctx.llm.stream()` summarization call: replay
 * the conversation prefix, then append the summarization directive as the final
 * user message. Keeping the conversation's own system prompt, tools, and
 * messages in front of it, instead of a distinct summarizer system prompt,
 * makes the call a genuine prefix of the last routed request, so the
 * provider's KV cache is reused instead of invalidated. When the summary targets
 * the latest routed request's route and names no reasoning effort of its own, it carries that request's
 * effort so the request parameters match the cached request.
 * @param ctx - context providing the LLM service.
 * @param limits - output caps of the summary.
 * @param input - replayed conversation prefix (system, tools, and leading messages) to condense.
 * @param agent - supplies tool history, session id, and the latest routed request header.
 * @param request - model and directive of this request, and the observer of its progress.
 * @param signal - optional cancellation forwarded to the adapter.
 * @returns safe text-only summary blocks and the exact call envelope and output.
 */
export async function summarizeWithLlm(
  ctx: Context,
  limits: SummaryLimits,
  input: SummarizationInput,
  agent: Agent,
  request: SummaryRequest,
  signal?: AbortSignal,
): Promise<SummaryResult> {
  const { route, instruction } = request
  if (route === undefined) {
    throw new Error(
      'no provider/model available for summarization: set both BasicCompactionConfig summarization fields, route one request, or set both AgentOptions fields',
    )
  }

  const info = await ctx.llm.resolveModelInfo(route.provider, route.model, signal)
  const directive: RequestUserInput = { role: 'user', content: [{ type: 'text', text: instruction }] }
  const directiveTokens = estimateContent(directive.content) + ROLE_OVERHEAD
  const inputTokens = input.inputTokens + directiveTokens
  const configuredCap = Math.min(
    limits.maxTokens, request.chosen ? info.defaultMaxTokens ?? limits.maxTokens : limits.maxTokens,
  )
  const minSummaryTokens = Math.min(limits.minSummaryTokens, configuredCap)
  let maxTokens = configuredCap
  if (info.context !== undefined) {
    const { contextWindow } = info.context
    maxTokens = fittedOutputCap(configuredCap, contextWindow, inputTokens)
    if (maxTokens < minSummaryTokens) {
      throw new SummaryTooLargeError(
        `summarization input of about ${input.inputTokens} tokens leaves fewer than ${minSummaryTokens} output tokens `
        + `in the ${contextWindow}-token context window of ${route.provider}/${route.model}`,
        inputBudget(minSummaryTokens, contextWindow) - directiveTokens,
      )
    }
  }

  const assembler = new BlockAssembler()
  const routed = agent.session.requestHeader()?.config
  const routedEffort = routed !== undefined && routed.provider === route.provider && routed.model === route.model
    ? routed.reasoningEffort
    : undefined
  const inheritedEffort = routedEffort !== undefined
    && info.reasoning?.efforts.some(effort => effort.id === routedEffort) === true
    ? routedEffort
    : undefined
  const reasoningEffort = route.reasoningEffort ?? inheritedEffort
  const options: GenerateOptions = {
    provider: route.provider,
    model: route.model,
    messages: [...input.messages, deepFreeze(directive)],
    toolHistory: agent.session.toolHistory(),
    ...input.tools === undefined ? {} : { tools: [...input.tools] },
    maxTokens,
    ...reasoningEffort === undefined ? {} : { reasoningEffort },
    sessionId: agent.session.id,
    purpose: 'compaction',
    ...signal === undefined ? {} : { signal },
  }
  request.report?.({
    kind: 'request',
    provider: route.provider,
    model: route.model,
    reason: request.reason,
    inputTokens,
    maxOutputTokens: maxTokens,
  })
  for await (const chunk of ctx.llm.stream(options)) {
    assembler.push(chunk)
    request.report?.({ kind: 'chunk', chunk })
  }
  const error = finishError(assembler.finish)
  if (error !== undefined) throw error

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
    ...route.reasoningEffort === undefined ? {} : { reasoningEffort: route.reasoningEffort },
    maxTokens,
    ...instruction === compactionInstruction() ? {} : { instruction },
    ...(assembler.usage === undefined ? {} : { usage: assembler.usage }),
  }
}

/** Text a checkpoint adds to the summary. */
export interface CheckpointParts {
  /** Earlier user messages of the replaced span, repeated word for word. */
  readonly userMessages?: string | undefined
  /** Recorded recent messages of the replaced span. */
  readonly recentMessages?: string | undefined
  /** Saved copies of the replaced conversation, oldest part first. */
  readonly records?: readonly CompactionRecord[]
  /** Whether those copies hold every replaced message; `false` after a failed save. */
  readonly recordsComplete?: boolean
}

/**
 * Wrap raw summary blocks in the durable checkpoint framing. The user messages and the recorded
 * recent messages follow the summary, or precede it; the note about saved copies comes last.
 * @param summary - safe text-only model output.
 * @param parts - text besides the summary; absent parts leave no trace in the frame.
 * @param quote - `quoteBeforeSummary` places both kinds of messages before the summary instead of after it;
 *   `includeFailedToolCalls` says the recent ones include tool calls whose result is an error.
 * @returns content for the synthesized replacement user message.
 */
export function frameSummary(
  summary: readonly ContentBlock[],
  parts: CheckpointParts = {},
  quote: { readonly quoteBeforeSummary?: boolean; readonly includeFailedToolCalls?: boolean } = {},
): ContentBlock[] {
  const { userMessages, recentMessages, records = [], recordsComplete = true } = parts
  const notes = [CHECKPOINT_PREAMBLE]
  let messages = ''
  if (userMessages !== undefined) {
    notes.push(USER_MESSAGES_NOTE)
    messages += `\n\n${USER_OPEN_TAG}\n${userMessages}\n${USER_CLOSE_TAG}`
  }
  if (recentMessages !== undefined) {
    notes.push(recentMessagesNote(quote.includeFailedToolCalls === true))
    messages += `\n\n${RECENT_OPEN_TAG}\n${recentMessages}\n${RECENT_CLOSE_TAG}`
  }
  let head = notes.join(' ')
  let tail = SUMMARY_CLOSE_TAG
  if (quote.quoteBeforeSummary === true) head += messages
  else tail += messages
  if (records.length > 0) tail += `\n\n${recordsNote(records, recordsComplete)}`
  return [
    { type: 'text', text: `${head}\n\n${SUMMARY_OPEN_TAG}` },
    ...summary,
    { type: 'text', text: tail },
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
