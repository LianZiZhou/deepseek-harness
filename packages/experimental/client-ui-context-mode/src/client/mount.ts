/** Optional Remote contribution and Plugins-page registrations of context-mode. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-context-mode/remote'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { ContextModeSettings } from './ContextModeSettings.tsx'
import { ContextModeStatus, type ContextModeStatusInjected, type StatusView } from './ContextModeStatus.tsx'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
import { ContextModeSettingsForm, type ContextModeSettingsValues } from './settings-form.ts'

/** Services required to mount the Remote and the page entries. */
export const inject = ['remote', 'slots', 'locale', 'configForms']

/** Package whose page carries the form and the status section. */
export const BUNDLE = '@deepseek-ai/dsh-context-mode-bundle'
/** Row id of the Host plugin in the bundle's patch, which names its settings entry. */
const ROW = 'context-mode'

function registerUi(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh, ja, es, fr, de, ru, pt }))
  const form = new ContextModeSettingsForm(ctx.configForms.get<ContextModeSettingsValues>(ROW))
  ctx.effect(() => () => { form.dispose() })
  const lifetime = new AbortController()
  ctx.effect(() => () => { lifetime.abort() }, 'context-mode: status queries')
  const status = createSnapshotStore<StatusView>({ phase: 'loading' })
  let reading = 0
  const refresh = (): void => {
    const turn = ++reading
    void ctx.remote.contextMode.status(lifetime.signal).then((result) => {
      if (turn === reading && !lifetime.signal.aborted) status.set(result.ok ? { phase: 'ready', status: result.value } : { phase: 'failed' })
    }, () => { if (turn === reading && !lifetime.signal.aborted) status.set({ phase: 'failed' }) })
  }
  const section: ContextModeStatusInjected = {
    hooks: { contextModeStatus: status },
    refresh,
    report: async (directory, kind) => {
      const result = await ctx.remote.contextMode.report({ directory, kind }, lifetime.signal)
      if (!result.ok) throw result.error
      return result.value
    },
    purge: async (directory) => {
      const result = await ctx.remote.contextMode.purge({ directory }, lifetime.signal)
      refresh()
      if (!result.ok) throw result.error
    },
  }
  ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config', key: BUNDLE, locale: NS, inject: () => form.inject(),
  }, ContextModeSettings))
  ctx.slots.inject('plugins.detail.section', () => ctx.slots.register({
    name: 'plugins.detail.section', id: 'context-mode-status', locale: NS, inject: () => ({ ...section, bundle: BUNDLE }),
  }, ContextModeStatus))
}

/**
 * Mount the context-mode Remote and withdraw the page entries before it.
 * @param ctx - Client plugin lifetime.
 * @param contribution - generated context-mode Remote definitions.
 * @returns disposer that removes both contributions.
 */
export async function mountContextMode(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote.contextMode', ...inject.slice(1)], registerUi)
  try { await ui } catch (error) { await ui.dispose(); await unmountRemote(); throw error }
  return async () => { await ui.dispose(); await unmountRemote() }
}
