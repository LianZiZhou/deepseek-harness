/**
 * Live progress of one compaction transaction.
 *
 * Progress is process-local: the durable `compaction/*` session events stay the record of what
 * happened, and a consumer that missed updates reads those events instead.
 * @module @deepseek-ai/dsh-compaction/progress
 */

import type { CommandId } from '@deepseek-ai/dsh-commands/types'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import type { CompactionId } from './brand.ts'

/** Why a compaction transaction runs. */
export type CompactionRunTrigger = 'manual' | 'idle' | 'pressure' | 'context-overflow' | 'model-switch'

/**
 * Why a summary request is sent: the first one, the same input again after a recovery listener
 * changed it, a smaller input after the previous one did not fit, or the same input on another
 * model after the previous model failed.
 */
export type CompactionRequestReason = 'initial' | 'recovered' | 'smaller-request' | 'fallback-model'

/** One step of a running compaction; every update names its transaction. */
export type CompactionProgressUpdate = { readonly compactionId: CompactionId } & (
  | {
    /** The transaction wrote `compaction/start` and priced its input. */
    readonly kind: 'start'
    readonly trigger: CompactionRunTrigger
    /** Human command that initiated a manual compaction. */
    readonly sourceCommandId?: CommandId
    /** Estimated size of the next model request before this compaction. */
    readonly contextTokens: number
    /** Estimated size of the messages the checkpoint replaces. */
    readonly shadowedTokens: number
    /** Number of messages the checkpoint replaces. */
    readonly shadowedItems: number
    /** Context window of the conversation's model, when its adapter declares one. */
    readonly contextWindow?: number
    /** Request size at which that model compacts automatically, when known. */
    readonly thresholdTokens?: number
  }
  | {
    /** A summary request is about to be sent. Text of an earlier request of the same transaction is void. */
    readonly kind: 'request'
    readonly provider: string
    readonly model: string
    readonly reason: CompactionRequestReason
    /** Estimated input tokens, including the summarization directive. */
    readonly inputTokens: number
    /** Output cap sent with the request, when one applies. */
    readonly maxOutputTokens?: number
    /** The request started in the background before this transaction; its earlier chunks follow at once. */
    readonly precomputed: boolean
  }
  /** One chunk of the current request's response stream. */
  | { readonly kind: 'chunk'; readonly chunk: StreamChunk }
  /** The summary is complete and the checkpoint is about to replace the messages. */
  | { readonly kind: 'commit' }
  | {
    /** The transaction closed. */
    readonly kind: 'end'
    /** Estimated size of the next model request after a successful compaction. */
    readonly contextTokens?: number
    /** Failure text; absent after success. */
    readonly error?: string
  }
)
