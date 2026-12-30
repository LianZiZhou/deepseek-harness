/** Words for the parts of a score. */

import type { InsightScorePart, ModelInsight } from '@deepseek-ai/dsh-compaction-insights/types'
import { relativeTime } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CompactionSettingsTranslate } from '../locales.ts'
import { tokenLabel } from '../sizes.ts'

/** Share of its points below which a part gets a tip. */
const LOW_SHARE = 0.6

/** Totals from which the score reads as good and as fair. */
const LEVELS = { good: 80, fair: 60 }

/**
 * Say in a word what a score means.
 * @param t - copy.
 * @param total - score of 100.
 * @returns the word.
 */
export function scoreLevel(t: CompactionSettingsTranslate, total: number): string {
  if (total >= LEVELS.good) return t('usage.level.good')
  return total >= LEVELS.fair ? t('usage.level.fair') : t('usage.level.low')
}

/**
 * State the figure that decided one part.
 * @param t - copy.
 * @param kind - the part.
 * @param insight - figures of the model.
 * @returns the figure in a short phrase.
 */
export function partFigure(t: CompactionSettingsTranslate, kind: InsightScorePart['kind'], insight: ModelInsight): string {
  switch (kind) {
    case 'cache': return t('usage.cache.figure', { percent: Math.round((insight.cachedShare ?? 0) * 100) })
    case 'start': return t('usage.start.figure', { size: tokenLabel(insight.startTokens ?? 0) })
    case 'pace': return t('usage.pace.figure', { size: tokenLabel(insight.growthTokens) })
    case 'size': return insight.sizes?.betterTokens === undefined
      ? t('usage.fine')
      : t('usage.size.figure', { size: tokenLabel(insight.sizes.betterTokens) })
  }
}

/**
 * Advise on the part that lost the most. The size has a button instead.
 * @param t - copy.
 * @param parts - parts of the score.
 * @returns one sentence, or `undefined` while no part is low.
 */
export function scoreTip(t: CompactionSettingsTranslate, parts: readonly InsightScorePart[]): string | undefined {
  const low = parts
    .filter(part => part.kind !== 'size' && part.points < part.max * LOW_SHARE)
    .toSorted((left, right) => left.points / left.max - right.points / right.max)[0]
  if (low === undefined || low.kind === 'size') return undefined
  return t(`usage.${low.kind}.tip`)
}

/**
 * Say when the figures were computed.
 * @param t - copy.
 * @param computedAt - epoch milliseconds.
 * @param now - current epoch milliseconds.
 * @returns a phrase such as `Updated 5 min ago`.
 */
export function updatedText(t: CompactionSettingsTranslate, computedAt: number, now: number): string {
  const { unit, n } = relativeTime(computedAt, now)
  switch (unit) {
    case 'now': return t('usage.updated.now')
    case 'minutes': return t('usage.updated.minutes', { n })
    case 'hours': return t('usage.updated.hours', { n })
    // The Host computes at least once a day while it runs.
    default: return t('usage.updated.days', { n: Math.floor((now - computedAt) / 86_400_000) })
  }
}
