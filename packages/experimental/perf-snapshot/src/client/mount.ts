/** Remote contribution, sidebar tab registration, and window reporting of the performance page. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-perf-snapshot/remote'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { PerformanceArtwork } from './artwork.tsx'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
import { PerfModel } from './model.ts'
import { PerformanceTab, type PerformanceTabInjected } from './PerformanceTab.tsx'
import { startWindowReports } from './window-reports.ts'

/** Services required to mount the Remote and the tab. */
export const inject = ['remote', 'slots', 'locale', 'sidebarRightTabs']

/** The tab kind, and the identity its body registers under. */
const KIND = 'performance'
const ID = '@deepseek-ai/dsh-perf-snapshot'

function registerUi(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh, ja, es, fr, de, ru, pt }), 'perf-snapshot: dictionaries')
  const t = ctx.locale.bind(NS)
  const remote = ctx.remote.perfSnapshot
  const model = new PerfModel(remote, open => ctx.remote.$stream({
    name: 'performance page', open, ended: () => /* plain-error: the page shows its own notice */ new Error('the performance stream ended'),
  }))
  ctx.effect(() => () => { model.dispose() }, 'perf-snapshot: page model')
  ctx.effect(() => startWindowReports(window, report => remote.report(report)), 'perf-snapshot: window reports')
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: ID, kind: KIND, priority: 'builtin', title: () => t('title'),
    guide: [{ id: 'open', order: 60, title: () => t('title'), description: () => t('description'), icon: PerformanceArtwork }],
  }), 'perf-snapshot: tab type')
  ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab', key: ID, locale: NS,
    inject: (): PerformanceTabInjected => ({ hooks: { performance: model.state }, ...model.actions }),
  }, PerformanceTab))
}

/**
 * Mount the Remote, then the page; withdraw the page before the Remote.
 * @param ctx - Client plugin lifetime.
 * @param contribution - generated Remote definitions.
 * @returns disposer that removes both contributions.
 */
export async function mountPerformancePage(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote:perfSnapshot', ...inject.slice(1)], registerUi)
  try { await ui } catch (error) { await ui.dispose(); await unmountRemote(); throw error }
  return async () => { await ui.dispose(); await unmountRemote() }
}
