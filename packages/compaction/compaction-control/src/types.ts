/**
 * Client-safe vocabulary of compaction preferences and live progress.
 * @module @deepseek-ai/dsh-compaction-control/types
 */

import type { CommandId } from '@deepseek-ai/dsh-commands/types'
import type { LlmModelPromptCache } from '@deepseek-ai/dsh-llm'
import type { CompactionId, CompactionRequestReason, CompactionRunTrigger } from '@deepseek-ai/dsh-compaction/types'

/** How the conversation shows a running compaction. */
export type CompactionDisplay = 'stream' | 'meter' | 'bar' | 'steps' | 'outline' | 'fold' | 'line'

/** Recent messages a checkpoint repeats, against the standard amount. */
export type CompactionKeepRecent = 'none' | 'less' | 'standard'

/** Earlier words of the user a checkpoint repeats, against the standard amount. */
export type CompactionKeepUserMessages = 'less' | 'standard' | 'more'

/** Compact-at sizes of one provider, as `272k`, `200000`, `80%`, or `''` for no choice. */
export interface ProviderCompactAt {
  /** Applies to every model of the provider without its own size. */
  compactAt?: string
  /** Sizes by exact model id. */
  models?: Record<string, string>
}

/** The accepted `compaction-control` settings section. */
export interface CompactionControlSettings {
  /** Provider that writes summaries; `''` with `summaryModel` uses the conversation's own model. */
  summaryProvider: string
  /** Model that writes summaries; set together with `summaryProvider`. */
  summaryModel: string
  /** Reasoning effort of the summary model; `''` uses its default. */
  summaryEffort: string
  /** Repeat a failed summary on the conversation's own model. */
  summaryFallback: boolean
  /** Guidance that replaces the shipped summary prompt; `''` keeps the shipped one. */
  prompt: string
  /** 没有更具体偏好时的阈值。空串沿用部署策略。 */
  compactAt: string
  /** Compact-at sizes by provider id. */
  providers: Record<string, ProviderCompactAt>
  /** Recent messages a checkpoint repeats word for word. */
  keepRecent: CompactionKeepRecent
  /** Earlier words of the user a checkpoint repeats. */
  keepUserMessages: CompactionKeepUserMessages
  /** Write the summary in the background before the conversation reaches its compact-at size, where the deployment enables it. */
  background: boolean
  /** Shorten old tool results first and summarize only when that frees too little. */
  trimToolResults: boolean
  /** How the conversation shows a running compaction. */
  display: CompactionDisplay
}

/** What a compaction is doing now. */
export type CompactionStage = 'preparing' | 'waiting' | 'thinking' | 'writing' | 'committing' | 'done' | 'failed'

/** The summary request whose response is being read. */
export interface CompactionRunRequest {
  provider: string
  model: string
  reason: CompactionRequestReason
  /** Position among the requests of this compaction, from 1. */
  attempt: number
  /** Estimated input tokens. */
  inputTokens: number
  /** Output cap sent with the request, when one applies. */
  maxOutputTokens?: number
  /** The request began in the background before the compaction started. */
  precomputed: boolean
}

/** Token use of the current summary request. */
export interface CompactionRunUsage {
  /** All input tokens, including the cached ones. */
  inputTokens: number
  /** Input tokens the provider read from its cache; known only from provider usage. */
  cachedInputTokens?: number
  /** Output tokens, including reasoning. */
  outputTokens: number
  /** Reasoning tokens; known only from provider usage. */
  reasoningTokens?: number
  /** `true` once the response is complete and the provider reported its use; the output is an estimate before that. */
  exact: boolean
}

/** Every fact of one running or just finished compaction except its text. */
export interface CompactionRunStatus {
  compactionId: CompactionId
  /** Human command that initiated a manual compaction. */
  sourceCommandId?: CommandId
  trigger: CompactionRunTrigger
  stage: CompactionStage
  /** Host wall-clock start, in milliseconds since the epoch. */
  startedAt: number
  /** Time since the start when the Host made this frame. */
  elapsedMs: number
  /** Time since the start at which each reached stage was last entered. */
  stageStartedMs: Partial<Record<CompactionStage, number>>
  /** Estimated size of the next model request before this compaction. */
  contextTokens: number
  /** Estimated size of the next model request after it; present once `done`. */
  contextTokensAfter?: number
  /** Estimated size of the messages the checkpoint replaces. */
  shadowedTokens: number
  /** Number of messages the checkpoint replaces. */
  shadowedItems: number
  /** Context window of the conversation's model, when known. */
  contextWindow?: number
  /** Request size at which that model compacts automatically, when known. */
  thresholdTokens?: number
  /** Absent until the first summary request. */
  request?: CompactionRunRequest
  usage: CompactionRunUsage
  /** Failure text; present once `failed`. */
  error?: string
}

/** One frame of a Session's compaction progress stream. */
export type CompactionProgressFrame =
  /**
   * No compaction is running: the first frame of an idle Session, and the frame after a run whose
   * Session was unloaded before the run closed.
   */
  | { kind: 'idle' }
  /** Complete state; the first frame of every run, which can already be `done` or `failed`. */
  | { kind: 'snapshot'; run: CompactionRunStatus; text: string; thinking: string }
  /**
   * New status plus text to append. `restarted` voids the text received before this frame, because
   * another summary request replaced the one that wrote it.
   */
  | { kind: 'delta'; run: CompactionRunStatus; text: string; thinking: string; restarted?: true }

/** Compaction sizes of one model. */
export interface CompactionModelFacts {
  model: string
  /** Display name, when the adapter provides one. */
  name?: string
  /** Absent when the adapter declares none; such a model never compacts under pressure. */
  contextWindow?: number
  /** Output tokens each request reserves inside the window. */
  reservedOutputTokens?: number
  /** 应用用户偏好前的部署阈值。未启用或没有可用的压力阈值时省略。 */
  defaultThresholdTokens?: number
  /** Largest size at which compaction can still start; a larger choice is lowered to it. */
  maxThresholdTokens?: number
  /** Prompt cache of the model's requests under the provider's settings; absent when no lifetime is known. */
  promptCache?: LlmModelPromptCache
}

/** Compaction sizes of one provider's models. */
export interface CompactionProviderFacts {
  provider: string
  models: CompactionModelFacts[]
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The provider's adapter could not list its models. */
    'compaction-control/models-unavailable': { readonly provider: string }
  }
}
