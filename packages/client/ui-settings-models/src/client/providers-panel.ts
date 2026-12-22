/** Registers the providers page: its entry in the sidebar panel row and the main page it opens. */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { ModelsSectionInjected } from './ModelsSection.tsx'
import { ProvidersPanel } from './ProvidersPanel.tsx'
import type { ProvidersPanelInjected, ProvidersView } from './ProvidersPanel.tsx'
import { ProvidersPanelIcon } from './ProvidersPanelIcon.tsx'

/** The id shared by the sidebar panel entry and the main page it opens. */
export const PROVIDERS_PANEL_ID = 'providers' as MainPanelId

/** Panel row position: after the Library (5) and before Automations (10). */
const PROVIDERS_PANEL_ORDER = 8

/**
 * Offer the providers page to a client that may write settings.
 * @param ctx - the page plugin's context.
 * @param section - the Models section's dependencies, which both surfaces edit through.
 */
export function installProvidersPanel(ctx: ClientContext, section: () => ModelsSectionInjected): void {
  ctx.inject(['remoteAccess', 'slots'], (scope) => {
    const view = createSnapshotStore<ProvidersView>({ page: 'list' })
    scope.remoteAccess.whenAccess('settings/mutate', function* () {
      yield scope.slots.inject('main', () => scope.slots.register({
        name: 'main',
        key: PROVIDERS_PANEL_ID,
        inject: (): ProvidersPanelInjected => {
          const shared = section()
          return { ...shared, hooks: { ...shared.hooks, view }, openView: (next) => { view.set(next) } }
        },
      }, ProvidersPanel))
      yield scope.slots.inject('sidebar.panellist', () => scope.slots.register({
        name: 'sidebar.panellist',
        id: PROVIDERS_PANEL_ID,
        order: PROVIDERS_PANEL_ORDER,
        label: () => section().t('providers'),
      }, ProvidersPanelIcon))
    })
  })
}
