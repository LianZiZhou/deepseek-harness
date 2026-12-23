/**
 * Streaming tool execution scheduler (#1): starts concurrency-safe tool calls
 * as soon as their `tool-call` blocks complete during the model stream, while
 * deferring durable `tool/call` / `tool/result` commits until `assistant/message`
 * settles in model order.
 *
 * Exclusive tools act as ordering barriers and never run speculatively while
 * the stream is still open. Stream errors, retries, aborts, or `max-tokens`
 * truncation call {@link StreamingToolBatch.discard}, aborting in-flight
 * speculative calls without writing orphan session events.
 * @module dsh-tools/streaming-batch
 */

import { createToolResultMessage, type ToolCallBlock, type ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionSeq, UserMessage } from '@deepseek-ai/dsh-session'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { TOOL_ABORTED_BEFORE_DISPATCH } from './contracts.ts'
import type {
  PostToolBatchEntry,
  ToolExecution,
  ToolExecutionInput,
  ToolExecutionResult,
  ToolRunContext,
} from './contracts.ts'
import type { ScheduledToolDispatch, ToolExecutionPipeline } from './pipeline.ts'
import { DEFAULT_MAX_PARALLEL_TOOL_CALLS, executeToolBatch } from './batch.ts'
import { ToolBatchExecutionError, type ToolBatchInput, type ToolBatchResult, type ToolCallResult } from './registry.ts'

/** Options to open a streaming tool batch while an assistant response is still streaming. */
export type StreamingToolBatchOptions = Omit<ToolBatchInput, 'calls'>

interface SpeculativeEntry {
  readonly block: ToolCallBlock
  readonly parsedArgs: unknown
  status: 'queued' | 'running' | 'settled' | 'deferred'
  exec?: ToolRunContext
  outcome?: ScheduledToolDispatch
  promise?: Promise<void>
  error?: unknown
}

function parseArguments(raw: string): unknown {
  try {
    return raw ? JSON.parse(raw) : {}
  } catch {
    return raw
  }
}

/**
 * Overlaps concurrency-safe tool execution with an open model stream, then
 * commits results in strict model order after `assistant/message` settles.
 */
export class StreamingToolBatch {
  private readonly maxParallel: number
  private readonly discardController = new AbortController()
  private readonly fusedSignal: AbortSignal
  private readonly entries: SpeculativeEntry[] = []
  private readonly entryById = new Map<ToolCallId, SpeculativeEntry>()
  private readonly inFlight = new Set<Promise<void>>()
  private streamOpen = true
  private hitExclusiveBarrier = false
  private discarded = false

  constructor(
    private readonly options: StreamingToolBatchOptions,
    private readonly pipeline: ToolExecutionPipeline,
  ) {
    const max = options.maxParallelToolCalls ?? DEFAULT_MAX_PARALLEL_TOOL_CALLS
    if (!Number.isInteger(max) || max < 1) {
      throw new RangeError('maxParallelToolCalls must be a positive integer')
    }
    this.maxParallel = max
    this.fusedSignal = AbortSignal.any([options.signal, this.discardController.signal])
  }

  /** Number of tool calls speculatively dispatched while the stream was open. */
  get speculativeCount(): number {
    return this.entries.filter(e => e.status === 'running' || e.status === 'settled').length
  }

  /**
   * Enqueue a completed `tool-call` block observed during SSE streaming.
   * Starts it immediately iff it is concurrency-safe, no exclusive barrier
   * precedes it, and the parallel pool has capacity.
   */
  addTool(block: ToolCallBlock): void {
    if (!this.streamOpen || this.discarded || this.fusedSignal.aborted) return
    if (this.entryById.has(block.id)) return
    const parsedArgs = parseArguments(block.arguments)
    const entry: SpeculativeEntry = { block, parsedArgs, status: 'queued' }
    this.entries.push(entry)
    this.entryById.set(block.id, entry)
    this.pumpSpeculative()
  }

  private pumpSpeculative(): void {
    if (!this.streamOpen || this.discarded || this.hitExclusiveBarrier || this.fusedSignal.aborted) return
    for (const entry of this.entries) {
      if (entry.status !== 'queued') continue
      if (this.inFlight.size >= this.maxParallel) break
      const execInput: ToolExecutionInput = {
        callId: entry.block.id,
        name: entry.block.name,
        arguments: entry.parsedArgs,
        ...this.options.agent === undefined ? {} : { agent: this.options.agent },
        ...this.options.toolStep === undefined ? {} : { toolStep: this.options.toolStep },
        signal: this.fusedSignal,
      }
      if (this.pipeline.executionMode(execInput).kind !== 'parallel') {
        this.hitExclusiveBarrier = true
        break
      }
      this.launchSpeculative(entry, execInput)
    }
  }

