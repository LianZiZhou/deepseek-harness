/** The glyph of one scenario kit, from the closed icon set a kit document names. */

import {
  IconCodeOutlineRegular, IconDatabaseOutlineRegular, IconGlobeOutlineRegular, IconLayersOutlineRegular,
  IconMailReadOutlineRegular, IconPlanOutlineRegular, IconTerminalOutlineRegular, IconUsersOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ScenarioKitIcon } from '@deepseek-ai/dsh-scenario-kits/types'

const GLYPHS = {
  layers: IconLayersOutlineRegular,
  code: IconCodeOutlineRegular,
  globe: IconGlobeOutlineRegular,
  database: IconDatabaseOutlineRegular,
  terminal: IconTerminalOutlineRegular,
  mail: IconMailReadOutlineRegular,
  plan: IconPlanOutlineRegular,
  users: IconUsersOutlineRegular,
} satisfies Record<ScenarioKitIcon, unknown>

/** Every icon a kit may name, in the editor's order. */
export const KIT_ICONS = Object.keys(GLYPHS) as ScenarioKitIcon[]

/**
 * Render a kit's glyph; a kit that names none shows the layers glyph.
 * @param props - the icon name and pixel size.
 * @returns the glyph.
 */
export function KitIcon({ icon, size, className }: {
  icon: ScenarioKitIcon | undefined
  size: number
  className?: string | undefined
}) {
  const Glyph = GLYPHS[icon ?? 'layers']
  return <Glyph size={size} {...className === undefined ? {} : { className }} />
}
