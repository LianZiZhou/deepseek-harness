/**
 * The Library panel: its entry in the sidebar panel row and its main page over the `capabilityLibrary` Remote, with
 * the Skills and MCP servers lists and the settings pages of prompt templates and scenario kits.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import {
  libraryDe, libraryEn, libraryEs, libraryFr, libraryJa, libraryPt, libraryRu, libraryZh,
} from './library-locales.ts'
import { LibraryPanel } from './LibraryPanel.tsx'
import { LibraryPicker } from './LibraryPicker.tsx'
import { LibraryPanelIcon } from './LibraryPanelIcon.tsx'
import { librarySettingsPagesSource, type LibraryPageId, type LibraryPanelFace } from './library-pages.ts'
import { CatalogController } from './library-catalog.ts'
import { InstallController } from './library-install.ts'
import { createLibraryPreferences, LibraryController } from './library-store.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 资源库中当前选中的项目，供嵌入的设置页读取。 */
    librarySelection: { readonly workspaceId: WorkspaceId | null }
  }
}

/** Dictionary namespace of the library. */
export const LIBRARY_NS = 'capabilityLibrary'
/** The id shared by the sidebar panel entry and the main page it opens. */
export const LIBRARY_PANEL_ID = 'library' as MainPanelId
/** Panel row position: after Plugins (0) and before Automations (10). */
const LIBRARY_PANEL_ORDER = 5
/** Local storage name of the library's view preferences. */
const PREFERENCES_STORAGE_KEY = 'dsh-plugin-manager-capability-library'
/** Local storage name of the page the rail selected last. */
const PAGE_STORAGE_KEY = 'dsh-capability-library-page'

/**
 * Register the library dictionaries, and while the Host serves the `capabilityLibrary` Remote and the Workspace list
 * exists, the Library entry of the sidebar panel row and the page it opens.
 * @param ctx - the browser plugin context.
 */
export function installLibrary(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(LIBRARY_NS, {
    zh: libraryZh, en: libraryEn, ja: libraryJa, es: libraryEs, fr: libraryFr, de: libraryDe, ru: libraryRu, pt: libraryPt,
  }), 'ui-plugin-manager: library dictionaries')
  const t = ctx.locale.bind(LIBRARY_NS)
  ctx.inject(['remote.capabilityLibrary', 'workspaces', 'remoteAccess', 'slots'], (scope) => {
    const controller = new LibraryController(scope, createLibraryPreferences(PREFERENCES_STORAGE_KEY))
    scope.effect(() => scope.slots.registerFactory({
      name: 'library.picker', scope: 'root', locale: LIBRARY_NS,
      inject: () => ({ hooks: { preferences: controller.preferences } }),
    }, LibraryPicker), 'ui-plugin-manager: resource picker')
    scope.provide('librarySelection', {
      get workspaceId() { return controller.preferences.getSnapshot().workspaceId },
    })
    const installer = new InstallController(scope, controller)
    const catalog = new CatalogController(scope, controller, installer)
    scope.effect(() => () => {
      catalog.dispose()
      installer.dispose()
      controller.dispose()
    }, 'ui-plugin-manager: library controllers')
    // A Host without the MCP manager lists servers without live status and connection tests.
    scope.inject(['remote.mcpManager'], (managed) => {
      managed.effect(() => controller.followManager(managed), 'ui-plugin-manager: MCP server status')
    })
    const library = controller.face(scope.workspaces.list)
    const installs = installer.face()
    const catalogs = catalog.face()
    const page = createSnapshotStore<LibraryPageId>('skill', { persist: { name: PAGE_STORAGE_KEY } })
    const face: LibraryPanelFace = {
      ...library, ...installs, ...catalogs,
      hooks: { ...library.hooks, ...installs.hooks, ...catalogs.hooks, page, settingsPages: librarySettingsPagesSource(scope) },
      openPage: (next) => { page.set(next) },
    }
    scope.on('connection/reset', () => { face.reload() })
    scope.remoteAccess.whenAccess('capabilityLibrary/list', function* () {
      yield scope.slots.inject('main', () => scope.slots.register({
        name: 'main',
        key: LIBRARY_PANEL_ID,
        locale: LIBRARY_NS,
        inject: () => face,
      }, LibraryPanel))
      yield scope.slots.inject('sidebar.panellist', () => scope.slots.register({
        name: 'sidebar.panellist',
        id: LIBRARY_PANEL_ID,
        order: LIBRARY_PANEL_ORDER,
        label: () => t('panel'),
        locale: LIBRARY_NS,
      }, LibraryPanelIcon))
    })
  })
}
