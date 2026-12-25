/** Checks of a typed rule value, with the ranges that the Host accepts. */

import { parseCompactAt } from '@deepseek-ai/dsh-compaction/compact-at'
import { MAX_REFRESH_LIMIT, parseDuration } from '@deepseek-ai/dsh-idle-context/plan'
import { durationLabel, type ValueField } from './labels.ts'
import type { IdleTranslate } from './locales.ts'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

/** Shortest and longest accepted duration of each field; the Host refuses others. */
const DURATIONS = {
  cacheLifetime: { least: MINUTE, most: 7 * DAY },
  refreshLead: { least: 5_000, most: DAY },
  refreshFor: { least: MINUTE, most: 7 * DAY },
  compactAfter: { least: MINUTE, most: 7 * DAY },
} as const

/** What a field holds. */
export type ValueKind = 'duration' | 'size' | 'count'

/**
 * Tell what a field holds.
 * @param field - the field.
 * @returns the kind, which decides the example in its empty text field.
 */
export function kindOf(field: ValueField): ValueKind {
  if (field === 'refreshLimit') return 'count'
  return field in DURATIONS ? 'duration' : 'size'
}

/**
 * Check a typed value.
 * @param field - the field it is typed for.
 * @param text - the typed text; blank makes no choice and is accepted.
 * @param t - copy.
 * @returns what is wrong with it; `undefined` for a value that the Host accepts.
 */
export function valueProblem(field: ValueField, text: string, t: IdleTranslate): string | undefined {
  const value = text.trim()
  if (value === '') return undefined
  switch (field) {
    case 'refreshLimit':
      return /^\d{1,4}$/.test(value) && Number(value) <= MAX_REFRESH_LIMIT ? undefined : t('invalid.count', { max: MAX_REFRESH_LIMIT })
    case 'refreshMinContext':
    case 'compactMinContext':
      return value === '0' || parseCompactAt(value) !== null ? undefined : t('invalid.size')
    default: {
      const { least, most } = DURATIONS[field]
      const ms = parseDuration(value)
      if (ms !== undefined && ms >= least && ms <= most) return undefined
      return t('invalid.duration', { range: t('invalid.range', { from: durationLabel(least, t), to: durationLabel(most, t) }) })
    }
  }
}
