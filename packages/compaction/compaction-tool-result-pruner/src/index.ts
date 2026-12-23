/**
 * Replay-safe, model-free tool-result pruning service.
 *
 * @module @deepseek-ai/dsh-compaction-tool-result-pruner
 */

import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { freezeMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, GenerateOptions, RequestMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { Session, SessionEvent, SessionId, SessionSeq, ToolResultMessage } from '@deepseek-ai/dsh-session'
// Type-only: the `compaction/*` SessionEventMap merges (the shadow-price event).
import type {} from '@deepseek-ai/dsh-compaction'
// Type-only: the `ctx.tokenMeter` Context merge for the declared injection.
import type {} from '@deepseek-ai/dsh-token-meter'
import { codePointLength, DEFAULTS, PRUNE_MARKER, resolveConfig } from './config.ts'
import type {
  PrunedEntry,
  PruneResult,
  ResolvedConfig,
  ToolResultPruneConfig,
} from './types.ts'
import {
  projectWireToolResultsCut,
  type WireCutProjection,
  type WireToolResultCutConfig,
} from './wire-cut.ts'

export { codePointLength, DEFAULTS, PRUNE_MARKER, resolveConfig } from './config.ts'
export type {
  PrunedEntry,
  PruneResult,
  ResolvedConfig,
  ToolResultPruneConfig,
} from './types.ts'
export type {
  WireCutCause,
  WireCutOptions,
  WireCutProjection,
  WireToolResultCutConfig,
} from './wire-cut.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    toolResultPruner: ToolResultPruner
  }
}

interface SnapshotCandidate {
  readonly seq: SessionSeq
  readonly event: SessionEvent<'tool/result'>
}

/** Deterministic head/middle/tail pruning for current tool-result surface nodes. */
export class ToolResultPruner extends Service {
  // The token meter prices each shadowed node for its logged shadow-price
  // event, so pruning genuinely requires the pricing capability.
  static inject = ['tokenMeter']

  static Config: z<ToolResultPruneConfig> = z.object({
    thresholdChars: z.number().step(1).min(1).default(DEFAULTS.thresholdChars),
    headChars: z.number().step(1).min(0).default(DEFAULTS.headChars),
    tailChars: z.number().step(1).min(0).default(DEFAULTS.tailChars),
    wireCut: z.boolean().default(false),
  })

  /** Resolved and immutable character budgets. */
  readonly config: ResolvedConfig

  private readonly lastAssistantAt = new Map<SessionId, number>()
  private readonly withdrawnCalls = new Map<SessionId, Set<ToolCallId>>()

  constructor(ctx: Context, config: ToolResultPruneConfig = {}) {
    super(ctx, 'toolResultPruner')
    const { wireCut = false, ...budgets } = config
    this.config = resolveConfig(budgets)
    if (wireCut) ctx.effect(() => this.installWireCut(), 'tool-result-pruner: wire cut')
    ctx.on('session/event', (session, event) => {
      if (event.type === 'assistant/message') {
        this.lastAssistantAt.set(session.id, Date.now())
      }
    })
  }

  /**
   * Record a tool call ID whose output was explicitly withdrawn (`withdrawn_by_tool`).
   * @param sessionId - the Session that owns the tool call.
   * @param callId - the withdrawn tool call.
   */
  withdrawToolResult(sessionId: SessionId, callId: ToolCallId): void {
    let set = this.withdrawnCalls.get(sessionId)
    if (set === undefined) {
      set = new Set()
      this.withdrawnCalls.set(sessionId, set)
    }
    set.add(callId)
  }

  /**
   * Project wire-time request messages non-destructively using the session's
   * observed idle duration and withdrawn tool calls (#15).
   * @param sessionId - the Session whose idle time and withdrawn calls apply.
   * @param messages - the request messages to project; they are not mutated.
   * @param options - cut thresholds plus optional `now` and `idleSeconds` overrides.
   * @returns the projected messages with cut counts and cause.
   */
  projectWireMessages(
    sessionId: SessionId,
    messages: readonly RequestMessage[],
    options: WireToolResultCutConfig & { now?: number; idleSeconds?: number } = {},
  ): WireCutProjection {
    const now = options.now ?? Date.now()
    const last = this.lastAssistantAt.get(sessionId)
    const idleSeconds = options.idleSeconds ?? (last === undefined ? 0 : Math.max(0, (now - last) / 1000))
    const withdrawn = this.withdrawnCalls.get(sessionId)
    return projectWireToolResultsCut(messages, {
      ...options,
      idleSeconds,
      ...withdrawn === undefined ? {} : { withdrawnCallIds: withdrawn },
      estimateTokens: msg => this.ctx.tokenMeter.estimateMessage(msg),
    })
  }

  /**
   * Install an `llm/stream` wire-time middleware on `ctx` that applies
   * non-destructive old tool-result cuts before main conversation requests hit
   * the adapter, without mutating the durable `Session` log.
   * @param config - cut thresholds plus an optional clock.
   * @returns a disposer removing the middleware.
   */
  installWireCut(
    config: WireToolResultCutConfig & { now?: () => number } = {},
  ): () => void {
    const { now: getNow, ...wireConfig } = config
    const rewritten = new WeakSet<GenerateOptions>()
    return this.ctx.on('llm/stream', (options, next) => {
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Other packages declare the request purposes.
      if (rewritten.has(options) || options.sessionId === undefined || options.purpose !== undefined) {
        return next()
      }
      const projection = this.projectWireMessages(options.sessionId, options.messages, {
        ...wireConfig,
        ...getNow === undefined ? {} : { now: getNow() },
      })
      if (projection.cutCount === 0) return next()
      const llm = this.ctx.get('llm')
      if (llm === undefined) return next()
      const nextOptions: GenerateOptions = { ...options, messages: [...projection.messages] }
      rewritten.add(nextOptions)
      return llm.stream(nextOptions)
    })
  }

