/** Ready-made balances between cost and what stays, and the choices each one makes. */

import type { CompactionBalance } from '@deepseek-ai/dsh-compaction/control'

/** The shipped balance, which stands in until the Host answered. */
export const DEFAULT_BALANCE: CompactionBalance = {
  keepRecent: 'standard', keepUserMessages: 'standard', background: true, trimToolResults: true,
}

/** What a preset sets; sizes of single providers and models are not part of it. */
export interface BalanceChoice extends CompactionBalance {
  /** Size for models without one of their own; `''` is the default. */
  readonly compactAt: string
}

/** The presets, the shipped one first. */
export const BALANCE_PRESETS = {
  balanced: { ...DEFAULT_BALANCE, compactAt: '' },
  cheaper: { ...DEFAULT_BALANCE, compactAt: '150k', keepRecent: 'less' },
  faithful: { ...DEFAULT_BALANCE, compactAt: '', keepUserMessages: 'more', background: false },
} as const satisfies Record<string, BalanceChoice>

/** Name of a preset. */
export type BalancePreset = keyof typeof BALANCE_PRESETS

/** Preset names in display order. */
export const BALANCE_PRESET_NAMES = Object.keys(BALANCE_PRESETS) as readonly BalancePreset[]

/**
 * Find the preset that a choice matches.
 * @param choice - the staged choice.
 * @returns its name; `undefined` for a choice of the user's own.
 */
export function presetOfBalance(choice: BalanceChoice): BalancePreset | undefined {
  return BALANCE_PRESET_NAMES.find((name) => {
    const preset: BalanceChoice = BALANCE_PRESETS[name]
    return (Object.keys(preset) as (keyof BalanceChoice)[]).every(field => preset[field] === choice[field])
  })
}
