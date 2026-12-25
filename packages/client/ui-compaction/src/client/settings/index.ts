/** The compaction settings page and the compact-at section of each provider page. */

import type { Context } from '@deepseek-ai/cordis'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { CompactionControlSettings } from '@deepseek-ai/dsh-compaction-control/types'
// Type-only: the Context merges of the services this module reads.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-responsive/client'
// Type-only: ctx.configForms and the SlotMap rows this module registers into.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings-models/client'
import { PROGRESS_NS } from '../contract/progress.ts'
import { ModelFactsReader } from './balance/model-facts.ts'
import { CompactionSettingsIcon } from './CompactionSettingsIcon.tsx'
import { CompactionSettingsPage, type CompactionSettingsPageInjected } from './CompactionSettingsPage.tsx'
import { de, en, es, fr, ja, pt, ru, SETTINGS_NS, zh } from './locales.ts'
import { SummaryModelCatalog } from './model-catalog.ts'
import { COMPACTION_NS, CompactionPageController } from './page-controller.ts'
import { ProviderCompactAtSection } from './ProviderCompactAtSection.tsx'
import { ProviderSizesController, type ProviderSizesFace } from './provider-sizes.ts'
import { UsageReader } from './usage/usage-reader.ts'

/** Id of the page in the settings navigation, and of its icon. */
const PAGE_ID = 'compaction'

/** Main panel of the Providers page, registered by ui-settings-models. */
const PROVIDERS_PANEL = 'providers' as MainPanelId

/** Host events after which a provider can serve other models, or the same ones with other windows. */
const MODEL_EVENTS = [
  'credentials/record-updated', 'credentials/reference-updated', 'llm/adapters-updated', 'llm/models-updated', 'model-catalog/updated',
] as const

/**
 * Register the settings page and the provider section while the Host serves the compaction settings.
 * @param ctx - the browser plugin context.
 */
export function applySettings(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(SETTINGS_NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-compaction: settings dictionaries')
  ctx.inject(['remote:models', 'layout', 'uiResponsive'], mountSettings)
}

/** Mount both surfaces for the lifetime of the services they read. */
function mountSettings(ctx: Context): void {
  const scope = ctx.configForms.get<CompactionControlSettings>(COMPACTION_NS)
  const catalog = new SummaryModelCatalog(ctx)
  const page = new CompactionPageController(scope, catalog)
  const sizes = new ProviderSizesController(ctx, scope)
  const facts = new ModelFactsReader(ctx)
  const usage = new UsageReader(ctx)
  ctx.effect(() => () => {
    page.dispose()
    sizes.dispose()
    catalog.dispose()
    facts.dispose()
    usage.dispose()
  }, 'ui-compaction: settings forms')

  const refresh = (): void => {
    catalog.invalidate()
    sizes.refresh()
    facts.refresh()
    usage.invalidate()
  }
  ctx.effect(() => {
    const disposers = [
      ...MODEL_EVENTS.map(event => ctx.remote.$on(event, refresh)),
      // Provider settings hold model windows too; the sizes stored here change no model, but the figures compare them.
      ctx.remote.$on('settings/document-updated', (ns) => {
        if (ns === COMPACTION_NS) usage.invalidate()
        else refresh()
      }),
      ctx.on('connection/reset', refresh),
    ]
    return () => { for (const dispose of disposers) dispose() }
  }, 'ui-compaction: model refresh')

  const t = ctx.locale.bind(SETTINGS_NS)
  const progressT = ctx.locale.bind(PROGRESS_NS)
  const providersPage: ObservableSnapshot<boolean> = {
    getSnapshot: () => ctx.slots.entries('main').some(entry => entry.options.key === PROVIDERS_PANEL),
    subscribe: listener => ctx.slots.subscribe('main', listener),
  }
  const pageFace = (): CompactionSettingsPageInjected => {
    const { hooks, ...actions } = page.inject()
    return {
      ...actions,
      hooks: { ...hooks, providersPage, modelFacts: facts.store, usage: usage.store },
      ensureModelFacts: (providers) => { facts.ensure(providers) },
      ensureUsage: () => { usage.ensure() },
      updateUsage: () => { usage.update() },
      progressT,
      openProviders: () => { ctx.layout.selectPanel(PROVIDERS_PANEL) },
    }
  }
  ctx.effect(() => ctx.configForms.whileServed([COMPACTION_NS], () => ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: PAGE_ID,
    // After Context injections (23): both decide what the model receives. Before Archived tasks (25).
    order: 24,
    label: () => t('nav'),
    locale: SETTINGS_NS,
    inject: pageFace,
  }, CompactionSettingsPage))), 'ui-compaction: settings page')
  ctx.effect(() => ctx.configForms.whileServed([COMPACTION_NS], () => ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
    name: 'settings.section.icon',
    id: PAGE_ID,
  }, CompactionSettingsIcon))), 'ui-compaction: settings icon')
  ctx.effect(() => ctx.configForms.whileServed([COMPACTION_NS], () => ctx.slots.inject('settings.models.provider-section', () => ctx.slots.register({
    name: 'settings.models.provider-section',
    id: PAGE_ID,
    order: 10,
    locale: SETTINGS_NS,
    inject: (): ProviderSizesFace => sizes.inject(),
  }, ProviderCompactAtSection))), 'ui-compaction: provider section')
}
