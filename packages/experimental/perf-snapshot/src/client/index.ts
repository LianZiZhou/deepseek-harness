/** Browser entry of the live performance page and of the window's own load reports. */
import type { Context } from '@deepseek-ai/cordis'
import remote from '@deepseek-ai/dsh-perf-snapshot/remote'
import { mountPerformancePage } from './mount.ts'

export { inject } from './mount.ts'
export type { PerfPageKey } from './locales.ts'

/**
 * Mount the Remote, the performance tab, and the window reports.
 * @param ctx - Client plugin lifetime.
 * @returns the disposer that withdraws them in reverse order.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  return await mountPerformancePage(ctx, remote)
}
