/** Host half of the sidebar: declares the stored arrangement of the global panel entries. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import z from '@deepseek-ai/schemastery'
import type { SidebarConfig } from './types.ts'

export type { SidebarConfig } from './types.ts'

/** Stored arrangement of the global panel entries. */
export type Config = SidebarConfig

/** Stored arrangement of the global panel entries, edited from General settings and the sidebar. */
export const Config = z.object({
  panelOrder: z.array(z.string()).default([]).volatile()
    .description('Panel ids in sidebar order. Panels missing from the list keep their registration order next to their neighbors.'),
  hiddenPanels: z.array(z.string()).default([]).volatile()
    .description('Ids of panels hidden from the sidebar. The More menu lists them while it shows.'),
  showMore: z.boolean().default(true).volatile()
    .description('Whether the More entry shows after the panel rows.'),
})

/**
 * Leave the fields to the sidebar's own settings group instead of the generated form.
 * @param ctx - Host plugin context.
 * @param _config - validated arrangement; the Host only stores it.
 */
export function apply(ctx: Context, _config: Config): void {
  ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
}
