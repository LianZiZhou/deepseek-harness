/** What the countdown below the composer says; the preview shows the same text. */

import type { IdleStatus } from '@deepseek-ai/dsh-idle-context/types'
import { tokenLabel } from '../sizes.ts'
import { elapsedLabel, stopLabel } from './labels.ts'
import type { IdleTranslate } from './locales.ts'

/** The countdown, and the details behind it. */
export interface StatusText {
  /** Short parts, most important first. */
  readonly parts: readonly string[]
  /** Whole sentences for the tooltip. */
  readonly details: readonly string[]
}

/** Say whether the cache is still there. */
function cacheParts({ cache, refresh, compact }: IdleStatus, now: number, t: IdleTranslate): string[] {
  if (refresh?.running === true) return [t('pill.refreshing')]
  // After a compaction the cached conversation is no longer sent.
  if (cache === undefined || compact?.done === true) return []
  return [cache.expiresAt <= now ? t('pill.expired') : t('pill.cached', { time: elapsedLabel(cache.expiresAt - now, t) })]
}

/** Say when the conversation is compacted, or that it was. */
function compactParts({ compact }: IdleStatus, now: number, t: IdleTranslate): string[] {
  if (compact === undefined) return []
  if (compact.running) return [t('pill.compacting')]
  if (compact.done) return [t('pill.compacted')]
  return compact.at === undefined ? [] : [t('pill.compactIn', { time: elapsedLabel(compact.at - now, t) })]
}

/**
 * Spell the status of an idle conversation.
 * @param status - what is planned and what has happened.
 * @param now - the time on the clock of the status.
 * @param t - copy.
 * @returns the text; without parts there is nothing to show.
 */
export function statusText(status: IdleStatus, now: number, t: IdleTranslate): StatusText {
  const { refresh, compact } = status
  const sent = refresh?.sent ?? 0
  return {
    parts: [
      ...cacheParts(status, now, t),
      ...sent > 0 ? [t('pill.refreshed', { count: sent })] : [],
      ...compactParts(status, now, t),
    ],
    details: [
      ...refresh?.nextAt === undefined ? [] : [t('pill.nextRefresh', { time: elapsedLabel(refresh.nextAt - now, t) })],
      ...refresh === undefined || refresh.cachedTokens === 0 ? [] : [t('pill.cachedTokens', { tokens: tokenLabel(refresh.cachedTokens) })],
      ...new Set([refresh?.stop, compact?.stop].flatMap(stop => stop === undefined ? [] : [stopLabel(stop, t)])),
    ],
  }
}
