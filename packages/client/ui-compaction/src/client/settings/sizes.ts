/** Compact-at sizes as the settings store them: the offered choices, their labels, and what a model ends up with. */

import {
  compactAtTokens, parseCompactAt, type CompactAt,
} from '@deepseek-ai/dsh-compaction/compact-at'
import type { CompactionModelFacts, ProviderCompactAt } from '@deepseek-ai/dsh-compaction-control/types'
import type { SettingsFormPathOp, SettingsMemberWrite } from '@deepseek-ai/dsh-client-ui-primitives/client'

/** Token sizes offered without typing, smallest first. */
export const SIZE_PRESETS = ['128k', '200k', '272k'] as const

/** 只提供给大窗口模型的大小，从小到大。 */
export const LARGE_SIZES = ['256k', '400k', '800k'] as const

/** 从这个窗口起提供 {@link LARGE_SIZES}。 */
export const LARGE_WINDOW_TOKENS = 1_000_000

/** Shares of the context window offered without typing. */
export const PERCENT_PRESETS = ['60%', '70%', '80%', '90%'] as const

/** Stored sizes by provider id. */
export type ProviderSizes = Readonly<Record<string, ProviderCompactAt>>

/** One stored size: a provider's own, or one model's. */
export interface OwnSize {
  readonly provider: string
  /** Exact model id; absent for the size of the whole provider. */
  readonly model?: string
  readonly value: string
}

/**
 * Whether a stored value makes no choice.
 * @param value - stored value.
 * @returns `true` for an absent or blank value.
 */
export function isBlank(value: unknown): boolean {
  return typeof value !== 'string' || value.trim() === ''
}

/**
 * 判断两个值是否表示同一个大小，例如 `272k` 和 `272000`。
 * @param left - 已保存或输入的大小。
 * @param right - 另一个大小。
 * @returns 两者都能读懂且相同时为 `true`；比例和 token 数从不相同。
 */
export function sameSize(left: string, right: string): boolean {
  const [a, b] = [parseCompactAt(left), parseCompactAt(right)]
  return a !== undefined && a !== null && b !== undefined && b !== null && a.kind === b.kind && amountOf(a) === amountOf(b)
}

/**
 * Find the offered choice that a value spells, such as `272k` for `272000`.
 * @param value - stored or typed size.
 * @returns the choice; `undefined` for a blank, unreadable, or other size.
 */
export function presetOf(value: string): string | undefined {
  return [...SIZE_PRESETS, ...LARGE_SIZES, ...PERCENT_PRESETS].find(preset => sameSize(preset, value))
}

/**
 * 列出菜单里的 token 大小。
 * @param large - 是否包括 {@link LARGE_SIZES}。
 * @param chosen - 当前选中的预设；它总在列表里，窗口较小的模型也能看到已经保存的大小。
 * @returns 从小到大的大小。
 */
export function offeredSizes(large: boolean, chosen: string | undefined): readonly string[] {
  const extra = LARGE_SIZES.filter(size => large || size === chosen)
  return [...SIZE_PRESETS, ...extra].toSorted((left, right) => Number.parseInt(left, 10) - Number.parseInt(right, 10))
}

/**
 * 判断模型的窗口是否大到可以选 {@link LARGE_SIZES}。
 * @param facts - 模型信息；还没读到时省略。
 * @returns 窗口已知且达到 {@link LARGE_WINDOW_TOKENS} 时为 `true`。
 */
export function isLargeWindow(facts: CompactionModelFacts | undefined): boolean {
  return (facts?.contextWindow ?? 0) >= LARGE_WINDOW_TOKENS
}

/** The number a parsed size holds: tokens, or a percentage. */
function amountOf(at: CompactAt): number {
  return at.kind === 'tokens' ? at.tokens : at.percent
}

/**
 * Spell a token count short, such as `272K` or `1.05M`.
 * @param tokens - whole token count.
 * @returns the count with at most two decimals and a decimal unit.
 */
