/** Example models and conversations of the preview. */

import type { CompactionModelFacts } from '@deepseek-ai/dsh-compaction-control/types'
import { parseDuration, type IdleFacts } from '@deepseek-ai/dsh-idle-context/plan'
import type { IdleScope } from './rules.ts'

/** A model whose cache the preview can show. */
export interface PreviewModel {
  readonly id: string
  readonly name: string
  readonly facts: Omit<IdleFacts, 'contextTokens'>
}

/** Published cache lifetimes and write prices of common models. */
export const EXAMPLE_MODELS = [
  { id: 'claude-5m', name: 'Claude', facts: { lifetimeMs: 300_000, writeCost: 1.25, repeatable: true, contextWindow: 1_000_000 } },
  { id: 'gpt-30m', name: 'GPT', facts: { lifetimeMs: 1_800_000, writeCost: 1.25, repeatable: true, contextWindow: 1_000_000 } },
  { id: 'claude-1h', name: 'Claude', facts: { lifetimeMs: 3_600_000, writeCost: 2, repeatable: true, contextWindow: 1_000_000 } },
  { id: 'gpt-12h', name: 'GPT', facts: { lifetimeMs: 43_200_000, writeCost: 2.5, repeatable: true, contextWindow: 1_000_000 } },
] as const satisfies readonly PreviewModel[]

/** Conversation sizes, in tokens. */
export const EXAMPLE_SIZES = [50_000, 200_000, 500_000] as const

/**
 * Describe the model that a scope means.
 * @param scope - the open rule.
 * @param models - the models of its provider, once they were read.
 * @returns the model itself, or the provider's first one with a known cache; `undefined` when nothing is known.
 */
export function scopeModel(scope: IdleScope, models: readonly CompactionModelFacts[] | undefined): PreviewModel | undefined {
  const { provider, model } = scope
  if (provider === undefined) return undefined
  const found = models?.find(candidate => model === undefined ? candidate.promptCache !== undefined : candidate.model === model)
  if (found === undefined) return undefined
  const { promptCache: cache, contextWindow } = found
  const lifetimeMs = cache?.kind === 'timed' ? parseDuration(cache.duration) : undefined
  return {
    id: 'scope',
    name: found.name ?? found.model,
    facts: {
      repeatable: !(cache?.kind === 'timed' && cache.reasoningBudget === true),
      ...cache?.kind === 'off' ? { cacheOff: true } : {},
      ...lifetimeMs === undefined ? {} : { lifetimeMs },
      ...cache?.kind === 'timed' && cache.writeCost !== undefined ? { writeCost: cache.writeCost } : {},
      ...contextWindow === undefined ? {} : { contextWindow },
    },
  }
}
