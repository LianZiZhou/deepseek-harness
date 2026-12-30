/** Rules as the settings store them: where a rule applies, what it takes from the levels above, and the writes that change it. */

import type { SettingsFormPathOp } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { resolveIdleRule } from '@deepseek-ai/dsh-idle-context/plan'
import type { IdleContextSettings, IdleRule, ResolvedIdleRule } from '@deepseek-ai/dsh-idle-context/types'

/** What one rule applies to: every model, one provider's models, or one model. */
export interface IdleScope {
  /** Absent for the rule of every model. */
  readonly provider?: string
  /** Exact model id; only with a provider. */
  readonly model?: string
}

/** The rule of every model. */
export const EVERY_MODEL: IdleScope = {}

/** Name of one rule field. */
export type IdleField = keyof ResolvedIdleRule

/** The parts of the settings that hold rules. */
export type IdleRules = Pick<IdleContextSettings, 'rule' | 'providers'>

/** Read an own member, so an id such as `constructor` never reads an inherited one. */
function own<T>(entries: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return entries !== undefined && Object.hasOwn(entries, key) ? entries[key] : undefined
}

/**
 * Name a scope for keys and menu rows; ids can hold any separator.
 * @param scope - the scope.
 * @returns text that differs for every scope.
 */
export function scopeKey(scope: IdleScope): string {
  const { provider, model } = scope
  return JSON.stringify([provider ?? null, model ?? null])
}

/**
 * Read the fields one scope sets itself.
 * @param rules - the stored rules.
 * @param scope - the scope.
 * @returns its own fields; an empty rule when it sets none.
 */
export function ownRule(rules: IdleRules, scope: IdleScope): IdleRule {
  const { provider, model } = scope
  if (provider === undefined) return rules.rule
  const stored = own(rules.providers, provider)
  return (model === undefined ? stored?.rule : own(stored?.models, model)) ?? {}
}

/**
 * Resolve what a scope would follow without fields of its own.
 * @param rules - the stored rules.
 * @param scope - the scope.
 * @returns the rule of the less specific levels and the shipped defaults.
 */
export function inheritedRule(rules: IdleRules, scope: IdleScope): ResolvedIdleRule {
  const { provider, model } = scope
  if (provider === undefined) return resolveIdleRule()
  return model === undefined ? resolveIdleRule(rules.rule) : resolveIdleRule(ownRule(rules, { provider }), rules.rule)
}

/**
 * Resolve the rule of a scope.
 * @param rules - the stored rules.
 * @param scope - the scope.
 * @returns every field with its value.
 */
export function effectiveRule(rules: IdleRules, scope: IdleScope): ResolvedIdleRule {
  return resolveIdleRule(ownRule(rules, scope), inheritedRule(rules, scope))
}

/**
 * List the providers and models that set at least one field.
 * @param rules - the stored rules.
 * @returns the scopes in stored order, each provider before its models.
 */
export function ownScopes(rules: IdleRules): IdleScope[] {
  const sets = (rule: IdleRule | undefined): boolean => Object.values<unknown>({ ...rule }).some(value => value !== undefined)
  return Object.entries(rules.providers).flatMap(([provider, { rule, models }]): IdleScope[] => [
    ...sets(rule) ? [{ provider }] : [],
    ...Object.entries({ ...models }).flatMap(([model, override]) => sets(override) ? [{ provider, model }] : []),
  ])
}

/** Path of a scope's rule inside the settings; an id is one element whatever it contains. */
function rulePath({ provider, model }: IdleScope): readonly string[] {
  if (provider === undefined) return ['rule']
  return model === undefined ? ['providers', provider, 'rule'] : ['providers', provider, 'models', model]
}

/**
 * Build the write that sets or clears one field of a scope.
 * @param rules - the stored rules.
 * @param scope - the scope to change.
 * @param field - the field.
 * @param value - its value; `undefined` takes the field from the less specific level again.
 * @returns the edits; none when nothing changes.
 */
export function fieldWrite<Field extends IdleField>(
  rules: IdleRules, scope: IdleScope, field: Field, value: ResolvedIdleRule[Field] | undefined,
): SettingsFormPathOp[] {
  if (ownRule(rules, scope)[field] === value) return []
  const path = [...rulePath(scope), field]
  return value === undefined ? [{ op: 'unset', path }] : [{ op: 'set', path, value }]
}

/**
 * Build the write that removes every field of a scope.
 * @param rules - the stored rules.
 * @param scope - the scope to clear.
 * @returns the edits; none for a scope without fields.
 */
export function clearWrite(rules: IdleRules, scope: IdleScope): SettingsFormPathOp[] {
  return Object.keys(ownRule(rules, scope)).map(field => ({ op: 'unset', path: [...rulePath(scope), field] }))
}