  private launchSpeculative(entry: SpeculativeEntry, execInput: ToolExecutionInput): void {
    entry.status = 'running'
    const run = (async (): Promise<void> => {
      try {
        const prepared = await this.pipeline.prepareSpeculative(execInput)
        if (this.discarded) return
        if (prepared.kind !== 'dispatch') {
          // Defer non-dispatch outcomes (denials, approvals, or pre-execute hooks
          // expecting committed `assistant/message` / `tool/call` log entries) so
          // post-stream ordered execution handles them with full log visibility.
          entry.status = 'deferred'
          return
        }
        entry.exec = prepared.exec
        const outcome = await this.pipeline.dispatch(prepared.exec)
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- The batch can be discarded during the dispatch.
        if (this.discarded) return
        entry.outcome = outcome
        entry.status = 'settled'
      } catch (error: unknown) {
        if (!this.discarded) {
          entry.error = error
          entry.status = 'deferred'
        }
      }
    })()
    entry.promise = run
    this.inFlight.add(run)
    void run.finally(() => {
      this.inFlight.delete(run)
      this.pumpSpeculative()
    })
  }

  /**
   * Abort and drain all speculatively started calls without writing any
   * durable Session events (used on stream error, retry, cancel, or max-tokens).
   */
  async discard(): Promise<void> {
    this.streamOpen = false
    if (this.discarded) return
    this.discarded = true
    this.discardController.abort(new Error('streaming tool batch discarded'))
    await Promise.allSettled([...this.inFlight])
  }

