/**
 * Replay-safe, model-free tool-result pruning service.
 *
 * @module @deepseek-ai/dsh-compaction-tool-result-pruner
 */

import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { errorChain, freezeMessage } from '@deepseek-ai/dsh-llm'
import { extractTextContent } from '@deepseek-ai/dsh-llm/message'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { Session, SessionEvent, SessionSeq, ToolResultMessage } from '@deepseek-ai/dsh-session'
import type { SpillRef } from '@deepseek-ai/dsh-spill'
// Type-only: the `compaction/*` SessionEventMap merges (the shadow-price event).
import type {} from '@deepseek-ai/dsh-compaction'
// Type-only: the `ctx.tokenMeter` Context merge for the declared injection.
import type {} from '@deepseek-ai/dsh-token-meter'
import { codePointLength, DEFAULTS, PRUNE_MARKER, resolveConfig, savedPruneMarker } from './config.ts'
import type {
  PrunedEntry,
  PruneLimits,
  PruneOptions,
  PruneResult,
  ResolvedConfig,
  ToolResultPruneConfig,
} from './types.ts'

export { codePointLength, DEFAULTS, PRUNE_MARKER, resolveConfig } from './config.ts'
export type {
  PrunedEntry,
  PruneLimits,
  PruneOptions,
  PruneResult,
  ResolvedConfig,
  ToolResultPruneConfig,
} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    toolResultPruner: ToolResultPruner
  }
}

