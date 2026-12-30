/** Browser entry for the context-mode Remote and its Plugins-page settings and status. */
import type { Context } from '@deepseek-ai/cordis'
import contextModeRemote from '@deepseek-ai/dsh-context-mode/remote'
import { mountContextMode } from './mount.ts'

export { inject } from './mount.ts'

/**
 * Activate the experimental context-mode contribution.
 * @param ctx - Client runtime.
 * @returns complete UI and Remote disposer.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  return await mountContextMode(ctx, contextModeRemote)
}
