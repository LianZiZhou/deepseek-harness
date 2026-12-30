/** Checks that the settings schema cannot express, and the preferences that valid settings mean. */

import type { Volatile } from '@deepseek-ai/cordis'
import { DEFAULT_COMPACTION_GUIDANCE, parseCompactAt } from '@deepseek-ai/dsh-compaction'
import type { CompactAt, CompactionBalance, CompactionSummaryPreference } from '@deepseek-ai/dsh-compaction'
import type { CompactionControlSettings, ProviderCompactAt } from './types.ts'

/** The stored fields, each behind the live reference the Loader updates. */
export type LiveSettings = { readonly [Key in keyof CompactionControlSettings]: Volatile<CompactionControlSettings[Key]> }

/** Read an own entry, so an id such as `constructor` never reads an inherited member. */
function own<T>(entries: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return entries !== undefined && Object.hasOwn(entries, key) ? entries[key] : undefined
}

/** Refuse one stored size that is not a compact-at value. */
function assertCompactAt(field: string, value: string | undefined): void {
  if (parseCompactAt(value ?? '') !== null) return
  throw new Error(`${field} is ${JSON.stringify(value)}, which is not a compact-at size. `
    + 'Use a token count of at least 10k, such as 272k or 200000, a percentage from 5% to 100%, or an empty value for no choice.')
}

/** Refuse a provider's sizes, naming the provider and model as the settings store them. */
function assertProvider(provider: string, sizes: ProviderCompactAt): void {
  const field = `providers[${JSON.stringify(provider)}]`
  assertCompactAt(`${field}.compactAt`, sizes.compactAt)
  for (const [model, value] of Object.entries({ ...sizes.models })) {
    assertCompactAt(`${field}.models[${JSON.stringify(model)}]`, value)
  }
}

/**
 * Refuse settings that this service could not apply.
 * @param settings - schema-valid settings, as stored or about to be stored.
 * @param maxPromptLength - most characters the summary prompt may have.
 * @throws {Error} naming the first field at fault and the values it accepts.
 */
export function assertSettings(settings: LiveSettings, maxPromptLength: number): void {
  const provider = settings.summaryProvider.get()
  const model = settings.summaryModel.get()
  if ((provider === '') !== (model === '')) {
    const [set, empty] = provider === '' ? ['summaryModel', 'summaryProvider'] : ['summaryProvider', 'summaryModel']
    throw new Error(`${set} is set but ${empty} is empty. Set both to choose the summary model, or clear both to use the conversation's own model.`)
  }
  const { length } = settings.prompt.get()
  if (length > maxPromptLength) {
    throw new Error(`prompt has ${String(length)} characters; the limit is ${String(maxPromptLength)}.`)
  }
  assertCompactAt('compactAt', settings.compactAt.get())
  for (const [id, sizes] of Object.entries(settings.providers.get())) assertProvider(id, sizes)
}

/**
 * Read how summaries are written.
 * @param settings - the live settings.
 * @returns the summary model when one is chosen, the fallback choice, and guidance that differs from the shipped text.
 */
export function readSummaryPreference(settings: LiveSettings): CompactionSummaryPreference {
  const provider = settings.summaryProvider.get()
  const model = settings.summaryModel.get()
  const reasoningEffort = settings.summaryEffort.get()
  const guidance = settings.prompt.get().trim()
  const route = { provider, model, ...reasoningEffort === '' ? {} : { reasoningEffort } }
  return {
    ...provider === '' || model === '' ? {} : { route },
    fallback: settings.summaryFallback.get(),
    ...guidance === '' || guidance === DEFAULT_COMPACTION_GUIDANCE ? {} : { guidance },
  }
}

/**
 * Read what the user gives up for what.
 * @param settings - the live settings.
 * @returns the four choices as stored.
 */
export function readBalance(settings: LiveSettings): CompactionBalance {
  return {
    keepRecent: settings.keepRecent.get(),
    keepUserMessages: settings.keepUserMessages.get(),
    background: settings.background.get(),
    trimToolResults: settings.trimToolResults.get(),
  }
}

/**
 * Read the compact-at size of one model.
 * @param settings - the live settings.
 * @param target - exact provider and model ids of a request.
 * @returns the size of the model, else of its provider, else of every model; `undefined` when none is set.
 */
export function readCompactAt(
  settings: LiveSettings,
  target: { readonly provider: string; readonly model: string },
): CompactAt | undefined {
  const provider = own(settings.providers.get(), target.provider)
  for (const value of [own(provider?.models, target.model), provider?.compactAt, settings.compactAt.get()]) {
    const at = parseCompactAt(value ?? '')
    // Stored values are valid, so only `undefined` means that this level makes no choice.
    if (at !== undefined && at !== null) return at
  }
  return undefined
}
