/** Checks that the settings schema cannot express, and the rule that valid settings give one model. */

import type { Volatile } from '@deepseek-ai/cordis'
import { parseCompactAt } from '@deepseek-ai/dsh-compaction/compact-at'
import { MAX_REFRESH_LIMIT, parseDuration, resolveIdleRule, UNLIMITED } from './plan.ts'
import type { IdleContextSettings, IdleRule, ResolvedIdleRule } from './types.ts'

/** The stored fields, each behind the live reference the Loader updates. */
export type LiveSettings = { readonly [Key in keyof IdleContextSettings]: Volatile<IdleContextSettings[Key]> }

const MINUTE_MS = 60_000
const DAY_MS = 24 * 60 * MINUTE_MS

/** Accepted range of each duration field, in milliseconds and as the message names it. */
const DURATIONS = {
  cacheLifetime: { least: MINUTE_MS, most: 7 * DAY_MS, range: 'from 1m to 7d' },
  refreshLead: { least: 5_000, most: DAY_MS, range: 'from 5s to 1d' },
  refreshFor: { least: MINUTE_MS, most: 7 * DAY_MS, range: `from 1m to 7d, or ${UNLIMITED}` },
  compactAfter: { least: MINUTE_MS, most: 7 * DAY_MS, range: 'from 1m to 7d' },
} as const

/** Read an own entry, so an id such as `constructor` never reads an inherited member. */
function own<T>(entries: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return entries !== undefined && Object.hasOwn(entries, key) ? entries[key] : undefined
}

/** Refuse a rule with a value that no plan could follow. */
function assertRule(path: string, rule: IdleRule | undefined): void {
  if (rule === undefined) return
  for (const [field, { least, most, range }] of Object.entries(DURATIONS)) {
    const value = rule[field as keyof typeof DURATIONS]
    if (value === undefined || value === '' || (field === 'refreshFor' && value === UNLIMITED)) continue
    const ms = parseDuration(value)
    if (ms !== undefined && ms >= least && ms <= most) continue
    throw new Error(`${path}.${field} is ${JSON.stringify(value)}, which is not a duration ${range}. `
      + 'Write a number with s, m, h, or d, such as 5m or 1h, or an empty value for the automatic choice.')
  }
  for (const field of ['refreshMinContext', 'compactMinContext'] as const) {
    const value = rule[field]
    if (value === undefined || value === '0') continue
    const size = parseCompactAt(value)
    if (size !== null && size !== undefined) continue
    throw new Error(`${path}.${field} is ${JSON.stringify(value)}, which is not a conversation size. `
      + 'Use a token count of at least 10k, such as 100k, a percentage from 5% to 100%, or 0 for every conversation.')
  }
  const { refreshLimit } = rule
  if (refreshLimit !== undefined && (!Number.isInteger(refreshLimit) || refreshLimit < 0 || refreshLimit > MAX_REFRESH_LIMIT)) {
    throw new Error(`${path}.refreshLimit is ${String(refreshLimit)}. Use a whole number from 0 to ${String(MAX_REFRESH_LIMIT)}; 0 sets no number.`)
  }
}

/**
 * Refuse settings that this service could not apply.
 * @param settings - schema-valid settings, as stored or about to be stored.
 * @throws {Error} naming the first field at fault and the values it accepts.
 */
export function assertSettings(settings: LiveSettings): void {
  assertRule('rule', settings.rule.get())
  for (const [id, { rule, models }] of Object.entries(settings.providers.get())) {
    const path = `providers[${JSON.stringify(id)}]`
    assertRule(`${path}.rule`, rule)
    for (const [model, override] of Object.entries({ ...models })) {
      assertRule(`${path}.models[${JSON.stringify(model)}]`, override)
    }
  }
}

/**
 * Read the rule of one model.
 * @param settings - the live settings.
 * @param target - exact provider and model ids of a request.
 * @returns every field from the model, else its provider, else every model, else the shipped default.
 */
export function ruleFor(
  settings: LiveSettings,
  target: { readonly provider: string; readonly model: string },
): ResolvedIdleRule {
  const provider = own(settings.providers.get(), target.provider)
  return resolveIdleRule(own(provider?.models, target.model), provider?.rule, settings.rule.get())
}
