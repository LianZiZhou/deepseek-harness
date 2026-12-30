/** Registers the providers page: its entry in the sidebar panel row and the main page it opens. */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { ProvidersPanel } from './ProvidersPanel.tsx'
import type { ProvidersPanelInjected, ProvidersView } from './ProvidersPanel.tsx'
import { ProvidersPanelIcon } from './ProvidersPanelIcon.tsx'

/** The id shared by the sidebar panel entry and the main page it opens. */
export const PROVIDERS_PANEL_ID = 'providers' as MainPanelId

/** What the plugin supplies to the page; the page's view state is kept here. */
export type ProvidersPanelFace = Omit<ProvidersPanelInjected, 'hooks' | 'openView'>

/** Panel row position: after the Library (5) and before Automations (10). */
const PROVIDERS_PANEL_ORDER = 8

/** Give a page with an editor its own holder, so its unsaved changes last exactly as long as the page is the shown one. */
function withKeptEdit(view: ProvidersView): ProvidersView {
  switch (view.page) {
    case 'provider':
    case 'custom': return { ...view, kept: { current: undefined } }
    case 'list':
    case 'add': return view
    default: return assertNever(view)
  }
}

/**
 * Offer the providers page to a client that may read settings; one that may not write them gets it read-only.
 * @param ctx - the page plugin's context.
 * @param face - the page's stores, Host operations, and copy.
 */
export function installProvidersPanel(ctx: ClientContext, face: ProvidersPanelFace): void {
  ctx.inject(['remoteAccess', 'slots'], (scope) => {
    const view = createSnapshotStore<ProvidersView>({ page: 'list' })
    scope.remoteAccess.whenAccess('settings/describe', function* () {
      yield scope.slots.inject('main', () => scope.slots.register({
        name: 'main',
        key: PROVIDERS_PANEL_ID,
        inject: (): ProvidersPanelInjected => ({
          ...face,
          hooks: { snapshot: face.controller.store, view },
          openView: (next) => { view.set(withKeptEdit(next)) },
        }),
        children: {
          'settings.models.provider-card': { kind: 'keyed', scope: 'root' },
          'settings.models.provider-section': { kind: 'list', scope: 'root' },
          'settings.models.footer': { kind: 'list', scope: 'root' },
        },
      }, ProvidersPanel))
      yield scope.slots.inject('sidebar.panellist', () => scope.slots.register({
        name: 'sidebar.panellist',
        id: PROVIDERS_PANEL_ID,
        order: PROVIDERS_PANEL_ORDER,
        label: () => face.t('providers'),
      }, ProvidersPanelIcon))
    })
  })
}
