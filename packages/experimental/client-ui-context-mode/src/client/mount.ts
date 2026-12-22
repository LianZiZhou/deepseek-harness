/** Optional Remote contribution and Plugins-page registrations of context-mode. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-context-mode/remote'
import type { ContextModeStatus as Status } from '@deepseek-ai/dsh-context-mode/types'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { ContextModeSettings } from './ContextModeSettings.tsx'
import type { ContextModeStatusInjected, StatusView } from './ContextModeStatus.tsx'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
import { ContextModeSettingsForm, type ContextModeSettingsValues } from './settings-form.ts'

/** Services required to mount the Remote and the page entries. */
export const inject = ['remote', 'slots', 'locale', 'configForms']

/** Package whose page carries the form and the status section. */
export const BUNDLE = '@deepseek-ai/dsh-context-mode-bundle'
/** Row id of the Host plugin in the bundle's patch, which names its settings entry. */
const ROW = 'context-mode'

function registerUi(ctx: Context, selection: SnapshotStore<string | undefined>): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh, ja, es, fr, de, ru, pt }))
  const form = new ContextModeSettingsForm(ctx.configForms.get<ContextModeSettingsValues>(ROW))
  ctx.effect(() => () => { form.dispose() })
  const lifetime = new AbortController()
  ctx.effect(() => () => { lifetime.abort() }, 'context-mode: status queries')
  const status = createSnapshotStore<StatusView>({ phase: 'loading' })
  let reading = 0
  const readStatus = async (): Promise<Status | undefined> => {
    try {
      const result = await ctx.remote.contextMode.status(lifetime.signal)
      return result.ok ? result.value : undefined
    } catch (_unreachable) {
      // A transport failure and a Host refusal read the same on the page.
      return undefined
    }
  }
  const refresh = async (): Promise<void> => {
    const turn = ++reading
    const next = await readStatus()
    if (turn !== reading || lifetime.signal.aborted) return
    if (next === undefined) {
      const shown = status.getSnapshot()
      status.set(shown.phase === 'ready' ? { ...shown, stale: true } : { phase: 'failed' })
      return
    }
    if (!next.workspaces.some(row => row.directory === selection.getSnapshot())) selection.set(undefined)
    status.set({
      phase: 'ready', status: next, today: new Date().toISOString().slice(0, 10), home: ctx.remote.$host.home, stale: false,
    })
  }
  const section: ContextModeStatusInjected = {
    hooks: { contextModeStatus: status, contextModeProject: selection },
    selectProject: (directory) => { selection.set(directory) },
    refresh,
    report: async (directory, kind) => {
      const result = await ctx.remote.contextMode.report({ directory, kind }, lifetime.signal)
      if (!result.ok) throw result.error
      return result.value
    },
    purge: async (directory) => {
      const result = await ctx.remote.contextMode.purge({ directory }, lifetime.signal)
      if (!result.ok) throw result.error
      void refresh()
    },
  }
  const config = form.inject()
  ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config', key: BUNDLE, locale: NS,
    inject: () => ({ ...config, ...section, hooks: { ...config.hooks, ...section.hooks } }),
  }, ContextModeSettings))
}

/**
 * Mount the context-mode Remote and withdraw the page entries before it.
 * @param ctx - Client plugin lifetime.
 * @param contribution - generated context-mode Remote definitions.
 * @returns disposer that removes both contributions.
 */
export async function mountContextMode(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(contribution)
  // 远程服务在保存后可能重挂。保留当前项目，不保留旧报告或清理确认，也不把路径写进浏览器存储。
  const selection = createSnapshotStore<string | undefined>(undefined)
  const ui = ctx.inject(['remote.contextMode', ...inject.slice(1)], (child) => { registerUi(child, selection) })
  try { await ui } catch (error) { await ui.dispose(); await unmountRemote(); throw error }
  return async () => { await ui.dispose(); await unmountRemote() }
}
