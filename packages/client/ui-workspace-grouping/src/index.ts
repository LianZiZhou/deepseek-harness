/**
 * Workspace grouping plugin, node half. The groups are this plugin's volatile
 * configuration: the browser half reads and writes them through the plugin's
 * settings form, so they persist in the profile's Cordis patch and stay there
 * while the plugin is switched off.
 */
import type {} from '@deepseek-ai/dsh-settings'

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { WorkspaceGroupingConfig, WorkspaceGroupRecord } from './types.ts'

export type * from './types.ts'

/** Stored Workspace groups. */
export type Config = WorkspaceGroupingConfig

const group: z<WorkspaceGroupRecord> = z.object({
  id: z.string().required(),
  title: z.string().required(),
  workspaceIds: z.array(z.string()).default([]),
  sessionIds: z.array(z.string()).default([]),
})

/** Stored Workspace groups, edited from the browser. */
export const Config = z.object({
  groups: z.array(group).default([]).volatile()
    .description('Workspace groups in sidebar order, each with its member Workspaces and Sessions outside every Workspace.'),
})

/**
 * Hand the groups' page to the plugin's own browser half instead of a generated form.
 * @param ctx - plugin context.
 */
export function apply(ctx: Context): void {
  ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
}