/** One tool result over budget, with its replacement before a saved copy is named. */
interface PruneCandidate {
  readonly seq: SessionSeq
  readonly event: SessionEvent<'tool/result'>
  readonly original: ToolResultMessage
  /** Pruned blocks that name no saved copy. */
  readonly content: ContentBlock[]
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
    keepRecentResults: z.number().step(1).min(0).default(DEFAULTS.keepRecentResults),
    wireCut: z.boolean(),
  })

  /** Resolved and immutable character budgets. */
  readonly config: ResolvedConfig

  constructor(ctx: Context, config: ToolResultPruneConfig = {}) {
    super(ctx, 'toolResultPruner')
    this.config = resolveConfig(config)
    // oxlint-disable-next-line typescript/no-deprecated -- Reads the retired setting to report that it has no effect.
    if (config.wireCut === true) {
      ctx.logger.warn('tool-result prune: `wireCut` was removed and has no effect; delete it from the configuration')
    }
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
   * @param saved - saved copy of the original text, which the marker then names. A marker longer than the budgets
   *   leave room for shortens the kept head.
   * @returns pruned content, or `null` when the text is within budget.
   * @throws when `limits` is not a valid configuration.
   */
  pruneContent(
    blocks: readonly ContentBlock[],
    limits?: PruneLimits,
    saved?: SpillRef,
  ): ContentBlock[] | null {
    const config = limits === undefined ? this.config : resolveConfig(limits)
    const totalChars = this.measureContent(blocks)
    if (totalChars <= config.thresholdChars) return null

    const removedEnd = totalChars - config.tailChars
    const markerFor = (headChars: number): string => saved === undefined
      ? PRUNE_MARKER
      : savedPruneMarker(removedEnd - headChars, saved)
    const room = config.thresholdChars - config.tailChars - codePointLength(markerFor(0))
    const removedStart = Math.max(0, Math.min(config.headChars, room))
    const middleMarker = markerFor(removedStart)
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
      const marker = intersectsRemoved && !markerInserted ? middleMarker : ''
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
    if (charsAfter > config.thresholdChars || charsAfter >= totalChars) {
      // Only the locator of a saved copy can be longer than the validated budgets allow for.
      /* v8 ignore else -- config validation fixes the emitted head + marker + tail budget. */
      if (saved !== undefined) return this.pruneContent(blocks, limits)
      /* v8 ignore next -- see above. */
      throw new Error('tool-result prune: replacement must be smaller and within threshold')
    }
    return pruned
  }

  /**
   * Price what a pass over the current surface would free, without changing the Session.
   * @param session - session whose current surface is read.
   * @param options - which results the pass covers.
   * @returns estimated tokens removed, before the markers name their saved copies.
   */
  prunableTokens(session: Session, options: PruneOptions = {}): number {
    return this.candidates(session, options).reduce((total, candidate) => total + this.freedTokens(candidate), 0)
  }

  /** Estimated tokens that pruning one result removes, before its marker names a saved copy. */
  private freedTokens({ original, content }: PruneCandidate): number {
    const { tokenMeter } = this.ctx
    return tokenMeter.estimateMessage(original) - tokenMeter.estimateMessage({ ...original, content })
  }

  /**
   * Prune the over-budget tool results of the current surface. The newest
   * {@link ToolResultPruneConfig.keepRecentResults} results, and every result no
   * assistant message has followed, stay whole unless `options.includeRecent`;
   * `options.freeTokens` releases the newest results as far as it needs them.
   * The text of each result is first saved through `ctx.spillStore`, and its marker names the
   * copy; without a store, or after a failed write, the marker names none and the
   * Session log holds the only copy. Each replacement preserves the complete event data except for `content`,
   * cites the shadowed node so replay can recover the replacement input, and is
   * immediately preceded by a `compaction/prune` shadow-price event pricing the
   * shadowed node through the injected token meter, so pure consumers can
   * subtract it without per-node state.
   * @param session - session whose current surface is rewritten.
   * @param options - which results the pass covers.
   * @returns landed replacements and aggregate Unicode-code-point savings; a result that left the
   * surface while copies were written is not replaced.
   * @throws when the session rejects a replacement; replacements committed
   * earlier in the pass remain durable.
   */
  async pruneSession(session: Session, options: PruneOptions = {}): Promise<PruneResult> {
    const candidates = this.candidates(session, options)
    const copies = await Promise.all(candidates.map(candidate => this.saveOriginal(session, candidate)))

    const current = new Set(session.surface.nodes)
    const pruned: PrunedEntry[] = []
    let charsRemoved = 0
    for (const [index, { seq, event, original }] of candidates.entries()) {
      const saved = copies[index]
      const content = this.pruneContent(original.content, undefined, saved)
      if (content === null || !current.has(seq)) continue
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
        ...saved === undefined ? {} : { saved: saved.locator },
      })
      charsRemoved += charsBefore - charsAfter
    }
    return { pruned, charsRemoved }
  }

  /** Over-budget results of the current surface that a pass covers, in surface order. */
  private candidates(session: Session, options: PruneOptions): PruneCandidate[] {
    const results: Array<{ seq: SessionSeq; event: SessionEvent<'tool/result'> }> = []
    /** Results that an assistant message follows. */
    let read = 0
    for (const seq of session.surface.nodes) {
      // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
      const event = session.eventAt(seq)
      /* v8 ignore next -- surface seqs are validated contiguous log references. */
      if (event === undefined) continue
      if (event.type === 'tool/result') results.push({ seq, event })
      else if (event.type === 'assistant/message' && session.deriveEventMessage(event) !== null) read = results.length
    }
    const covered = options.includeRecent === true ? results.length : read
    const older = results.length - this.config.keepRecentResults
    const { freeTokens = 0 } = options
    const candidates: PruneCandidate[] = []
    let freed = 0
    for (const [index, { seq, event }] of results.slice(0, covered).entries()) {
      if (options.includeRecent !== true && index >= older && freed >= freeTokens) break
      const original = session.deriveEventMessage(event) as ToolResultMessage
      const content = this.pruneContent(original.content)
      if (content === null) continue
      const candidate = { seq, event, original, content }
      candidates.push(candidate)
      freed += this.freedTokens(candidate)
    }
    return candidates
  }

  /** Save the text of one result; a failure costs the locator, not the pass. */
  private async saveOriginal(session: Session, { event, original }: PruneCandidate): Promise<SpillRef | undefined> {
    const store = this.ctx.get('spillStore')
    if (store === undefined) return undefined
    const { callId } = event.data.message.source
    try {
      return await store.saveText({
        owner: { sessionId: session.id },
        source: { kind: 'pruned-result', callId },
        suggestedName: 'tool-result.txt',
        content: extractTextContent(original.content),
      })
    } catch (error: unknown) {
      this.ctx.logger.warn(`tool-result prune: cannot save the result of ${callId}: ${errorChain(error)}`)
      return undefined
    }
  }
}

export default ToolResultPruner
