/** Durations, sizes, and rule values in the user's language. */

import { parseDuration, UNLIMITED } from '@deepseek-ai/dsh-idle-context/plan'
import type { IdleStop, ResolvedIdleRule } from '@deepseek-ai/dsh-idle-context/types'
import { sizeLabel } from '../sizes.ts'
import type { IdleField } from './rules.ts'
import type { IdleTranslate } from './locales.ts'

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** Values offered without typing, for each field whose menu also has a field for another one. */
export const PRESETS = {
  cacheLifetime: ['5m', '10m', '30m', '1h', '24h'],
  refreshLead: ['30s', '1m', '2m', '5m'],
  refreshFor: ['1h', '2h', '4h', '8h', UNLIMITED],
  refreshLimit: ['0', '1', '3', '5', '10'],
  refreshMinContext: ['0', '20k', '50k', '100k', '200k'],
  compactAfter: ['20m', '30m', '55m', '1h', '2h', '4h'],
  compactMinContext: ['0', '50k', '100k', '200k'],
} as const satisfies Partial<Record<IdleField, readonly string[]>>

/** A field with {@link PRESETS}. */
export type ValueField = keyof typeof PRESETS

/**
 * Spell a duration with its largest whole unit, such as "1 h" or "55 min".
 * @param ms - milliseconds.
 * @param t - copy.
 * @returns the text.
 */
export function durationLabel(ms: number, t: IdleTranslate): string {
  if (ms % DAY === 0) return t('unit.days', { count: ms / DAY })
  if (ms % HOUR === 0) return t('unit.hours', { count: ms / HOUR })
  if (ms % MINUTE === 0) return t('unit.minutes', { count: ms / MINUTE })
  return ms < MINUTE ? t('unit.seconds', { count: Math.round(ms / SECOND) }) : elapsedLabel(ms, t)
}

/**
 * Spell the time that is left or has passed, down to minutes, and to seconds in the last minute.
 * @param ms - milliseconds; a negative time reads as zero.
 * @param t - copy.
 * @returns the text.
 */
export function elapsedLabel(ms: number, t: IdleTranslate): string {
  if (ms < MINUTE) return t('unit.seconds', { count: Math.max(0, Math.ceil(ms / SECOND)) })
  const minutes = Math.floor(ms / MINUTE)
  if (minutes < 60) return t('unit.minutes', { count: minutes })
  const hours = Math.floor(minutes / 60)
  return minutes % 60 === 0 ? t('unit.hours', { count: hours }) : t('unit.hoursMinutes', { hours, minutes: minutes % 60 })
}

/**
 * Spell one value of a rule.
 * @param field - the field.
 * @param value - its stored value.
 * @param t - copy.
 * @returns the text; a value in an unknown spelling is its own text.
 */
export function valueLabel(field: IdleField, value: ResolvedIdleRule[IdleField], t: IdleTranslate): string {
  if (typeof value === 'boolean') return t(value ? 'on' : 'off')
  const text = String(value)
  switch (field) {
    case 'afterMiss': return t(text === 'stop' ? 'afterMiss.stop' : 'afterMiss.continue')
    case 'refreshLimit': return text === '0' ? t('refreshLimit.none') : t('refreshLimit.times', { count: text })
    case 'refreshMinContext':
    case 'compactMinContext': return text === '0' ? t('minContext.any') : sizeLabel(text)
    default: {
      if (text === '') return t('auto')
      if (text === UNLIMITED) return t('refreshFor.unlimited')
      const ms = parseDuration(text)
      return ms === undefined ? text : durationLabel(ms, t)
    }
  }
}

/**
 * List the offered values of a field.
 * @param field - the field.
 * @param t - copy.
 * @returns menu rows whose ids are the stored texts.
 */
export function presetItems(field: ValueField, t: IdleTranslate): { id: string; label: string }[] {
  return PRESETS[field].map(value => ({
    id: value, label: valueLabel(field, value, t),
  }))
}

/**
 * Say why a feature does nothing for a conversation.
 * @param stop - the reason.
 * @param t - copy.
 * @returns one sentence.
 */
export function stopLabel(stop: IdleStop, t: IdleTranslate): string {
  return t(`stop.${stop}`)
}
