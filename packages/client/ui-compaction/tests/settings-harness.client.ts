/** An in-memory settings document and model fixtures for the settings specs. */

import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import { makeTranslate, stubConfigForm, type StubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import type { CompactionControlSettings, CompactionModelFacts } from '@deepseek-ai/dsh-compaction-control/types'
import type { ModelProviderGroup } from '@deepseek-ai/dsh-api-settings-controller/types'
import type { SettingsFormPathOp } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { en as progressEn, type ProgressTranslate } from '../src/client/progress/locales.ts'
import { en, type CompactionSettingsTranslate } from '../src/client/settings/locales.ts'

export const t: CompactionSettingsTranslate = makeTranslate(en, commonEn)
export const progressT: ProgressTranslate = makeTranslate(progressEn, commonEn)

export const DEFAULTS: CompactionControlSettings = {
  summaryProvider: '', summaryModel: '', summaryEffort: '', summaryFallback: true,
  prompt: '', compactAt: '', providers: {},
  keepRecent: 'standard', keepUserMessages: 'standard', background: true, trimToolResults: true, display: 'stream',
}

/** A settings document that applies path edits and refuses stale revisions as the Host does. */
export interface MemoryForm extends StubConfigForm<CompactionControlSettings> {
  /** The accepted section. */
  readonly value: () => CompactionControlSettings
  /** Store an edit of another client; this client learns of it with its next refused write unless it is `announced`. */
  readonly storeElsewhere: (op: SettingsFormPathOp, announced?: boolean) => void
}

function applyOps(
  value: CompactionControlSettings, ops: readonly SettingsFormPathOp[], base: CompactionControlSettings,
): CompactionControlSettings {
  const next = structuredClone(value) as CompactionControlSettings & Record<string, unknown>
  for (const op of ops) {
    const last = op.path.at(-1)!
    let node: Record<string, unknown> = next
    for (const key of op.path.slice(0, -1)) node = (node[key] ??= {}) as Record<string, unknown>
    if (op.op === 'set') node[last] = op.value
    else if (op.path.length === 1) node[last] = structuredClone(base[last as keyof CompactionControlSettings])
    else Reflect.deleteProperty(node, last)
  }
  return next
}

/**
 * Serve one settings document.
 * @param value - fields that differ from the shipped defaults.
 * @param base - fields the deployment sets.
 */
export function memoryForm(value: Partial<CompactionControlSettings> = {}, base: Partial<CompactionControlSettings> = {}): MemoryForm {
  const form = stubConfigForm<CompactionControlSettings>()
  const layer = { ...DEFAULTS, ...base }
  let current = { ...layer, ...value }
  let revision = 1
  form.publish({ status: 'ready', value: current, base: layer, user: {}, revision, writable: true })
  const accept = (ops: readonly SettingsFormPathOp[]): void => {
    current = applyOps(current, ops, layer)
    revision += 1
  }
  form.mutate.mockImplementation((ops, expectedRevision = revision) => {
    const fresh = expectedRevision === revision
    if (fresh) accept(ops)
    form.publish({ value: current, revision })
    return Promise.resolve(fresh)
  })
  return {
    ...form,
    value: () => current,
    storeElsewhere: (op, announced = false) => {
      accept([op])
      if (announced) form.publish({ value: current, revision })
    },
  }
}

export const GROUPS: readonly ModelProviderGroup[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    models: [
      { id: 'gpt-5.6', name: 'GPT-5.6', reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] } },
      { id: 'gpt-5.6-mini', name: 'GPT-5.6 mini' },
    ],
  },
  { id: 'local/ollama', name: 'Ollama', models: [{ id: 'qwen3:8b', name: 'Qwen3 8B' }] },
]

/** A 400K window with 32K reserved for the reply. */
export const MINI: CompactionModelFacts = {
  model: 'gpt-5.6-mini', name: 'GPT-5.6 mini', contextWindow: 400_000, reservedOutputTokens: 32_000,
  defaultThresholdTokens: 256_000, maxThresholdTokens: 361_770,
}

/** A 1M window. */
export const LARGE: CompactionModelFacts = {
  model: 'gpt-5.6', name: 'GPT-5.6', contextWindow: 1_000_000, reservedOutputTokens: 64_000,
  defaultThresholdTokens: 256_000, maxThresholdTokens: 936_000,
}

/** A 200K window, where the room beside the reply decides. */
export const MEDIUM: CompactionModelFacts = {
  model: 'gpt-5.6-nano', contextWindow: 200_000, reservedOutputTokens: 32_000, defaultThresholdTokens: 151_200, maxThresholdTokens: 161_770,
}

/** Room for a summary, but too little for the shipped policy. */
export const SMALL: CompactionModelFacts = { model: 'small', contextWindow: 36_000, reservedOutputTokens: 8_000, maxThresholdTokens: 9_654 }

/** No room for a reply and a summary. */
export const TINY: CompactionModelFacts = { model: 'tiny', contextWindow: 16_000, reservedOutputTokens: 16_000 }

/** The adapter declares no window. */
export const UNKNOWN: CompactionModelFacts = { model: 'unknown' }