export function tokenLabel(tokens: number): string {
  // 999,500 and more round up to the next unit instead of reading 1000K.
  if (tokens >= 999_500) return `${String(Math.round(tokens / 10_000) / 100)}M`
  return tokens >= 1_000 ? `${String(Math.round(tokens / 1_000))}K` : String(tokens)
}

/**
 * Spell a stored size for display.
 * @param value - stored size.
 * @returns `272K` or `80%`; the text itself when it is not a size.
 */
export function sizeLabel(value: string): string {
  const at = parseCompactAt(value)
  if (at === undefined || at === null) return value
  return at.kind === 'tokens' ? tokenLabel(at.tokens) : `${String(at.percent)}%`
}

/** The setting that decides where a model compacts. */
export type SizeLevel = 'model' | 'provider' | 'global' | 'default'

/** Where one model compacts automatically. */
export type EffectiveSize =
  /** The adapter declares no context window, so the model never compacts by size. */
  | { readonly kind: 'unknown' }
  /** The window leaves no room for the shipped policy, or for any summary. */
  | { readonly kind: 'never' }
  | {
    readonly kind: 'at'
    readonly tokens: number
    /** The setting that decided it. */
    readonly level: SizeLevel
    /** The chosen size, when it is more than the model can hold and was lowered to `tokens`. */
    readonly loweredFrom?: number
  }

/** The stored sizes that can decide for one model, most specific first in the Host's order. */
export interface SizeChoices {
  readonly model?: string | undefined
  readonly provider?: string | undefined
  readonly global?: string | undefined
}

/**
 * Resolve where one model compacts, in the Host's order: model, provider, global, shipped policy.
 * @param facts - the model's window and limits.
 * @param choices - the stored sizes that apply to it.
 * @returns the size, or why the model does not compact by size.
 */
export function effectiveSize(facts: CompactionModelFacts, choices: SizeChoices): EffectiveSize {
  const { contextWindow, maxThresholdTokens, defaultThresholdTokens } = facts
  if (contextWindow === undefined) return { kind: 'unknown' }
  for (const level of ['model', 'provider', 'global'] as const) {
    const at = parseCompactAt(choices[level] ?? '')
    if (at === undefined || at === null) continue
    if (maxThresholdTokens === undefined) return { kind: 'never' }
    const chosen = compactAtTokens(at, contextWindow, Number.MAX_SAFE_INTEGER)
    const tokens = compactAtTokens(at, contextWindow, maxThresholdTokens)
    return { kind: 'at', tokens, level, ...chosen > tokens ? { loweredFrom: chosen } : {} }
  }
  return defaultThresholdTokens === undefined
    ? { kind: 'never' }
    : { kind: 'at', tokens: defaultThresholdTokens, level: 'default' }
}

/** Read an own member, so an id such as `constructor` never reads an inherited one. */
function own<T>(entries: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return entries !== undefined && Object.hasOwn(entries, key) ? entries[key] : undefined
}

/**
 * Read one stored size.
 * @param providers - stored sizes.
 * @param provider - provider id.
 * @param model - exact model id; absent reads the size of the whole provider.
 * @returns the stored text, or `''` without one.
 */
export function sizeAt(providers: ProviderSizes, provider: string, model?: string): string {
  const sizes = own(providers, provider)
  return (model === undefined ? sizes?.compactAt : own(sizes?.models, model)) ?? ''
}

/**
 * List every stored size: each provider's own, followed by its models'.
 * @param providers - stored sizes.
 * @returns the sizes in stored order, without blank ones.
 */
export function ownSizes(providers: ProviderSizes): OwnSize[] {
  return Object.entries(providers).flatMap(([provider, sizes]): OwnSize[] => [
    ...isBlank(sizes.compactAt) ? [] : [{ provider, value: sizes.compactAt as string }],
    ...Object.entries(sizes.models ?? {}).flatMap(([model, value]) => isBlank(value) ? [] : [{ provider, model, value }]),
  ])
}

/** Follow a path through plain objects by own members. */
function memberAt(value: unknown, path: readonly string[]): unknown {
  return path.reduce<unknown>(
    (node, key) => typeof node === 'object' && node !== null && Object.hasOwn(node, key) ? (node as Record<string, unknown>)[key] : undefined,
    value,
  )
}

