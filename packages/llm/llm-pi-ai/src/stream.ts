/**
 * pi-ai assistant event translation into the Harness streaming protocol.
 *
 * pi-ai tool-call arguments are parsed objects while the Harness keeps their
 * raw JSON representation. pi-ai also reports failures as terminal stream
 * events, which this module maps into Harness finish chunks.
 *
 * @module dsh-llm-pi-ai/stream
 */

import { brandString } from '@deepseek-ai/dsh-brand'
import { CONTEXT_WINDOW_EXCEEDED_CODE, EMPTY_RESPONSE_CODE, httpRetryAfterMs, isContextWindowExceededError, isQuotaExceededError, LlmError, providerRateLimit, QUOTA_EXCEEDED_CODE } from '@deepseek-ai/dsh-llm'
import type { BuiltinLlmFailureCode, FinishReason, LlmFailure, ProviderRequestId, StreamChunk, TokenUsage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { isContextOverflow } from '@earendil-works/pi-ai/utils/overflow'
import type { AssistantMessage, AssistantMessageEvent, Usage as PiUsage } from '@earendil-works/pi-ai'
import { piLimitError, type PiResponse } from './response.ts'
import { toPiReplayState } from './replay.ts'

/**
 * Map pi-ai usage (reasoning folded into output by pi-ai).
 * @param usage - cumulative usage from the terminal pi-ai event.
 * @returns harness counts with pi-ai's exact total; cache fields appear only
 *   when non-zero (pi-ai reports zeros, not absence).
 */
export function mapUsage(usage: PiUsage): TokenUsage {
  return {
    inputTokens: usage.input,
    outputTokens: usage.output,
    totalTokens: usage.totalTokens,
    ...usage.cacheRead > 0 ? { cacheReadTokens: usage.cacheRead } : {},
    ...usage.cacheWrite > 0 ? { cacheWriteTokens: usage.cacheWrite } : {},
  }
}

// pi-ai's SDK-backed providers render an HTTP failure as `<status> <body>`
// (Anthropic and OpenAI SDK `APIError`, pi-messages `<status> <statusText>: …`).
// The body can quote another hop's status, such as a gateway 500 that embeds its
// upstream's 401, so when a message leads with a status the status rules read
// only that status; other wordings scan the whole message.
const LEADING_HTTP_STATUS = /^[45]\d\d\b/

/**
 * Read a failure that never produced an HTTP status from its wording.
 * pi-ai flattens the caught error to text (`withCauseDetail(error)` appends the
 * `cause` message and code), so a dropped connection or an expired deadline
 * reaches this module only as words.
 * @param message - pi-ai's rendered error text.
 * @returns the transport-level code the wording names, when it names one.
 */
function transportCode(message: string): Extract<BuiltinLlmFailureCode, 'TIMEOUT' | 'TRANSPORT'> | undefined {
  if (/\btime(?:d)?\s*out\b|timeout/i.test(message)) return 'TIMEOUT'
  // A stream truncated before the provider's terminal event: each pi-ai provider
  // throws its own wording when the wire closes mid-response without a terminal
  // event (`… stream ended before message_stop`, `… before a terminal response
  // event`, `… ended without a terminal event`, `Stream ended without
  // finish_reason`). The connection dropped mid-response, so this is a transport
  // truncation, not a model-level error.
  if (/stream ended (?:before|without)\b/i.test(message)) return 'TRANSPORT'
  if (/\b(?:network|connection|socket|fetch)\b|\bECONN[A-Z]+\b/i.test(message)
    || /\b(?:other side closed|HTTP2 request did not get a response|WebSocket closed unexpectedly)\b/i.test(message)
    // undici renders a mid-stream socket drop as `terminated`; Node's stream
    // layer says `Premature close`.
    || /\bterminated\b|premature close/i.test(message)) {
    return 'TRANSPORT'
  }
  return undefined
}

/**
 * Classify one pi-ai failure.
 * @param message - pi-ai's rendered error text.
 * @param status - the HTTP status of the response that failed the call, when
 *   pi-ai reported one; without it the status rules read the text.
 * @param rawStopReason - the provider's terminal stream reason, when available.
 * @returns the harness failure code.
 */
function classifyPiAiError(message: string, status?: number, rawStopReason?: string): BuiltinLlmFailureCode {
  // Not every protocol leads its text with the status: `openai-responses`
  // renders `<provider> API error (<status>): <body>` and Gemini renders the
  // JSON body alone, so a reported status replaces the scan of quoted bodies.
  const statusSource = status === undefined ? LEADING_HTTP_STATUS.exec(message)?.[0] ?? message : String(status)
  if (/\b(?:401|403)\b/.test(statusSource)) return 'AUTH'
  if (status === 402 || isQuotaExceededError(message)) return QUOTA_EXCEEDED_CODE
  if (/\b429\b/.test(statusSource) || (status === undefined && /rate.?limit/i.test(message))) return 'RATE_LIMIT'
  // A rejected request body (gateway or provider size cap): resending the
  // same request cannot succeed, so it is invalid, not transient.
  if (/\b413\b/.test(statusSource) || /failed to buffer the request body:\s*length limit exceeded|payload too large|request body too large/i.test(message)) return 'INVALID_REQUEST'
  if (/\b400\b/.test(statusSource) || /invalid.?request/i.test(message)) return 'INVALID_REQUEST'
  if (/\b5\d\d\b/.test(statusSource)) return 'SERVER'
  // pi-ai renders this gateway wording with or without its error code, depending on the stream event that carried it.
  if (status === undefined && /upstream.?sse.?stream.?failed/i.test(message)) return 'TRANSPORT'
  // Gemini ends a generation with this stop for a transient failure on its side, which pi-ai
  // retries. `MALFORMED_FUNCTION_CALL` reports invalid model output and keeps `PI_AI_ERROR`.
  if (status === undefined && rawStopReason === 'MALFORMED_RESPONSE') return 'SERVER'
  // pi-ai gives the same Gemini stop this wording when OpenRouter relays it as a completed turn without visible output.
  if (status === undefined && /returned an empty response/i.test(message)) return EMPTY_RESPONSE_CODE
  if (status === undefined && /^Throttling error:/i.test(message)) return 'RATE_LIMIT'
  // Claude 5.6 and later end a generation that cannot match a strict schema with this stop; the request is valid.
  if (status === undefined && /schema_enforcement_failed/i.test(message)) return 'SERVER'
  return transportCode(message) ?? 'PI_AI_ERROR'
}

/** 只保留最后一次 HTTP 响应；SDK 在内部重发后发生的传输错误不继承前次响应的重试时间。 */
function responseFacts(
  message: string,
  response: PiResponse | undefined,
  model: string,
  rawStopReason?: string,
): Omit<LlmFailure, 'message'> {
  if (response === undefined) return { code: classifyPiAiError(message, undefined, rawStopReason) }
  const status = response.status !== undefined && response.status >= 400 ? response.status : undefined
  if (status !== undefined && transportCode(message) !== undefined && !new RegExp(`\\b${String(status)}\\b`).test(message)) {
    return { code: classifyPiAiError(message, undefined, rawStopReason) }
  }
  const headers = new Headers(response.headers)
  const requestId = headers.get('request-id') ?? headers.get('x-request-id') ?? headers.get('x-amzn-requestid')
  const facts = {
    ...status === undefined ? {} : { status },
    ...requestId ? { requestId: brandString<ProviderRequestId>(requestId) } : {},
  }
  if (response.limit !== undefined) return { ...facts, ...response.limit }
  if (status === 429) return { ...facts, ...providerRateLimit(headers, piLimitError(message), model) }
  const code = classifyPiAiError(message, status, rawStopReason)
  const delay = status === undefined || code === 'QUOTA' ? undefined : httpRetryAfterMs(headers)
  return { code, ...facts, ...delay === undefined ? {} : { providerRetryAfterMs: delay } }
}

/**
 * Map a terminal pi-ai event to the harness finish reason.
 * @param message - the assistant message carried by the `done` or `error` event.
 * @param contextWindow - resolved catalog capacity for usage-based overflow detection.
 * @param response - the last HTTP response pi-ai reported for the call. An error
 *   response supplies the status the failure is classified by, with its retry
 *   delay and request identifier; without one the error text is classified.
 * @param requestedModel - 请求的完整模型标识，未另行指定时使用消息中的模型。
 * @returns the mapped harness reason. Recognized error text, `stop` usage above
 *   `contextWindow`, and zero-output `length` usage that fills the window map
 *   to `CONTEXT_WINDOW_EXCEEDED`; a `stop` with no content blocks maps to an
 *   `EMPTY_RESPONSE` error, while terminal `pending` and `deferred` states map
 *   to non-retryable `PI_AI_ERROR` failures.
 */
export function mapStopReason(
  message: AssistantMessage,
  contextWindow?: number,
  response?: PiResponse,
  requestedModel = message.model,
): FinishReason {
  const piAiOverflow = isContextOverflow(message, contextWindow)
  const harnessOverflow = message.stopReason === 'error'
    && message.errorMessage !== undefined
    && isContextWindowExceededError(message.errorMessage)
  if (piAiOverflow || harnessOverflow) {
    return {
      kind: 'error',
      failure: {
        message: message.errorMessage ?? `pi-ai detected context overflow for model "${message.model}"`,
        ...message.errorMessage === undefined ? {} : responseFacts(message.errorMessage, response, requestedModel),
        code: CONTEXT_WINDOW_EXCEEDED_CODE,
      },
    }
  }

  switch (message.stopReason) {
    case 'stop':
      // A terminal stop that produced no content blocks is a degenerate
      // provider completion, not a successful (empty) assistant message.
      if (message.content.length === 0) {
        return {
          kind: 'error',
          failure: {
            message: `model "${message.model}" returned a completed response with no content`,
            code: EMPTY_RESPONSE_CODE,
          },
        }
      }
      return { kind: 'stop' }
    case 'length': return { kind: 'max-tokens' }
    case 'toolUse': return { kind: 'tool-calls' }
    case 'pending': return {
      kind: 'error',
      failure: { message: `pi-ai stream for model "${message.model}" ended pending`, code: 'PI_AI_ERROR' satisfies BuiltinLlmFailureCode },
    }
    case 'deferred': return {
      kind: 'error',
      failure: { message: `pi-ai deferred response for model "${message.model}" is not supported`, code: 'PI_AI_ERROR' satisfies BuiltinLlmFailureCode },
    }
    case 'aborted': return {
      kind: 'aborted',
      failure: { message: message.errorMessage ?? 'pi-ai stream aborted', code: 'ABORTED' satisfies BuiltinLlmFailureCode },
    }
    case 'error': {
      const text = message.errorMessage ?? 'pi-ai stream error'
      return {
        kind: 'error',
        failure: {
          message: text,
          ...responseFacts(text, response, requestedModel, message.rawStopReason),
        },
      }
    }
  }
}

/**
 * Translate the pi-ai event stream into StreamChunks. pi-ai never throws
 * mid-stream — failures arrive as `error` events, which become error/aborted
 * `finish` chunks (the harness protocol's other error-delivery style).
 * @param events - one assistant turn's pi-ai event stream.
 * @param contextWindow - resolved catalog capacity for usage-based overflow detection.
 * @param callerSignal - caller cancellation state; an aborted caller makes any
 *   in-band terminal error an aborted finish.
 * @param requestedModel - request model identity recorded for durable replay.
 * @param prefixDigest - request-context digest recorded for durable replay.
 * @param lastResponse - reads the last HTTP response pi-ai reported for this
 *   call when the stream ends in an error; see {@link mapStopReason}.
 * @param account - account that sends the request, recorded for durable replay.
 * @returns the harness chunks, ending with `usage` then `finish`; throws
 *   `LlmError` (`STREAM_CLOSED`) if the source ends without a terminal event, or
 *   `INVALID_TOOL_ARGUMENTS` when completed tool arguments are invalid. Length-limited
 *   output retains its terminal reason so the assembler can discard incomplete calls.
 */
export async function* toStreamChunks(
  events: AsyncIterable<AssistantMessageEvent>,
  contextWindow?: number,
  callerSignal?: AbortSignal,
  requestedModel?: string,
  prefixDigest?: string,
  lastResponse?: () => PiResponse | undefined,
  account?: string,
): AsyncGenerator<StreamChunk> {
  // pi-ai contentIndex ↔ our block index map 1:1 (both count blocks from 0
  // in stream order), but we track ids per index for tool calls.
  const toolIds = new Map<number, { id: string; name: string }>()
  let argumentsError: string | undefined

  for await (const event of events) {
    switch (event.type) {
      case 'start':
        break
      case 'text_start':
        yield { type: 'block-start', index: event.contentIndex, blockType: 'text' }
        break
      case 'text_delta':
        yield { type: 'text-delta', index: event.contentIndex, text: event.delta }
        break
      case 'text_end':
        yield { type: 'block-end', index: event.contentIndex, block: { type: 'text', text: event.content } }
        break
      case 'thinking_start':
        yield { type: 'block-start', index: event.contentIndex, blockType: 'reasoning' }
        break
      case 'thinking_delta':
        yield { type: 'reasoning-delta', index: event.contentIndex, text: event.delta }
        break
      case 'thinking_end':
        yield { type: 'block-end', index: event.contentIndex, block: { type: 'reasoning', text: event.content } }
        break
      case 'toolcall_start': {
        // The id/name live on the partial's content at this index.
        const partial = event.partial.content[event.contentIndex]
        const id = partial?.type === 'toolCall' ? partial.id : ''
        const name = partial?.type === 'toolCall' ? partial.name : ''
        toolIds.set(event.contentIndex, { id, name })
        yield { type: 'block-start', index: event.contentIndex, blockType: 'tool-call' }
        break
      }
      case 'toolcall_delta': {
        const known = toolIds.get(event.contentIndex)
        yield {
          type: 'tool-call-delta',
          index: event.contentIndex,
          id: brandString<ToolCallId>(known?.id ?? ''),
          ...known?.name !== undefined && known.name.length > 0 ? { name: known.name } : {},
          argumentsDelta: event.delta,
        }
        break
      }
      case 'toolcall_end':
        if (event.toolCall.argumentsError !== undefined) {
          argumentsError ??= `Tool call "${event.toolCall.name}": ${event.toolCall.argumentsError}`
          break
        }
        yield {
          type: 'block-end',
          index: event.contentIndex,
          block: {
            type: 'tool-call',
            id: brandString<ToolCallId>(event.toolCall.id),
            name: event.toolCall.name,
            // pi-ai hands back the PARSED arguments; the harness vocabulary
            // keeps the raw string.
            arguments: JSON.stringify(event.toolCall.arguments),
          },
        }
        break
      case 'done':
        yield { type: 'usage', usage: mapUsage(event.message.usage) }
        if (argumentsError !== undefined && event.message.stopReason !== 'length') {
          throw new LlmError(argumentsError, 'INVALID_TOOL_ARGUMENTS')
        }
        yield {
          type: 'finish',
          reason: mapStopReason(event.message, contextWindow),
          replayState: toPiReplayState(event.message, requestedModel, prefixDigest, account),
        }
        return
      case 'error':
        // In-stream error delivery (pi-ai's style) → error finish chunk
        // (the harness's other sanctioned error path besides throwing).
        yield { type: 'usage', usage: mapUsage(event.error.usage) }
        yield {
          type: 'finish',
          reason: mapStopReason(
            callerSignal?.aborted ? { ...event.error, stopReason: 'aborted' } : event.error,
            contextWindow,
            lastResponse?.(),
            requestedModel,
          ),
        }
        return
      // no default: AssistantMessageEvent is pi-ai's closed union; a new
      // event type should fail compilation here via tsc's exhaustiveness
      // when one is added (switch covers all current variants).
    }
  }
  throw new LlmError('pi-ai event stream ended without done/error', 'STREAM_CLOSED')
}
