/** The idle-context settings page, its section on each provider page, and the countdown below the composer. */

import type { Context } from '@deepseek-ai/cordis'
import type { SessionBinding } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { IdleContextSettings, IdleStatusFrame } from '@deepseek-ai/dsh-idle-context/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
// Type-only: the Context merges of the services this module reads.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-responsive/client'
// Type-only: the SlotMap rows this module registers into.
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings-models/client'
import { ModelFactsReader } from '../balance/model-facts.ts'
import { MODEL_EVENTS, SummaryModelCatalog } from '../model-catalog.ts'
import { IDLE_NS, IdleSettingsController } from './controller.ts'
import { IdleSettingsIcon } from './IdleSettingsIcon.tsx'
import { IdleSettingsPage, type IdleSettingsPageInjected } from './IdleSettingsPage.tsx'
import { IdleStatusPill, type IdleStatusPillInjected } from './IdleStatusPill.tsx'
import { de, en, es, fr, IDLE_LOCALE, ja, pt, ru, zh } from './locales.ts'
import { ProviderIdleSection, type ProviderIdleSectionInjected } from './ProviderIdleSection.tsx'
import { createIdleSource, type LiveIdleStatus } from './status-source.ts'

/** Id of the page in the settings navigation, of its icon, and of the provider section. */
const PAGE_ID = 'idle-context'

/**
 * Register the idle surfaces while the Host serves the idle-context settings.
 * @param ctx - the browser plugin context.
 */
export function applyIdle(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(IDLE_LOCALE, { zh, en, ja, es, fr, de, ru, pt }), 'ui-compaction: idle dictionaries')
  ctx.inject(['remote:models', 'uiResponsive'], mountSettings)
  ctx.inject(['remote:idleContext'], mountStatus)
}

/** Mount the page and the provider section for the lifetime of the services they read. */
function mountSettings(ctx: Context): void {
  const settings = new IdleSettingsController(ctx.configForms.get<IdleContextSettings>(IDLE_NS))
  const catalog = new SummaryModelCatalog(ctx)
  const facts = new ModelFactsReader(ctx)
  ctx.effect(() => () => {
    settings[Symbol.dispose]()
    catalog.dispose()
    facts.dispose()
  }, 'ui-compaction: idle settings')
  const refresh = (): void => {
    catalog.invalidate()
    facts.refresh()
  }
  ctx.effect(() => {
    const disposers = [
      ...MODEL_EVENTS.map(event => ctx.remote.$on(event, refresh)),
      // Provider settings choose the cache lifetime; the rules stored here change no model.
      ctx.remote.$on('settings/document-updated', (ns) => { if (ns !== IDLE_NS) refresh() }),
      ctx.on('connection/reset', refresh),
    ]
    return () => { for (const dispose of disposers) dispose() }
  }, 'ui-compaction: idle model refresh')

  const t = ctx.locale.bind(IDLE_LOCALE)
  ctx.effect(() => ctx.configForms.whileServed([IDLE_NS], () => ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: PAGE_ID,
    // Right after Context compaction (24) and before Archived tasks (25).
    order: 24.5,
    label: () => t('nav'),
    locale: IDLE_LOCALE,
    inject: (): IdleSettingsPageInjected => ({
      ...settings.actions,
      hooks: { idleSettings: settings.store, modelCatalog: catalog.store, modelFacts: facts.store },
      ensureCatalog: () => { catalog.ensure() },
      retryCatalog: () => { catalog.retry() },
      ensureModelFacts: (providers) => { facts.ensure(providers) },
    }),
  }, IdleSettingsPage))), 'ui-compaction: idle page')
  ctx.effect(() => ctx.configForms.whileServed([IDLE_NS], () => ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
    name: 'settings.section.icon',
    id: PAGE_ID,
  }, IdleSettingsIcon))), 'ui-compaction: idle icon')
  ctx.effect(() => ctx.configForms.whileServed([IDLE_NS], () => ctx.slots.inject('settings.models.provider-section', () => ctx.slots.register({
    name: 'settings.models.provider-section',
    id: PAGE_ID,
    // Below the provider's compact-at sizes (10).
    order: 11,
    locale: IDLE_LOCALE,
    inject: (): ProviderIdleSectionInjected => ({
      hooks: { idleSettings: settings.store }, setField: settings.actions.setField,
    }),
  }, ProviderIdleSection))), 'ui-compaction: idle provider section')
}

/** Mount the countdown for the lifetime of the Host's idle service. */
function mountStatus(ctx: Context): void {
  const sources = new WeakMap<SessionBinding, ObservableSnapshot<LiveIdleStatus | null>>()
  const statusOf = (sessionId: SessionId): ObservableSnapshot<LiveIdleStatus | null> => {
    const binding = ctx.sessions.binding(sessionId)
    if (binding === undefined) throw new Error(`ui-compaction: session "${sessionId}" is unavailable`)
    let source = sources.get(binding)
    if (source === undefined) {
      source = createIdleSource(() => ctx.remote.$stream<IdleStatusFrame>({
        name: 'idle status',
        open: signal => ctx.remote.idleContext.follow(sessionId, signal),
        // A Host whose service reloaded ends the stream normally; this code asks the stream owner to open it again.
        ended: () => Object.assign(new Error('idle status stream ended'), { code: 'gateway/carrier-lost' }),
      }), (error) => {
        // Without the stream the composer only lacks the countdown.
        ctx.logger.info('ui-compaction: idle status stream stopped', error)
      })
      sources.set(binding, source)
    }
    return source
  }
  ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
    name: 'conversation.composer.dock',
    id: PAGE_ID,
    // After the native statistics (0, 1) and the update notice (2).
    order: 3,
    locale: IDLE_LOCALE,
    inject: (sessionId: SessionId): IdleStatusPillInjected => ({
      hooks: { idleStatus: statusOf(sessionId) },
      refreshNow: async () => {
        const response = await ctx.remote.idleContext.refreshNow(sessionId)
        if (response.ok) return response.value
        ctx.logger.warn('ui-compaction: the cache could not be refreshed', response.error)
        return 'failed'
      },
    }),
  }, IdleStatusPill))
}
