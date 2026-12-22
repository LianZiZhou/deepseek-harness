/**
 * The pi-ai request settings a provider profile accepts: which fields the page edits, how each value is written, and
 * which drafted values cannot be saved. Bounds, choices, and defaults come from the adapter's own settings schema.
 */

import type { SettingsNamespaceView } from '@deepseek-ai/dsh-api-remotes/client'
import { formatCapacity, parseCapacity } from './DeepSeekModelsEditor.tsx'
import type { SettingsSchemaOperations } from './schema-operations.ts'
import type { ModelsKey } from './locales.ts'

/** A schema node as the settings schema service resolves it. */
type SchemaNode = NonNullable<ReturnType<SettingsSchemaOperations['nodeAtPath']>>

/** How a numeric field is typed: a stored value is the typed number times `scale`. */
export interface NumberFormat {
  /** Stored units in one typed unit. */
  readonly scale: number
  /** Copy key of the unit after the input. */
  readonly unit?: ModelsKey
  /** Whether counts are written with a K or M suffix. */
  readonly compact?: true
}

const SECONDS: NumberFormat = { scale: 1000, unit: 'optionUnitSeconds' }
const MEBIBYTES: NumberFormat = { scale: 1_048_576, unit: 'optionUnitMebibytes' }
const PIXELS: NumberFormat = { scale: 1, unit: 'optionUnitPixels' }
const TOKENS: NumberFormat = { scale: 1, unit: 'optionUnitTokens', compact: true }
const COUNT: NumberFormat = { scale: 1 }

/** One editable field of a provider profile. */
export interface RequestOption {
  /** Path inside the profile. */
  readonly path: readonly [string, ...string[]]
  /** Copy key of the field's name. */
  readonly label: ModelsKey
  /** Number spelling; absent for a field with fixed choices. */
  readonly number?: NumberFormat
}

/** Fields that belong together, folded under one heading. */
export interface RequestOptionGroup {
  readonly id: 'reasoning' | 'connection' | 'defaults' | 'images'
  /** Copy key of the heading. */
  readonly title: ModelsKey
  readonly options: readonly RequestOption[]
}

/** Every field group of a pi-ai profile, in display order. */
export const REQUEST_OPTION_GROUPS: readonly RequestOptionGroup[] = [
  {
    id: 'reasoning',
    title: 'optionsReasoning',
    options: [
      { path: ['reasoning'], label: 'optionReasoning' },
      { path: ['thinkingBudgets', 'minimal'], label: 'optionBudgetMinimal', number: TOKENS },
      { path: ['thinkingBudgets', 'low'], label: 'optionBudgetLow', number: TOKENS },
      { path: ['thinkingBudgets', 'medium'], label: 'optionBudgetMedium', number: TOKENS },
      { path: ['thinkingBudgets', 'high'], label: 'optionBudgetHigh', number: TOKENS },
    ],
  },
  {
    id: 'connection',
    title: 'optionsConnection',
    options: [
      { path: ['transport'], label: 'optionTransport' },
      { path: ['timeoutMs'], label: 'optionTimeout', number: SECONDS },
      { path: ['streamIdleTimeoutMs'], label: 'optionIdleTimeout', number: SECONDS },
      { path: ['websocketConnectTimeoutMs'], label: 'optionWebsocketTimeout', number: SECONDS },
    ],
  },
  {
    id: 'defaults',
    title: 'optionsDefaults',
    options: [
      { path: ['defaultContextWindow'], label: 'contextWindow', number: TOKENS },
      { path: ['defaultMaxTokens'], label: 'maxTokens', number: TOKENS },
      { path: ['defaultInput'], label: 'modelInputTypes' },
    ],
  },
  {
    id: 'images',
    title: 'optionsImages',
    options: [
      { path: ['maxRequestImages'], label: 'optionMaxImages', number: COUNT },
      { path: ['maxRequestImageBytes'], label: 'optionMaxImageBytes', number: MEBIBYTES },
      { path: ['requestImageMaxBytes'], label: 'optionImageBytes', number: MEBIBYTES },
      { path: ['requestImageMaxDimension'], label: 'optionImageDimension', number: PIXELS },
      { path: ['requestImagePixelBudget'], label: 'optionImagePixels', number: { ...PIXELS, compact: true } },
      { path: ['requestImageBudgetCount'], label: 'optionImageShare', number: COUNT },
      { path: ['imageOffloadCountQuantum'], label: 'optionImageOffload', number: COUNT },
    ],
  },
]

