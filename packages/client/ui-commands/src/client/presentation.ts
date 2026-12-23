/** Composer menu grouping, localized labels, descriptions, and icons. */
import type { ComponentType } from 'react'
import type { InputTriggerCandidate } from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import {
  IconCompactOutlineRegular, IconDownloadOutlineRegular, IconGaugeOutlineRegular, IconGoalOutlineRegular,
  IconPaperPlaneOutlineRegular, IconPersonalizationOutlineRegular, IconPlanOutlineRegular, IconPlayOutlineRegular,
  PermissionIconFullAccessRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { IconProps } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import type { CommandDescriptor } from '@deepseek-ai/dsh-commands/types'
import type { CommandKey } from './locales.ts'
import { builtinCommandName, type BuiltinCommandName } from '@deepseek-ai/dsh-commands/builtin'

/** The menu's two sections. */
export type MenuSection = 'add' | 'commands'

/** Row names per section, highest usage first; rows outside both lists close the Commands section in catalog order. */
const SECTION_ROWS: Readonly<Record<MenuSection, readonly string[]>> = {
  add: ['file', 'goal', 'plan', 'feedback'],
  commands: ['compact', 'permission', 'model', 'export', 'continue', 'prompt-preset', 'perf-snapshot'],
}

/** The dictionary keys and glyph of one built-in Host command's client face. */
interface HostFace {
  readonly label: CommandKey
  readonly description: CommandKey
  readonly icon: ComponentType<IconProps>
  /** Localized input hint, for a command whose catalog hint is a phrase instead of a syntax. */
  readonly hint?: CommandKey
}

/** One built-in Host command's face, keyed by its dictionary entries. */
function hostFace(
  name: BuiltinCommandName, icon: ComponentType<IconProps>, hint?: CommandKey,
): readonly [BuiltinCommandName, HostFace] {
  return [name, {
    label: `label.${name}`,
    description: `description.${name}`,
    icon,
    ...hint === undefined ? {} : { hint },
  }]
}

/** Built-in Host commands whose client face this package owns. */
const HOST_FACES: ReadonlyMap<BuiltinCommandName, HostFace> = new Map([
  hostFace('goal', IconGoalOutlineRegular),
  hostFace('plan', IconPlanOutlineRegular),
  hostFace('feedback', IconPaperPlaneOutlineRegular),
  hostFace('compact', IconCompactOutlineRegular, 'hint.compact'),
  hostFace('permission', PermissionIconFullAccessRegular),
  hostFace('export', IconDownloadOutlineRegular),
  hostFace('continue', IconPlayOutlineRegular),
  hostFace('prompt-preset', IconPersonalizationOutlineRegular),
  hostFace('perf-snapshot', IconGaugeOutlineRegular),
])

/**
 * The localized menu face of a catalog row.
 * @param descriptor - effective Host command descriptor.
 * @param t - the `command` namespace translator.
 * @returns title, description, and glyph for a built-in command; undefined
 * for any other row, which keeps its catalog description.
 */
export function builtinRowFace(
  descriptor: CommandDescriptor,
  t: TranslateNS<'command'>,
): Pick<InputTriggerCandidate, 'label' | 'description' | 'icon'> | undefined {
  const name = builtinCommandName(descriptor)
  const face = name === undefined ? undefined : HOST_FACES.get(name)
  return face === undefined ? undefined : { label: t(face.label), description: t(face.description), icon: face.icon }
}

/**
 * The input hint a client shows for a catalog row.
 * @param descriptor - effective Host command descriptor.
 * @param t - the `command` namespace translator.
 * @returns the localized hint of a built-in command that has one, else the catalog hint; undefined for a
 * command without input.
 */
export function inputHint(descriptor: CommandDescriptor, t: TranslateNS<'command'>): string | undefined {
  if (descriptor.input === undefined) return undefined
  const name = builtinCommandName(descriptor)
  const hint = name === undefined ? undefined : HOST_FACES.get(name)?.hint
  return hint === undefined ? descriptor.input.hint : t(hint)
}

/**
 * Arrange the empty-query menu: the Add section, then the Commands section,
 * each in usage order, with unlisted rows closing Commands in their input
 * order; each row carries its section heading.
 * @param rows - the visible candidates in catalog-then-contribution order.
 * @param t - the `command` namespace translator.
 * @returns the sectioned rows.
 */
export function sectionRows(rows: readonly InputTriggerCandidate[], t: TranslateNS<'command'>): readonly InputTriggerCandidate[] {
  const listed = new Set([...SECTION_ROWS.add, ...SECTION_ROWS.commands])
  const byName = new Map(rows.map(row => [row.name, row]))
  const pick = (names: readonly string[]): InputTriggerCandidate[] =>
    names.flatMap((name) => {
      const row = byName.get(name)
      return row === undefined ? [] : [row]
    })
  const add = pick(SECTION_ROWS.add).map(row => ({ ...row, section: t('section.add') }))
  const commands = [...pick(SECTION_ROWS.commands), ...rows.filter(row => !listed.has(row.name))]
    .map(row => ({ ...row, section: t('section.commands') }))
  return [...add, ...commands]
}