/** Path of one stored size inside the settings; an id is one element whatever it contains. */
function sizePath(provider: string, model: string | undefined): readonly string[] {
  return ['providers', provider, ...model === undefined ? ['compactAt'] : ['models', model]]
}

/**
 * Build the settings write that stores or clears one size at once.
 * @param section - the accepted settings, whose `providers` is what the write changes.
 * @param base - the deployment's own layer beneath the user's.
 * @param provider - provider id.
 * @param model - exact model id; `undefined` addresses the whole provider.
 * @param value - the size; `''` clears it.
 * @returns the path edits; none when the size is already stored.
 */
export function sizeWrite(
  section: { readonly providers: ProviderSizes },
  base: unknown,
  provider: string,
  model: string | undefined,
  value: string,
): SettingsFormPathOp[] {
  if (sizeAt(section.providers, provider, model) === value) return []
  const path = sizePath(provider, model)
  // Removing a size that the deployment sets would only bring that one back.
  if (value !== '' || !isBlank(memberAt(base, path))) return [{ op: 'set', path, value }]
  // The write removes the outermost object that this size alone filled.
  let depth = path.length
  while (depth > 1 && filledKeys(memberAt(section, path.slice(0, depth - 1))) <= 1) depth -= 1
  return [{ op: 'unset', path: path.slice(0, depth) }]
}

/** Count the members that hold something in an object around a stored size. */
function filledKeys(value: unknown): number {
  return Object.values(value as object).filter(member => member !== undefined).length
}

/** Sizes changed on the settings page but not saved yet. */
export interface StagedSizes {
  /** Every size as a save would leave it. */
  readonly providers: ProviderSizes
  /** The write of each changed size, in the order of the changes. */
  readonly members: readonly SettingsMemberWrite[]
}

/**
 * Change one size in a list of unsaved changes.
 * @param edits - the changes so far, at most one for each size; `''` clears a size.
 * @param stored - the accepted sizes.
 * @param edit - the new value of one size.
 * @returns the next list, without the size when the edit returns to its stored value.
 */
export function withSizeEdit(edits: readonly OwnSize[], stored: ProviderSizes, edit: OwnSize): OwnSize[] {
  const isEdited = (size: OwnSize): boolean => size.provider === edit.provider && size.model === edit.model
  if (sizeAt(stored, edit.provider, edit.model) === edit.value) return edits.filter(size => !isEdited(size))
  // A size changed again keeps its place, so an added provider does not move on the page.
  return edits.some(isEdited) ? edits.map(size => isEdited(size) ? edit : size) : [...edits, edit]
}

/** Apply one path edit to a copy of an object; objects missing on its way are created. */
function withOp(node: Readonly<Record<string, unknown>>, op: SettingsFormPathOp, depth = 0): Record<string, unknown> {
  // `depth` stays below the length of the path.
  const key = op.path[depth] as string
  if (depth < op.path.length - 1) {
    return { ...node, [key]: withOp((own(node, key) ?? {}) as Readonly<Record<string, unknown>>, op, depth + 1) }
  }
  if (op.op === 'set') return { ...node, [key]: op.value }
  const { [key]: _removed, ...others } = node
  return others
}

/**
 * Lay unsaved changes over the accepted sizes. Each write is built from the sizes that the one before it leaves.
 * @param providers - the accepted sizes.
 * @param base - the deployment's own layer beneath the user's.
 * @param edits - the changes, at most one for each size; `''` clears a size.
 * @returns the sizes to show and the writes to save.
 */
export function stageSizes(providers: ProviderSizes, base: unknown, edits: readonly OwnSize[]): StagedSizes {
  let staged = providers
  const members = edits.map(({ provider, model, value }): SettingsMemberWrite => {
    const ops = sizeWrite({ providers: staged }, base, provider, model, value)
    for (const op of ops) staged = (withOp({ providers: staged }, op) as { readonly providers?: ProviderSizes }).providers ?? {}
    return { path: sizePath(provider, model), ops }
  })
  return { providers: staged, members }
}
