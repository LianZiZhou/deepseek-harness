/**
 * Wire-time non-destructive old tool-result cut (#15).
 *
 * Projects request messages right before sending to the LLM without mutating
 * the durable `Session` log. Fires only when:
 * 1. Explicit `withdrawnToolCallIds` were marked `withdrawn_by_tool`, OR
 * 2. The session has been idle longer than `minIdleSeconds` (default 3900s = 65m,
 *    meaning provider prompt cache is already cold) AND eligible old non-error
 *    tool results outside the most recent `keepRecentToolResults` (default 12)
 *    exceed `minCuttableTokens` (default 20,000 tokens).
 *
 * @module @deepseek-ai/dsh-compaction-tool-result-pruner/wire-cut
 */

import { freezeMessage, type RequestMessage, type ToolCallId, type ToolResultMessage } from '@deepseek-ai/dsh-llm'
import { deepFreeze } from '@deepseek-ai/dsh-util-values'

/** Placeholder text for old tool results cleared after cache-expiry idle timeout. */
export const IDLE_CUT_PLACEHOLDER = '[Old tool result content cleared]'

/** Placeholder text for tool results explicitly withdrawn by a tool. */
export const WITHDRAWN_PLACEHOLDER = '[Tool result withdrawn by tool]'

/** Configuration for non-destructive wire-time tool-result cutting. */
export interface WireToolResultCutConfig {
  /** Minimum session idle duration (seconds) before idle cut activates. Defaults to `3900` (65m). */
  readonly minIdleSeconds?: number
  /** Most recent tool-result messages kept verbatim. Defaults to `12`. */
  readonly keepRecentToolResults?: number
  /** Minimum estimated tokens across eligible old tool results required to cut. Defaults to `20000`. */
  readonly minCuttableTokens?: number
}

/** Immutable resolved defaults for wire-time tool-result cutting. */
export const WIRE_CUT_DEFAULTS: Required<WireToolResultCutConfig> = deepFreeze({
  minIdleSeconds: 3900,
  keepRecentToolResults: 12,
  minCuttableTokens: 20_000,
})

/** Cause reported for a wire-time tool-result cut projection. */
export type WireCutCause = 'none' | 'idle_ttl' | 'withdrawn_by_tool' | 'idle_ttl_and_withdrawn'

/** Inputs to {@link projectWireToolResultsCut}. */
export interface WireCutOptions extends WireToolResultCutConfig {
  /** Elapsed idle seconds since last assistant response. */
  readonly idleSeconds: number
  /** Tool call IDs explicitly withdrawn by a tool (`withdrawn_by_tool` cause). */
  readonly withdrawnCallIds?: ReadonlySet<ToolCallId>
  /** Optional message token estimator (defaults to `Math.ceil(chars / 4)`). */
  readonly estimateTokens?: (message: ToolResultMessage) => number
}

/** Result of non-destructive wire-time tool-result projection. */
export interface WireCutProjection {
  /** Projected messages safe to send on the wire (original array if unchanged). */
  readonly messages: readonly RequestMessage[]
  /** Number of tool-result messages whose content was cleared on the wire. */
  readonly cutCount: number
  /** Estimated tokens saved by clearing those tool results. */
  readonly savedTokens: number
  /** Reason(s) any tool results were cut. */
  readonly cause: WireCutCause
  /** Tool call IDs cleared in this projection. */
  readonly cutCallIds: readonly ToolCallId[]
}

function defaultEstimateToolTokens(message: ToolResultMessage): number {
  let chars = 0
  for (const block of message.content) {
    if (block.type === 'text') chars += block.text.length
    else chars += 256
  }
  return Math.ceil(chars / 4)
}

function isAlreadyCleared(message: ToolResultMessage): boolean {
  if (message.content.length !== 1) return false
  const only = message.content[0]
  return only?.type === 'text'
    && (only.text === IDLE_CUT_PLACEHOLDER || only.text === WITHDRAWN_PLACEHOLDER)
}

