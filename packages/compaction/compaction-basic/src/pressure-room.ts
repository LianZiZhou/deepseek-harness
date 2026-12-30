/** Sizes one pressure check compares with: where compaction starts, and what counts as enough room for the history. */

import type { TokenMeasurement, TokenMeter } from '@deepseek-ai/dsh-token-meter'
import { estimateToolsTokens } from '@deepseek-ai/dsh-token-meter/estimate'
import type { EpochHeader, Session } from '@deepseek-ai/dsh-session'
import type { CompactableRange } from './region.ts'
import type { ResolvedCompactSpec } from './types.ts'

/**
 * Largest share of the room for the history that a useful reduction leaves in use. Pruning alone, and a
 * checkpoint that covers only the span of a background summary, are chosen over a full compaction when they
 * reach it, so that the request does not fill up again at once.
 */
const USEFUL_REMAINDER_SHARE = 0.75

/**
 * Smallest free share of the room for the history after a compaction with an effect. It is half of what a useful
 * reduction leaves, because the messages that a checkpoint repeats can take half of what its summary leaves.
 */
const LEAST_FREE_SHARE = (1 - USEFUL_REMAINDER_SHARE) / 2

/**
 * Smallest room for the history, as a share of the threshold. The system prompt, the tool schemas, and
 * results nobody has read can fill most of a small threshold, and no compaction removes them; without this
 * room every step would compact again, or fail to.
 */
const MIN_HISTORY_SHARE = 0.5

/** The two sizes of a resolved policy that decide where compaction starts. */
export type PressureSizes = Pick<ResolvedCompactSpec, 'thresholdTokens' | 'largestTokens'>

/** Request sizes that one pressure check compares with, in the provider's tokens. */
export interface PressureRoom {
  /** Size at which the request is compacted, and below which a compaction has to bring it. */
  readonly limitTokens: number
  /** Largest size that a useful reduction leaves. */
  readonly usefulTokens: number
  /** Smallest history whose compaction can be useful. */
  readonly leastHistoryTokens: number
  /** Whether the window leaves a checkpoint too little room to repeat what the user said. */
  readonly cramped: boolean
}

/** Room for the history below one threshold when the context window sets no limit. */
function historyRoom(thresholdTokens: number, fixedTokens: number): number {
  return Math.max(thresholdTokens - fixedTokens, Math.ceil(thresholdTokens * MIN_HISTORY_SHARE))
}

/**
 * Divide one request between the history a compaction replaces and what it leaves.
 * @param sizes - threshold in force and the largest size that can start a compaction.
 * @param fixedTokens - size of the request without the history a compaction replaces.
 * @returns the threshold, raised where it leaves the history less than half of it, as far as the context
 *   window allows, and the sizes that decide whether a reduction is useful.
 */
export function pressureRoom(sizes: PressureSizes, fixedTokens: number): PressureRoom {
  const { thresholdTokens, largestTokens } = sizes
  const room = historyRoom(thresholdTokens, fixedTokens)
  const limitTokens = Math.max(thresholdTokens, Math.min(fixedTokens + room, largestTokens))
  return {
    limitTokens,
    usefulTokens: limitTokens - Math.max(0, limitTokens - fixedTokens) * (1 - USEFUL_REMAINDER_SHARE),
    leastHistoryTokens: room * (1 - USEFUL_REMAINDER_SHARE),
    cramped: limitTokens - fixedTokens < thresholdTokens * (1 - USEFUL_REMAINDER_SHARE),
  }
}

/**
 * Whether a compaction leaves enough room below one threshold, so that filling it again soon is no sign of a
 * compaction without effect. The window does not count here: a request that only its unread results bring over
 * the largest size has a history that was reduced as far as it should be.
 * @param contextTokens - size of the request after the compaction.
 * @param thresholdTokens - threshold whose room is judged.
 * @param fixedTokens - size of the request without the history the compaction replaced.
 * @returns whether at least an eighth of the room for the history is free.
 */
export function leavesRoom(contextTokens: number, thresholdTokens: number, fixedTokens: number): boolean {
  return contextTokens <= fixedTokens + historyRoom(thresholdTokens, fixedTokens) * (1 - LEAST_FREE_SHARE)
}

/**
 * Provider tokens per estimated token of the last answered request. The meter adds later messages to that request
 * at their estimate, so its current total does not give the ratio.
 * @param measurement - measurement whose baseline is the provider's count of that request, when one applies.
 * @param header - envelope that the measurement priced.
 * @returns the ratio, at least `1`; `1` as long as no provider count applies.
 */
export function estimateScale(measurement: TokenMeasurement, header: EpochHeader | undefined): number {
  const { baseline, surfaceTokens, surfaceDeltaTokens } = measurement
  return Math.max(1, baseline.tokens / Math.max(1, estimateToolsTokens(header) + surfaceTokens - surfaceDeltaTokens))
}

/**
 * Convert the request total of a measurement to the provider's tokens. The meter adds every change since the last
 * answered request at its estimate; here it counts at the same ratio as that request.
 * @param measurement - measurement to convert.
 * @param scale - ratio from {@link estimateScale} for the same measurement.
 * @returns the size of the request.
 */
export function scaledTotal(measurement: TokenMeasurement, scale: number): number {
  const { totalTokens, surfaceDeltaTokens } = measurement
  return Math.max(0, Math.round(totalTokens + (scale - 1) * surfaceDeltaTokens))
}

/**
 * Size of a session's next request while its surface is reduced, in the provider's tokens.
 *
 * The meter's total follows the provider's count, but the price of each node is an estimate. Subtracting one from
 * the other would count the whole difference as something no compaction removes, so node prices are converted first.
 */
export class RequestSize {
  /** Measurement of the current surface; its node prices are estimates. */
  measurement: TokenMeasurement
  private readonly initial: TokenMeasurement
  private readonly initialTokens: number
  private readonly scale: number

  /**
   * @param meter - conversation meter.
   * @param session - session whose next request is measured.
   * @param header - envelope of that request; the latest logged one by default.
   */
  constructor(
    private readonly meter: TokenMeter,
    private readonly session: Session,
    private readonly header: EpochHeader | undefined = session.requestHeader(),
  ) {
    this.initial = this.measurement = meter.measure(session, header)
    this.scale = estimateScale(this.initial, header)
    this.initialTokens = scaledTotal(this.initial, this.scale)
  }

  /** Request size of the current surface. */
  get totalTokens(): number {
    return Math.max(0, this.initialTokens - this.tokens(this.initial.surfaceTokens - this.measurement.surfaceTokens))
  }

  /** Measure again after the surface was reduced. */
  refresh(): void {
    this.measurement = this.meter.measure(this.session, this.header)
  }

  /**
   * Convert an estimate to the provider's tokens.
   * @param estimated - estimated tokens.
   * @returns the tokens the provider is expected to count.
   */
  tokens(estimated: number): number {
    return Math.round(estimated * this.scale)
  }

  /**
   * Convert the provider's tokens to an estimate.
   * @param tokens - tokens as the provider counts them.
   * @returns the estimate that corresponds to them.
   */
  estimate(tokens: number): number {
    return tokens / this.scale
  }

  /**
   * Size of the request without one range of its surface.
   * @param range - range that a checkpoint would replace; `null` leaves the request whole.
   * @returns the tokens outside the range.
   */
  without(range: CompactableRange | null): number {
    return this.totalTokens - this.tokens(range?.tokens ?? 0)
  }
}