  /**
   * Seal the stream after `assistant/message` commits, reuse all speculatively
   * settled results in strict model order, execute remaining calls, and run
   * `tools/post-batch`.
   */
  async finish(finalCalls: readonly ToolCallBlock[]): Promise<ToolBatchResult> {
    this.streamOpen = false
    if (finalCalls.length === 0) {
      await this.discard()
      return { results: [], additionalContexts: [], concluded: false }
    }

    // Fast path: if nothing ran speculatively, delegate directly to executeToolBatch.
    const hasSpeculative = finalCalls.some((block) => {
      const e = this.entryById.get(block.id)
      return e !== undefined && (e.status === 'running' || e.status === 'settled')
    })
    if (!hasSpeculative) {
      return executeToolBatch({ ...this.options, calls: [...finalCalls] }, this.pipeline)
    }

    // Drain any still-running speculative parallel prefix before ordered commit.
    // Calls not present in `finalCalls` (should not happen on normal streams) are ignored.
    const { agent, log, signal } = this.options
    const results: ToolCallResult[] = []
    const contexts: UserMessage[] = []
    const batchEntries: PostToolBatchEntry[] = []
    const erroredIds = new Set<ToolCallId>()
    let concluded = false

    const appendCall = (block: ToolCallBlock): SessionSeq | undefined => {
      if (log === undefined) return undefined
      // oxlint-disable-next-line typescript/no-non-null-assertion -- log requires agent
      return agent!.session.append('tool/call', {
        turn: log.turn, step: log.step, callId: block.id, name: block.name, arguments: block.arguments,
      }).seq
    }

    const commitResult = (
      block: ToolCallBlock,
      result: ToolExecutionResult,
      callSeq: SessionSeq | undefined,
      exec?: Readonly<ToolExecution>,
    ): void => {
      if (log !== undefined) {
        // oxlint-disable-next-line typescript/no-non-null-assertion -- log requires agent
        agent!.session.append('tool/result', {
          turn: log.turn,
          step: log.step,
          message: createToolResultMessage({ callId: block.id, content: result.content, isError: result.isError }),
          ...result.error?.info ? { error: result.error.info } : {},
          ...result.meta !== undefined ? { meta: result.meta } : {},
        }, {
          surfaceOp: 'append',
          // oxlint-disable-next-line typescript/no-non-null-assertion -- callSeq exists when log is set
          sourceEventSeqs: [callSeq!],
        })
      }
      results.push({ callId: block.id, result })
      if (result.isError) erroredIds.add(block.id)
      if (exec !== undefined) batchEntries.push({ exec, result })
      contexts.push(...result.additionalContexts ?? [])
      concluded ||= result.concludesTurn === true
    }

    const skipCall = (block: ToolCallBlock): void => {
      commitResult(block, {
        content: [{ type: 'text', text: 'Error: tool call aborted before dispatch' }],
        isError: true,
        error: {
          message: 'tool call aborted before dispatch',
          info: { name: 'AbortError', code: TOOL_ABORTED_BEFORE_DISPATCH },
        },
      }, appendCall(block))
    }

    try {
      // Phase 1: Find contiguous prefix of speculatively started calls that completed cleanly.
      let index = 0
      while (index < finalCalls.length) {
        // oxlint-disable-next-line typescript/no-non-null-assertion -- bounded index
        const block = finalCalls[index]!
        const entry = this.entryById.get(block.id)
        if (entry === undefined || (entry.status !== 'running' && entry.status !== 'settled')) break
        if (entry.promise !== undefined) await entry.promise
        if (entry.status !== 'settled' || entry.exec === undefined || entry.outcome === undefined) break
        const callSeq = appendCall(block)
        const settled = await this.pipeline.complete(entry.exec, entry.outcome)
        commitResult(block, settled, callSeq, entry.exec)
        index++
      }

      // Phase 2: Execute any remaining calls (deferred, exclusive, or post-barrier) via ordered batch runner.
      if (index < finalCalls.length) {
        if (signal.aborted) {
          for (const block of finalCalls.slice(index)) skipCall(block)
          return { results, additionalContexts: contexts, concluded }
        }
        // Wait for any speculative work outside the committed prefix to settle before exclusive barriers.
        if (this.inFlight.size > 0) await Promise.allSettled([...this.inFlight])

        const remaining = finalCalls.slice(index)
        // Execute remaining calls without duplicating `tools/post-batch` (we run it once over ALL entries below).
        for (let r = 0; r < remaining.length; r++) {
          // oxlint-disable-next-line typescript/no-non-null-assertion -- bounded index
          const block = remaining[r]!
          const batchIndex = index + r
          // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- The turn can abort during an earlier call.
          if (signal.aborted) {
            skipCall(block)
            continue
          }
          const callSeq = appendCall(block)
          const execInput: ToolExecutionInput = {
            callId: block.id,
            name: block.name,
            arguments: parseArguments(block.arguments),
            ...agent === undefined ? {} : { agent },
            ...this.options.toolStep === undefined ? {} : { toolStep: this.options.toolStep },
            signal,
            siblingContext: {
              precedingCalls: finalCalls.slice(0, batchIndex).map(prev => ({
                callId: prev.id,
                name: prev.name,
                arguments: parseArguments(prev.arguments),
              })),
              erroredCallIds: new Set(erroredIds),
              batchSize: finalCalls.length,
              indexInBatch: batchIndex,
            },
          }
          const prepared = await this.pipeline.prepare(execInput)
          let outcome: ScheduledToolDispatch
          switch (prepared.kind) {
            case 'dispatch':
              outcome = await this.pipeline.dispatch(prepared.exec)
              break
            case 'post-result':
            case 'final-result':
              outcome = prepared
              break
            default:
              assertNever(prepared, 'streaming tool batch prepare result')
          }
          const settled = await this.pipeline.complete(prepared.exec, outcome)
          commitResult(block, settled, callSeq, prepared.exec)
        }
      }

      if (batchEntries.length > 0 && !signal.aborted) {
        const batchDecision = await this.pipeline.postBatch({
          ...agent === undefined ? {} : { agent },
          ...log === undefined ? {} : { turn: log.turn, step: log.step },
          entries: batchEntries,
          concluded,
          signal,
        })
        if (batchDecision.additionalContexts !== undefined && batchDecision.additionalContexts.length > 0) {
          contexts.push(...batchDecision.additionalContexts)
        }
        if (batchDecision.kind === 'stop') {
          concluded = true
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- commitResult can conclude the turn.
        } else if (batchDecision.kind === 'block' && !concluded) {
          contexts.push(...batchDecision.feedback)
        }
      }

      return { results, additionalContexts: contexts, concluded }
    } catch (error: unknown) {
      await this.discard()
      throw new ToolBatchExecutionError(error, { results, additionalContexts: contexts, concluded })
    }
  }
}