/**
 * Project wire-time request messages without mutating `messages` or the Session log.
 */
export function projectWireToolResultsCut(
  messages: readonly RequestMessage[],
  options: WireCutOptions,
): WireCutProjection {
  const minIdleSeconds = options.minIdleSeconds ?? WIRE_CUT_DEFAULTS.minIdleSeconds
  const keepRecent = options.keepRecentToolResults ?? WIRE_CUT_DEFAULTS.keepRecentToolResults
  const minCuttableTokens = options.minCuttableTokens ?? WIRE_CUT_DEFAULTS.minCuttableTokens
  const estimate = options.estimateTokens ?? defaultEstimateToolTokens
  const withdrawn = options.withdrawnCallIds

  const toolIndices: number[] = []
  for (let i = 0; i < messages.length; i += 1) {
    if (messages[i]?.role === 'tool') toolIndices.push(i)
  }
  if (toolIndices.length === 0) {
    return { messages, cutCount: 0, savedTokens: 0, cause: 'none', cutCallIds: [] }
  }

  const protectedIndices = new Set(
    keepRecent > 0 ? toolIndices.slice(-keepRecent) : [],
  )

  const withdrawnTargets = new Map<number, { msg: ToolResultMessage; tokens: number }>()
  const idleCandidates = new Map<number, { msg: ToolResultMessage; tokens: number }>()
  let idleCandidateTokens = 0

  for (const idx of toolIndices) {
    const msg = messages[idx] as ToolResultMessage
    if (isAlreadyCleared(msg)) continue
    if (withdrawn !== undefined && withdrawn.has(msg.toolCallId)) {
      withdrawnTargets.set(idx, { msg, tokens: estimate(msg) })
      continue
    }
    // Idle TTL cut spares recent calls and error tool results.
    if (options.idleSeconds >= minIdleSeconds && !protectedIndices.has(idx) && !msg.isError) {
      const tokens = estimate(msg)
      idleCandidates.set(idx, { msg, tokens })
      idleCandidateTokens += tokens
    }
  }

  const applyIdleCut = idleCandidates.size > 0 && idleCandidateTokens >= minCuttableTokens
  const applyWithdrawn = withdrawnTargets.size > 0
  if (!applyIdleCut && !applyWithdrawn) {
    return { messages, cutCount: 0, savedTokens: 0, cause: 'none', cutCallIds: [] }
  }

  const cutCallIds: ToolCallId[] = []
  let savedTokens = 0
  const nextMessages = messages.map((message, idx): RequestMessage => {
    const withdrawnEntry = withdrawnTargets.get(idx)
    if (withdrawnEntry !== undefined) {
      cutCallIds.push(withdrawnEntry.msg.toolCallId)
      const replacement = freezeMessage<ToolResultMessage>({
        ...withdrawnEntry.msg,
        content: [{ type: 'text', text: WITHDRAWN_PLACEHOLDER }],
      })
      savedTokens += Math.max(0, withdrawnEntry.tokens - estimate(replacement))
      return replacement
    }
    if (applyIdleCut) {
      const idleEntry = idleCandidates.get(idx)
      if (idleEntry !== undefined) {
        cutCallIds.push(idleEntry.msg.toolCallId)
        const replacement = freezeMessage<ToolResultMessage>({
          ...idleEntry.msg,
          content: [{ type: 'text', text: IDLE_CUT_PLACEHOLDER }],
        })
        savedTokens += Math.max(0, idleEntry.tokens - estimate(replacement))
        return replacement
      }
    }
    return message
  })

  let cause: WireCutCause = 'withdrawn_by_tool'
  if (applyIdleCut && applyWithdrawn) {
    cause = 'idle_ttl_and_withdrawn'
  } else if (applyIdleCut) {
    cause = 'idle_ttl'
  }

  return {
    messages: nextMessages,
    cutCount: cutCallIds.length,
    savedTokens,
    cause,
    cutCallIds,
  }
}