  /**
   * Measure text content in Unicode code points; non-text blocks cost zero.
   * @param blocks - tool-result content to measure.
   * @returns total Unicode code points across text blocks.
   */
  measureContent(blocks: readonly ContentBlock[]): number {
    let chars = 0
    for (const block of blocks) {
      if (block.type === 'text') chars += codePointLength(block.text)
    }
    return chars
  }

  /**
   * Replace an over-budget text middle while retaining rich-block order.
   * Text slicing is by Unicode code point, not UTF-16 code unit, so a retained
   * boundary cannot split a surrogate pair. Grapheme clusters may still split.
   * @param blocks - original tool-result content.
   * @param limits - the three budgets for this call in place of the configured ones; validated like the plugin configuration.
   * @returns pruned content, or `null` when the text is within budget.
   * @throws when `limits` is not a valid configuration.
   */
  pruneContent(
    blocks: readonly ContentBlock[],
    limits?: { thresholdChars: number; headChars: number; tailChars: number },
  ): ContentBlock[] | null {
    const config = limits === undefined ? this.config : resolveConfig(limits)
    const totalChars = this.measureContent(blocks)
    if (totalChars <= config.thresholdChars) return null

    const removedStart = config.headChars
    const removedEnd = totalChars - config.tailChars
    const pruned: ContentBlock[] = []
    let consumed = 0
    let markerInserted = false

    for (const block of blocks) {
      if (block.type !== 'text') {
        pruned.push(block)
        continue
      }

      const points = Array.from(block.text)
      const blockStart = consumed
      const blockEnd = blockStart + points.length
      const headEnd = Math.min(points.length, Math.max(0, removedStart - blockStart))
      const tailStart = Math.min(points.length, Math.max(0, removedEnd - blockStart))
      const intersectsRemoved = blockStart < removedEnd && blockEnd > removedStart
      const marker = intersectsRemoved && !markerInserted ? PRUNE_MARKER : ''
      if (marker.length > 0) markerInserted = true
      const text = points.slice(0, headEnd).join('')
        + marker
        + points.slice(tailStart).join('')
      if (text.length > 0) pruned.push({ ...block, text })
      consumed = blockEnd
    }

    /* v8 ignore next -- totalChars > threshold and valid budgets guarantee a removed text span. */
    if (!markerInserted) throw new Error('tool-result prune: failed to locate the removed text span')
    const charsAfter = this.measureContent(pruned)
    /* v8 ignore next -- config validation fixes the emitted head + marker + tail budget. */
    if (charsAfter > config.thresholdChars || charsAfter >= totalChars) {
      throw new Error('tool-result prune: replacement must be smaller and within threshold')
    }
    return pruned
  }

  /**
   * Prune every over-budget tool result from one stable current-surface snapshot.
   * Each replacement preserves the complete event data except for `content`,
   * cites the shadowed node so replay can recover the replacement input, and is
   * immediately preceded by a `compaction/prune` shadow-price event pricing the
   * shadowed node through the injected token meter, so pure consumers can
   * subtract it without per-node state.
   * @param session - session whose current surface is rewritten.
   * @returns landed replacements and aggregate Unicode-code-point savings.
   * @throws when the session rejects a replacement; replacements committed
   * earlier in the pass remain durable.
   */
  pruneSession(session: Session): PruneResult {
    const candidates: SnapshotCandidate[] = []
    for (const seq of [...session.surface.nodes]) {
      // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
      const event = session.eventAt(seq)
      /* v8 ignore next -- surface seqs are validated contiguous log references. */
      if (event?.type === 'tool/result') candidates.push({ seq, event })
    }

    const pruned: PrunedEntry[] = []
    let charsRemoved = 0
    for (const { seq, event } of candidates) {
      const original = session.deriveEventMessage(event) as ToolResultMessage
      const content = this.pruneContent(original.content)
      if (content === null) continue
      const charsBefore = this.measureContent(original.content)
      const charsAfter = this.measureContent(content)
      const message = freezeMessage<ToolResultMessage>({
        ...original,
        content,
      })
      // Shadow-price protocol: the metering event and its replacement are
      // appended synchronously adjacent, so pure consumers subtract the
      // shadowed node's heuristic price without retaining per-node state.
      session.append('compaction/prune', {
        shadowedRange: { start: seq, end: seq },
        shadowedSeqs: [seq],
        shadowedTokenCount: this.ctx.tokenMeter.estimateMessage(original),
      })
      const replacement = session.append('tool/result', {
        ...event.data,
        message,
      }, {
        surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq },
        sourceEventSeqs: [seq],
      })
      pruned.push({
        originalSeq: seq,
        replacementSeq: replacement.seq,
        callId: event.data.message.source.callId,
        charsBefore,
        charsAfter,
      })
      charsRemoved += charsBefore - charsAfter
    }
    return { pruned, charsRemoved }
  }
}

export default ToolResultPruner
