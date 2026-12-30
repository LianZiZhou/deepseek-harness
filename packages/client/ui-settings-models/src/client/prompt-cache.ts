/** The choices a provider's prompt cache offers and what each group of its models gets under one of them. */

import type { LlmPromptCacheGroup } from '@deepseek-ai/dsh-api-remotes/client'
import type { ModelsKey } from './locales.ts'

/** Section copy lookup. */
type Translate = (key: ModelsKey) => string

/** One setting of the lifetime control. */
export type CacheChoice = 'none' | 'short' | 'long' | 'custom'

/** Units a custom lifetime can be written in, as the endpoint spells them. */
export const CACHE_UNITS = ['s', 'm', 'h', 'd'] as const

/** One unit of {@link CACHE_UNITS}. */
export type CacheUnit = typeof CACHE_UNITS[number]

const UNIT_NAMES = { s: 'second', m: 'minute', h: 'hour', d: 'day' } as const satisfies Record<CacheUnit, string>

/** A lifetime split into the two fields that edit it; the amount is the typed text and may be invalid. */
export interface CacheDuration {
  readonly amount: string
  readonly unit: CacheUnit
}

/**
 * Split a stored or half-typed lifetime.
 * @param value - text such as `45m`.
 * @returns the amount and unit, or `undefined` when the text does not end in a unit.
 */
export function parseCacheDuration(value: string): CacheDuration | undefined {
  const unit = CACHE_UNITS.find(candidate => value.endsWith(candidate))
  return unit === undefined ? undefined : { amount: value.slice(0, -1), unit }
}

/**
 * Whether a drafted `cacheRetention` can be saved.
 * @param value - the drafted value; `undefined` keeps the default.
 * @returns whether the adapter accepts it.
 */
export function cacheLifetimeValid(value: unknown): boolean {
  return value === undefined || value === 'none' || value === 'short' || value === 'long'
    || (typeof value === 'string' && /^[1-9]\d*[smhd]$/.test(value))
}

/**
 * Spell a lifetime in the interface language.
 * @param value - lifetime such as `45m`.
 * @param t - section copy.
 * @returns text such as `45 minutes`, or the value itself when it is no lifetime.
 */
export function cacheDurationLabel(value: string, t: Translate): string {
  const duration = parseCacheDuration(value)
  if (duration === undefined || !cacheLifetimeValid(value)) return value
  return new Intl.NumberFormat(t('formatLocale'), { style: 'unit', unit: UNIT_NAMES[duration.unit], unitDisplay: 'long' })
    .formatToParts(Number(duration.amount))
    .filter(part => part.type !== 'literal')
    // Intl puts no space before a Chinese or Japanese unit; the rest of the interface does.
    .map(part => part.type === 'unit' ? ` ${part.value}` : part.value)
    .join('')
}

/**
 * Name a unit for the unit picker.
 * @param unit - the unit.
 * @param t - section copy.
 * @returns the unit's name without a number.
 */
export function cacheUnitLabel(unit: CacheUnit, t: Translate): string {
  const parts = new Intl.NumberFormat(t('formatLocale'), { style: 'unit', unit: UNIT_NAMES[unit], unitDisplay: 'long' }).formatToParts(45)
  return parts.find(part => part.type === 'unit')?.value ?? unit
}

/**
 * The setting a stored value selects.
 * @param value - the value in effect; `undefined` is the provider's default.
 * @returns the matching choice.
 */
export function cacheChoice(value: unknown): CacheChoice {
  if (value === undefined || value === 'short') return 'short'
  return value === 'none' || value === 'long' ? value : 'custom'
}

/**
 * The settings a provider's models can follow, shortest lifetime first.
 * @param groups - the route's prompt-cache groups.
 * @returns the choices; empty when the provider alone decides.
 */
export function cacheChoices(groups: readonly LlmPromptCacheGroup[]): CacheChoice[] {
  const choices: CacheChoice[] = [
    ...groups.some(group => group.optional) ? ['none' as const] : [],
    'short',
    ...groups.some(group => group.extended !== undefined) ? ['long' as const] : [],
    ...groups.some(group => group.custom) ? ['custom' as const] : [],
  ]
  return choices.length === 1 ? [] : choices
}

/** What one group of models gets under the current setting. */
export interface CacheOutcome {
  /** `off`: not cached; `automatic`: the vendor picks an unpublished lifetime; otherwise the lifetime. */
  readonly kind: 'off' | 'automatic' | 'lifetime'
  /** The lifetime, for `lifetime`. */
  readonly duration?: string
  /** Price of a cache write as a multiple of the input price, when the vendor publishes one. */
  readonly writeCost?: number
  /** Whether the setting decides this outcome; `false` marks a group that ignores it. */
  readonly follows: boolean
  /** Lifetimes the vendor documents, when a custom value is none of them. */
  readonly unlisted?: readonly string[]
}

/**
 * Resolve what one group of models gets.
 * @param group - the group.
 * @param value - the value in effect.
 * @returns the outcome to show on the group's row.
 */
export function cacheOutcome(group: LlmPromptCacheGroup, value: unknown): CacheOutcome {
  const { standard, extended } = group
  const fallback = (follows: boolean): CacheOutcome =>
    standard === undefined ? { kind: 'automatic', follows } : { kind: 'lifetime', ...standard, follows }
  switch (cacheChoice(value)) {
    case 'none': return group.optional ? { kind: 'off', follows: true } : fallback(false)
    case 'short': return fallback(extended !== undefined || group.custom || group.optional)
    case 'long': return extended === undefined ? fallback(false) : { kind: 'lifetime', ...extended, follows: true }
    case 'custom': {
      if (!group.custom || typeof value !== 'string') return fallback(false)
      const listed = [standard, extended].flatMap(lifetime => lifetime === undefined ? [] : [lifetime])
      const match = listed.find(lifetime => lifetime.duration === value)
      if (match !== undefined) return { kind: 'lifetime', ...match, follows: true }
      return { kind: 'lifetime', duration: value, follows: true, unlisted: listed.map(lifetime => lifetime.duration) }
    }
  }
}

/**
 * Name an outcome.
 * @param outcome - the outcome.
 * @param t - section copy.
 * @returns the lifetime, or the word for no cache or a vendor-managed one.
 */
export function cacheOutcomeLabel(outcome: CacheOutcome, t: Translate): string {
  if (outcome.kind === 'off') return t('cacheOff')
  return outcome.duration === undefined ? t('cacheAutomatic') : cacheDurationLabel(outcome.duration, t)
}

/**
 * One phrase for a provider's cache on its list row.
 * @param groups - the route's prompt-cache groups.
 * @param value - the value in effect.
 * @param t - section copy.
 * @returns text such as `Cache 5 minutes / 24 hours`, naming each lifetime once.
 */
export function cacheSummary(groups: readonly LlmPromptCacheGroup[], value: unknown, t: Translate): string {
  if (value === 'none' && groups.some(group => group.optional)) return t('providerCacheOff')
  // Models with a vendor-managed cache add nothing beside models with a known lifetime.
  const lifetimes = new Set(groups.flatMap((group) => {
    const { duration } = cacheOutcome(group, value)
    return duration === undefined ? [] : [cacheDurationLabel(duration, t)]
  }))
  return lifetimes.size === 0 ? t('providerCacheAutomatic') : t('providerCache').replace('{lifetime}', () => [...lifetimes].join(' / '))
}
