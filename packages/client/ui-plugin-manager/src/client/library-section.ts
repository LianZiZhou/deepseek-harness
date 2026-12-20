/**
 * The Skills and MCP section of the Installed workspace sidebar and the mount of its detail pane over the
 * `capabilityLibrary` Remote.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import { LIBRARY_ENTRY_KINDS, LibraryDetail } from './LibraryDetail.tsx'
import {
  libraryDe, libraryEn, libraryEs, libraryFr, libraryJa, libraryPt, libraryRu, libraryZh, type LibraryLocaleKey,
} from './library-locales.ts'
import { createLibraryPreferences, LibraryController } from './library-store.ts'
import type { PluginSectionRegistry } from './section-ledger.ts'
import type { PluginSectionSnapshot } from './slot-contract.ts'

/** Dictionary namespace of the library. */
export const LIBRARY_NS = 'capabilityLibrary'
/** The section's id in `ctx.pluginSections` and key in `plugins.section.detail`. */
export const LIBRARY_SECTION_ID = 'capability-library'
/** Display order before contributed sections such as Connectors. */
const LIBRARY_SECTION_ORDER = -10
/** Local storage name of the library's view preferences. */
const PREFERENCES_STORAGE_KEY = 'dsh-plugin-manager-capability-library'

/**
 * The section snapshot source: a heading and one entry per item kind, relabeled when the language changes.
 * @param ctx - the context whose locale the labels follow.
 * @param t - translator of the library namespace.
 * @returns the observable snapshot.
 */
export function librarySectionSource(
  ctx: ClientContext,
  t: (key: LibraryLocaleKey) => string,
): HostObservable<PluginSectionSnapshot> {
  let language: string | undefined
  let cached: PluginSectionSnapshot | undefined
  return {
    getSnapshot: () => {
      const active = ctx.locale.getSnapshot().active
      if (cached === undefined || active !== language) {
        language = active
        cached = {
          label: t('section'),
          entries: LIBRARY_ENTRY_KINDS.map(kind => ({ id: kind, label: t(kind === 'skill' ? 'entry.skill' : 'entry.mcp') })),
        }
      }
      return cached
    },
    subscribe: listener => ctx.locale.subscribe(listener),
  }
}

/**
 * Register the library dictionaries, and while the Host serves the `capabilityLibrary` Remote and the Workspace list
 * exists, the Skills and MCP section and its detail pane.
 * @param ctx - the browser plugin context.
 * @param sections - the Installed workspace section registry this package provides.
 */
export function installLibrary(ctx: ClientContext, sections: PluginSectionRegistry): void {
  ctx.effect(() => ctx.locale.register(LIBRARY_NS, {
    zh: libraryZh, en: libraryEn, ja: libraryJa, es: libraryEs, fr: libraryFr, de: libraryDe, ru: libraryRu, pt: libraryPt,
  }), 'ui-plugin-manager: library dictionaries')
  const t = ctx.locale.bind(LIBRARY_NS)
  ctx.inject(['remote.capabilityLibrary', 'workspaces', 'remoteAccess', 'slots'], (scope) => {
    const controller = new LibraryController(scope, createLibraryPreferences(PREFERENCES_STORAGE_KEY))
    scope.effect(() => () => { controller.dispose() }, 'ui-plugin-manager: library controller')
    const face = controller.face(scope.workspaces.list)
    scope.on('connection/reset', () => { face.reload() })
    scope.remoteAccess.whenAccess('capabilityLibrary/list', function* () {
      yield sections.register({ id: LIBRARY_SECTION_ID, order: LIBRARY_SECTION_ORDER, source: librarySectionSource(scope, t) })
      yield scope.slots.inject('plugins.section.detail', () => scope.slots.register({
        name: 'plugins.section.detail',
        key: LIBRARY_SECTION_ID,
        locale: LIBRARY_NS,
        inject: () => face,
      }, LibraryDetail))
    })
  })
}
