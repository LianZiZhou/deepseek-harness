/** The drafted row of a model chosen from the models.dev catalog. */

import type { LlmModelDefaults, ModelCatalogEntry } from '@deepseek-ai/dsh-api-remotes/client'
import type { DeepSeekModelDraft } from './DeepSeekModelsEditor.tsx'

/** The levels a row declares for models.dev effort values, each sent as models.dev spells it; Off is spelled `none`. */
function effortLevels(efforts: readonly string[], levels: readonly string[]): Record<string, string> | undefined {
  const declared = levels
    .map(level => [level, level === 'off' ? 'none' : level] as const)
    .filter(([, wire]) => efforts.includes(wire))
  return declared.some(([level]) => level !== 'off') ? Object.fromEntries(declared) : undefined
}

/**
 * Draft a row from a catalog entry. Input types and reasoning the row inherits stay undeclared, so the installed
 * catalog keeps answering for them.
 * @param entry - the chosen model.
 * @param defaults - what a row with this id inherits, when the Host answered.
 * @param levels - the reasoning levels the route's rows may declare.
 * @returns the row; only the id and name for an entry whose parameters the Host has not downloaded.
 */
export function catalogRow(
  entry: ModelCatalogEntry, defaults: LlmModelDefaults | undefined, levels: readonly string[],
): DeepSeekModelDraft {
  const { id, name, parameters } = entry
  if (parameters === undefined) return { id, name }
  const efforts = defaults?.reasoning === true || !parameters.reasoning
    ? undefined
    : effortLevels(parameters.efforts ?? [], levels)
  return {
    id,
    name,
    contextWindow: parameters.contextWindow,
    maxTokens: parameters.maxTokens,
    ...defaults?.inputModalities === undefined ? { input: parameters.image ? ['text', 'image'] : ['text'] } : {},
    ...efforts === undefined ? {} : { reasoningEfforts: efforts },
  }
}
