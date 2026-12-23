/** Current facts of one compaction, folded from its progress updates. */

import type { CompactionProgressUpdate } from '@deepseek-ai/dsh-compaction'
import type { ContentBlock, StreamChunk, TokenUsage } from '@deepseek-ai/dsh-llm'
import { estimateContent } from '@deepseek-ai/dsh-token-meter/estimate'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { CompactionRunRequest, CompactionRunStatus, CompactionRunUsage, CompactionStage } from './types.ts'

/** The update that opens a transaction. */
export type CompactionStartUpdate = Extract<CompactionProgressUpdate, { kind: 'start' }>

/** Separates two text blocks of one response. */
const BLOCK_SEPARATOR = '\n\n'

/** Estimate the tokens of streamed text; text that has not started costs nothing. */
function estimate(type: 'text' | 'reasoning', text: string): number {
  const block: ContentBlock = { type, text }
  return text === '' ? 0 : estimateContent([block])
}

/** One compaction from its `start` to its `end`. */
export class CompactionRun {
  /** Text of the summary written by the current request. */
  text = ''
  /** Reasoning written by the current request. */
  thinking = ''
  /** Number of requests so far; text belongs to one request and is void after the next begins. */
  attempt = 0
  /** Increases with every change a follower can see. */
  revision = 0
  /** Whether the transaction closed. */
  ended = false

  private stage: CompactionStage = 'preparing'
  private readonly startedAt = Date.now()
  /** Monotonic start: a wall-clock adjustment must not change the elapsed time. */
  private readonly startedMs = performance.now()
  private readonly stageStartedMs: Partial<Record<CompactionStage, number>> = { preparing: 0 }
  private endedMs: number | undefined
  private request: CompactionRunRequest | undefined
  /** Latest usage of the current request, and whether its response is complete, so the usage is final. */
  private reported: TokenUsage | undefined
  private finished = false
  /** Index and kind of the block that last wrote text, and every index whose text streamed. */
  private lastBlock: number | undefined
  private readonly streamed = new Set<number>()
  private contextTokensAfter: number | undefined
  private error: string | undefined

  /** @param start - the update that opened the transaction. */
  constructor(private readonly start: CompactionStartUpdate) {}

  /** The transaction this run follows. */
  get compactionId(): CompactionStartUpdate['compactionId'] { return this.start.compactionId }

  /**
   * Fold one later update of the same transaction.
   * @param update - next update in emission order.
   * @returns whether the stage changed or a new request began, which a follower should see at once.
   */
  apply(update: Exclude<CompactionProgressUpdate, { kind: 'start' }>): boolean {
    switch (update.kind) {
      case 'request': {
        const { provider, model, reason, inputTokens, maxOutputTokens, precomputed } = update
        this.attempt += 1
        this.request = {
          provider, model, reason, inputTokens, precomputed, attempt: this.attempt,
          ...maxOutputTokens === undefined ? {} : { maxOutputTokens },
        }
        this.text = ''
        this.thinking = ''
        this.reported = undefined
        this.finished = false
        this.lastBlock = undefined
        this.streamed.clear()
        this.revision += 1
        this.enter('waiting')
        return true
      }
      case 'chunk': return this.chunk(update.chunk)
      case 'commit': return this.enter('committing')
      case 'end':
        this.ended = true
        this.error = update.error
        this.contextTokensAfter = update.contextTokens
        this.enter(update.error === undefined ? 'done' : 'failed')
        this.endedMs = this.elapsed()
        return true
      /* v8 ignore next -- closed update union. */
      default: return assertNever(update, 'CompactionRun.apply')
    }
  }

  /**
   * Describe the run now.
   * @returns every fact except the text; the elapsed time stops at the end of the transaction.
   */
  status(): CompactionRunStatus {
    const { start } = this
    return {
      compactionId: start.compactionId,
      ...start.sourceCommandId === undefined ? {} : { sourceCommandId: start.sourceCommandId },
      trigger: start.trigger,
      stage: this.stage,
      startedAt: this.startedAt,
      elapsedMs: this.endedMs ?? this.elapsed(),
      stageStartedMs: { ...this.stageStartedMs },
      contextTokens: start.contextTokens,
      ...this.contextTokensAfter === undefined ? {} : { contextTokensAfter: this.contextTokensAfter },
      shadowedTokens: start.shadowedTokens,
      shadowedItems: start.shadowedItems,
      ...start.contextWindow === undefined ? {} : { contextWindow: start.contextWindow },
      ...start.thresholdTokens === undefined ? {} : { thresholdTokens: start.thresholdTokens },
      ...this.request === undefined ? {} : { request: { ...this.request } },
      usage: this.usage(),
      ...this.error === undefined ? {} : { error: this.error },
    }
  }

  private chunk(chunk: StreamChunk): boolean {
    switch (chunk.type) {
      case 'text-delta': return this.write('text', chunk.index, chunk.text)
      case 'reasoning-delta': return this.write('thinking', chunk.index, chunk.text)
      // A provider can reason without sending the reasoning; the block still says what the model does.
      case 'block-start': return chunk.blockType === 'reasoning' && this.enter('thinking')
      // An adapter without deltas delivers the whole block here.
      case 'block-end':
        if (this.streamed.has(chunk.index)) return false
        if (chunk.block.type === 'text') return this.write('text', chunk.index, chunk.block.text)
        return chunk.block.type === 'reasoning' && this.write('thinking', chunk.index, chunk.block.text)
      case 'usage':
        this.reported = chunk.usage
        this.revision += 1
        return false
      case 'finish':
        this.finished = true
        this.revision += 1
        return false
      // A summary is text only; the backend refuses a response that calls a tool.
      case 'tool-call-delta': return false
      /* v8 ignore next -- closed chunk union. */
      default: return assertNever(chunk, 'CompactionRun.chunk')
    }
  }

  /** Append streamed text, separating blocks as the checkpoint does. */
  private write(target: 'text' | 'thinking', index: number, text: string): boolean {
    if (text === '') return false
    if (this.lastBlock !== index && this[target] !== '') this[target] += BLOCK_SEPARATOR
    this.lastBlock = index
    this.streamed.add(index)
    this[target] += text
    this.revision += 1
    return this.enter(target === 'text' ? 'writing' : 'thinking')
  }

  private enter(stage: CompactionStage): boolean {
    if (this.stage === stage) return false
    this.stage = stage
    this.stageStartedMs[stage] = this.elapsed()
    this.revision += 1
    return true
  }

  private elapsed(): number { return Math.round(performance.now() - this.startedMs) }

  /** Estimates first; the final report of the provider replaces them. An earlier report can count only part of the output. */
  private usage(): CompactionRunUsage {
    const estimated = estimate('text', this.text) + estimate('reasoning', this.thinking)
    const { reported } = this
    if (reported === undefined) return { inputTokens: this.request?.inputTokens ?? 0, outputTokens: estimated, exact: false }
    const inputTokens = reported.inputTokens + (reported.cacheReadTokens ?? 0) + (reported.cacheWriteTokens ?? 0)
    return {
      inputTokens,
      ...reported.cacheReadTokens === undefined ? {} : { cachedInputTokens: reported.cacheReadTokens },
      outputTokens: this.finished ? reported.outputTokens : Math.max(estimated, reported.outputTokens),
      ...reported.reasoningTokens === undefined ? {} : { reasoningTokens: reported.reasoningTokens },
      exact: this.finished,
    }
  }
}