/** Input-type choices as the select stores them, each a comma-joined `defaultInput` list. */
export const INPUT_CHOICES = ['text', 'text,image'] as const

/**
 * Spell a stored number the way its field is typed.
 * @param value - stored number, or half-typed text.
 * @param format - the field's number spelling.
 * @returns the field text; empty for an unset value.
 */
export function numberText(value: unknown, format: NumberFormat): string {
  if (typeof value === 'string') return value
  if (typeof value !== 'number') return ''
  if (format.compact === true) return formatCapacity(value)
  return String(Number((value / format.scale).toFixed(3)))
}

/**
 * Read a field's text back into the value to draft.
 * @param text - the typed text.
 * @param format - the field's number spelling.
 * @returns `undefined` for a blank field, the stored number, or the text itself when it is no positive number.
 */
export function parseNumberText(text: string, format: NumberFormat): number | string | undefined {
  const trimmed = text.trim()
  if (trimmed.length === 0) return undefined
  if (format.compact === true) {
    const count = parseCapacity(trimmed)
    return count !== undefined && Number.isInteger(count) && count > 0 ? count : text
  }
  const value = /^\d+(?:\.\d+)?$/.test(trimmed) ? Math.round(Number(trimmed) * format.scale) : Number.NaN
  return value > 0 && (format.scale > 1 || !trimmed.includes('.')) ? value : text
}

/** The string constants a union node offers, in schema order. */
function choicesOfNode(node: SchemaNode | undefined): string[] {
  const branches = (node as { type?: string; list?: readonly { value?: unknown }[] } | undefined)
  if (branches?.type !== 'union') return []
  return (branches.list ?? []).map(branch => branch.value).filter((value): value is string => typeof value === 'string')
}

/** One profile compatibility switch and the values it takes. */
export interface CompatSwitch {
  readonly name: string
  /** `boolean` for an on/off switch, otherwise its string values. */
  readonly choices: 'boolean' | readonly string[]
}

/** Schema reads and drafted-value checks over one provider profile. */
export interface RequestOptionsSchema {
  /**
   * The value a field takes while it is unset.
   * @param path - field path inside the profile.
   * @returns the composition layer's value, else the schema default.
   */
  inherited: (path: readonly string[]) => unknown
  /**
   * The values a field with fixed choices takes.
   * @param path - field path inside the profile.
   * @returns the choices in schema order; empty for any other field.
   */
  choices: (path: readonly string[]) => string[]
  /**
   * The compatibility switches the page can edit.
   * @param offered - switch names the route's models read.
   * @returns the on/off and fixed-choice switches among them.
   */
  switches: (offered: readonly string[]) => CompatSwitch[]
  /**
   * The drafted fields that cannot be saved.
   * @param draft - the drafted user layer of the profile.
   * @returns each invalid field's path, joined with dots.
   */
  invalid: (draft: unknown) => ReadonlySet<string>
}

/**
 * Bind schema reads to one provider profile.
 * @param schema - settings schema operations.
 * @param root - the namespace's rehydrated schema.
 * @param namespace - the namespace that holds the profile.
 * @param settingsPath - path from the namespace's root to the profile.
 * @returns the reads and checks of that profile.
 */
export function requestOptionsSchema(
  schema: SettingsSchemaOperations,
  root: SchemaNode,
  namespace: SettingsNamespaceView,
  settingsPath: readonly string[],
): RequestOptionsSchema {
  const nodeOf = (path: readonly string[]): SchemaNode | undefined => schema.nodeAtPath(root, [...settingsPath, ...path])
  return {
    inherited: (path) => {
      const pinned = schema.getPath(namespace.base, [...settingsPath, ...path])
      const fallback: unknown = nodeOf(path)?.meta.default
      return pinned ?? fallback
    },
    choices: path => choicesOfNode(nodeOf(path)),
    switches: offered => offered.flatMap((name): CompatSwitch[] => {
      const node = nodeOf(['compat', name])
      if (node?.type === 'boolean') return [{ name, choices: 'boolean' }]
      const choices = choicesOfNode(node)
      return choices.length === 0 ? [] : [{ name, choices }]
    }),
    invalid: draft => new Set(REQUEST_OPTION_GROUPS.flatMap(group => group.options).flatMap((option) => {
      const value = schema.getPath(draft, option.path)
      const node = nodeOf(option.path)
      return value === undefined || node === undefined || schema.validate(node, value) === undefined ? [] : [option.path.join('.')]
    })),
  }
}
