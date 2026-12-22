/**
 * The pages of the Library rail: the capability kinds and the registered settings pages it lists, the stored page id,
 * and the face the Library page injects.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { CapabilityKind } from '@deepseek-ai/dsh-api-remotes/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
// Type-only: the `settings.section` declaration whose entries the rail lists.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { resolveSlotLabel, type HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import { LIBRARY_ENTRY_KINDS } from './library-model.ts'
import type { CatalogFace } from './library-catalog.ts'
import type { InstallFace } from './library-install.ts'
import type { LibraryFace } from './library-store.ts'

/**
 * `settings.section` ids of the settings pages the rail lists after the Skills and MCP servers, in rail order: the
 * prompt templates of ui-prompt-preset and the scenario kits of ui-agent-preset. A page whose section is not
 * registered has no rail row.
 */
export const LIBRARY_SETTINGS_PAGE_IDS: readonly string[] = ['prompt-presets', 'scenario-kits']

/** One settings page the rail lists: its `settings.section` id and its title in the active locale. */
export interface LibrarySettingsPage {
  readonly id: string
  readonly label: string
}

/**
 * The page the rail selected: a capability kind (`skill`, `mcp`) or the id of a listed settings page. Read from local
 * storage, so {@link resolveLibraryPage} decides what it shows.
 */
export type LibraryPageId = string

/** What the main area shows: one kind's list or one settings page. */
export type LibraryPage =
  | { readonly kind: 'capability'; readonly capability: CapabilityKind }
  | { readonly kind: 'settings'; readonly id: string }

/** The face one kind's page uses: the listing, installations, and what the library can add. */
export interface LibraryKindFace extends Omit<LibraryFace, 'hooks'>, Omit<InstallFace, 'hooks'>, Omit<CatalogFace, 'hooks'> {
  /** Bound by the renderer as `useLibrary`, `usePreferences`, `useSelection`, `useWorkspaces`, `useInstall`, and `useCatalog`. */
  hooks: LibraryFace['hooks'] & InstallFace['hooks'] & CatalogFace['hooks']
}

/** The face the Library page injects: the kinds' face, the selected page, and the listed settings pages. */
export interface LibraryPanelFace extends Omit<LibraryKindFace, 'hooks'> {
  /** Bound by the renderer as the kinds' hooks, `usePage`, and `useSettingsPages`. */
  hooks: LibraryKindFace['hooks'] & {
    page: SnapshotStore<LibraryPageId>
    settingsPages: HostObservable<readonly LibrarySettingsPage[]>
  }
  /**
   * Select a rail page.
   * @param page - a capability kind or a listed settings page id.
   */
  openPage: (page: LibraryPageId) => void
}

/**
 * Resolve a stored page id against the listed settings pages; an unknown id shows the Skills.
 * @param id - the stored page id.
 * @param settingsPages - the settings pages the rail lists.
 * @returns the page the main area shows.
 */
export function resolveLibraryPage(id: LibraryPageId, settingsPages: readonly LibrarySettingsPage[]): LibraryPage {
  const capability = LIBRARY_ENTRY_KINDS.find(kind => kind === id)
  if (capability !== undefined) return { kind: 'capability', capability }
  if (settingsPages.some(page => page.id === id)) return { kind: 'settings', id }
  return { kind: 'capability', capability: 'skill' }
}

/**
 * Project the registered `settings.section` entries the rail lists, relabeled when the language changes.
 * @param ctx - the context whose slot registry and locale the projection follows.
 * @returns the observable list, in {@link LIBRARY_SETTINGS_PAGE_IDS} order.
 */
export function librarySettingsPagesSource(ctx: ClientContext): HostObservable<readonly LibrarySettingsPage[]> {
  let version = -1
  let revision = -1
  let pages: readonly LibrarySettingsPage[] = []
  return {
    getSnapshot: () => {
      const nextVersion = ctx.slots.getVersion('settings.section')
      const nextRevision = ctx.locale.getSnapshot().revision
      if (nextVersion !== version || nextRevision !== revision) {
        version = nextVersion
        revision = nextRevision
        const entries = ctx.slots.entries('settings.section')
        pages = LIBRARY_SETTINGS_PAGE_IDS.flatMap((id) => {
          const entry = entries.find(candidate => candidate.options.id === id)
          return entry === undefined ? [] : [{ id, label: resolveSlotLabel(entry.options.label) ?? id }]
        })
      }
      return pages
    },
    subscribe: (listener) => {
      const offs = [ctx.slots.subscribe('settings.section', listener), ctx.locale.subscribe(listener)]
      return () => { for (const off of offs) off() }
    },
  }
}
