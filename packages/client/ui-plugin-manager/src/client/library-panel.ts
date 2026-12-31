/**
 * The Library panel: its entry in the sidebar panel row, its main page with the `library.page` rail, and the Library's
 * own Skills and MCP servers pages over the `capabilityLibrary` Remote.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import {
  libraryDe, libraryEn, libraryEs, libraryFr, libraryJa, libraryPt, libraryRu, libraryZh,
} from './library-locales.ts'
import { LibraryKindPage } from './LibraryKindPage.tsx'
import { LibraryPanel } from './LibraryPanel.tsx'
import { LibraryPicker } from './LibraryPicker.tsx'
import { LibraryProject } from './LibraryProjectMenu.tsx'
import { LibraryPanelIcon } from './LibraryPanelIcon.tsx'
import {
  libraryPagesSource, type LibraryKindFace, type LibraryKindPageFace, type LibraryPageId, type LibraryPanelFace,
} from './library-pages.ts'
import { CatalogController } from './library-catalog.ts'
import { InstallController } from './library-install.ts'
import { LIBRARY_ENTRY_KINDS } from './library-model.ts'
import { createLibraryPreferences, LibraryController } from './library-store.ts'
import type {} from './slot-contract.ts'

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

/** Rail position of the first of the Library's own pages, and the distance to the next one. */
const KIND_PAGE_ORDER_STEP = 10

/**
 * Register the library dictionaries, the Library's frame, and while the Host serves the `capabilityLibrary` Remote and
 * the Workspace list exists, its Skills and MCP servers pages. The sidebar lists the Library while it has a page.
 * @param ctx - the browser plugin context.
 */
export function installLibrary(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(LIBRARY_NS, {
    zh: libraryZh, en: libraryEn, ja: libraryJa, es: libraryEs, fr: libraryFr, de: libraryDe, ru: libraryRu, pt: libraryPt,
  }), 'ui-plugin-manager: library dictionaries')
  installFrame(ctx)
  installKindPages(ctx)
}

/** Register the main page that owns the rail, and its sidebar entry for as long as the rail has a page. */
function installFrame(ctx: ClientContext): void {
  const t = ctx.locale.bind(LIBRARY_NS)
  const page = createSnapshotStore<LibraryPageId>('skill', { persist: { name: PAGE_STORAGE_KEY } })
  const face: LibraryPanelFace = {
    hooks: { page, pages: libraryPagesSource(ctx) },
    openPage: (next) => { page.set(next) },
  }
  ctx.provide('libraryPages', {
    open: (id) => {
      const layout = ctx.get('layout')
      const shown = ctx.slots.entries('main').some(({ options }) => options.key === LIBRARY_PANEL_ID)
      if (layout === undefined || !shown || !ctx.slots.entries('library.page').some(({ options }) => options.id === id)) return false
      page.set(id)
      layout.selectPanel(LIBRARY_PANEL_ID)
      return true
    },
  })
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: LIBRARY_PANEL_ID,
    locale: LIBRARY_NS,
    children: { 'library.page': { kind: 'list', scope: 'root' } },
    inject: () => face,
  }, LibraryPanel))
  ctx.slots.inject('sidebar.panellist', () => {
    let remove: (() => void) | undefined
    const follow = (): void => {
      const listed = ctx.slots.entries('library.page').length > 0
      if (listed === (remove !== undefined)) return
      remove?.()
      remove = listed
        ? ctx.slots.register({
          name: 'sidebar.panellist',
          id: LIBRARY_PANEL_ID,
          order: LIBRARY_PANEL_ORDER,
          label: () => t('panel'),
          locale: LIBRARY_NS,
        }, LibraryPanelIcon)
        : undefined
    }
    const unsubscribe = ctx.slots.subscribe('library.page', follow)
    follow()
    return () => {
      unsubscribe()
      remove?.()
    }
  })
}

/** Register the Skills and MCP servers pages, the resource picker, and the selected project for other pages. */
function installKindPages(ctx: ClientContext): void {
  const t = ctx.locale.bind(LIBRARY_NS)
  ctx.inject(['remote:capabilityLibrary', 'workspaces', 'remoteAccess', 'slots'], (scope) => {
    const controller = new LibraryController(scope, createLibraryPreferences(PREFERENCES_STORAGE_KEY))
    scope.effect(() => scope.slots.registerFactory({
      name: 'library.picker', scope: 'root', locale: LIBRARY_NS,
      inject: () => ({ hooks: { preferences: controller.preferences } }),
    }, LibraryPicker), 'ui-plugin-manager: resource picker')
    scope.provide('librarySelection', {
      get workspaceId() { return controller.preferences.getSnapshot().workspaceId },
      subscribe: listener => controller.preferences.subscribe(listener),
    })
    const installer = new InstallController(scope, controller)
    const catalog = new CatalogController(scope, controller, installer)
    scope.effect(() => () => {
      catalog.dispose()
      installer.dispose()
      controller.dispose()
    }, 'ui-plugin-manager: library controllers')
    // A Host without the MCP manager lists servers without live status and connection tests.
    scope.inject(['remote:mcpManager'], (managed) => {
      managed.effect(() => controller.followManager(managed), 'ui-plugin-manager: MCP server status')
    })
    const library = controller.face(scope.workspaces.list)
    scope.effect(() => scope.slots.registerFactory({
      name: 'library.project', scope: 'root', locale: LIBRARY_NS,
      inject: () => ({ setProject: library.setProject, hooks: { preferences: controller.preferences } }),
    }, LibraryProject), 'ui-plugin-manager: project menu')
    const installs = installer.face()
    const catalogs = catalog.face()
    const kinds: LibraryKindFace = {
      ...library, ...installs, ...catalogs,
      hooks: { ...library.hooks, ...installs.hooks, ...catalogs.hooks },
    }
    scope.on('connection/reset', () => { kinds.reload() })
    scope.effect(() => scope.remote.$on('capability-library/changed', () => { controller.followLayers() }), 'ui-plugin-manager: layer changes')
    scope.remoteAccess.whenAccess('capabilityLibrary/list', function* () {
      for (const [index, kind] of LIBRARY_ENTRY_KINDS.entries()) {
        const face: LibraryKindPageFace = { ...kinds, kind }
        yield scope.slots.inject('library.page', () => scope.slots.register({
          name: 'library.page',
          id: kind,
          order: index * KIND_PAGE_ORDER_STEP,
          label: () => t(kind === 'skill' ? 'entry.skill' : 'entry.mcp'),
          locale: LIBRARY_NS,
          inject: () => face,
        }, LibraryKindPage))
      }
    })
  })
}
