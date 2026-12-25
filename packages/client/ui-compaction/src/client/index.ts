/**
 * Compaction surfaces of the Web client, browser half: live progress and
 * result facts on the compaction rows of a conversation, the compaction
 * settings page, the compact-at section of each provider page, and the page,
 * provider section, and countdown for idle conversations.
 */

import type { Context } from '@deepseek-ai/cordis'
import { applyIdle } from './settings/idle/index.ts'
import { applyProgress } from './progress/index.ts'
import { applySettings } from './settings/index.ts'

/** Required services (cordis fiber inject). */
export const inject = ['slots', 'sessions', 'locale', 'remote', 'remote:compactionControl', 'configForms']

/**
 * Mount every compaction surface for the plugin's lifetime.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: Context): void {
  applyProgress(ctx)
  applySettings(ctx)
  applyIdle(ctx)
}
