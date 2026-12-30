/**
 * The pages of the Library rail: the registered `library.page` entries, the stored page id, and the faces the Library
 * injects into its frame and into its own Skills and MCP servers pages.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { CapabilityKind } from '@deepseek-ai/dsh-api-remotes/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { resolveSlotLabel, type HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import { LIBRARY_ENTRY_KINDS } from './library-model.ts'
import type { CatalogFace } from './library-catalog.ts'
import type { InstallFace } from './library-install.ts'
import type { LibraryFace } from './library-store.ts'
import type {} from './slot-contract.ts'

/** The page the rail selected: the id of a `library.page` entry. Read from local storage, so the entry may be gone. */
export type LibraryPageId = string

/** One rail row: a registered page's id and its title in the active locale. */
export interface LibraryPageEntry {
  readonly id: LibraryPageId
  readonly label: string
}

/** The face one kind's page uses: the listing, installations, and what the library can add. */
export interface LibraryKindFace extends Omit<LibraryFace, 'hooks'>, Omit<InstallFace, 'hooks'>, Omit<CatalogFace, 'hooks'> {
  /** Bound by the renderer as `useLibrary`, `usePreferences`, `useSelection`, `useWorkspaces`, `useInstall`, and `useCatalog`. */
  hooks: LibraryFace['hooks'] & InstallFace['hooks'] & CatalogFace['hooks']
}

/** The face of the Library's own `library.page` entries: one kind's face and the kind it shows. */
export interface LibraryKindPageFace extends LibraryKindFace {
  readonly kind: CapabilityKind
}

/** The face the Library's frame injects: the registered pages and the selected one. */
export interface LibraryPanelFace {
  /** Bound by the renderer as `usePage` and `usePages`. */
  hooks: {
    page: SnapshotStore<LibraryPageId>
    pages: HostObservable<readonly LibraryPageEntry[]>
  }
  /**
   * Select a rail page.
   * @param page - id of a registered page.
   */
  openPage: (page: LibraryPageId) => void
}

/**
 * Whether a page lists one of the Library's own resource kinds.
 * @param id - the page id.
 * @returns true for the Skills and the MCP servers page.
 */
export function isKindPage(id: LibraryPageId): boolean {
  return LIBRARY_ENTRY_KINDS.some(kind => kind === id)
}

/**
 * Resolve a stored page id against the registered pages.
 * @param id - the stored page id.
 * @param pages - the registered pages in rail order.
 * @returns the page to show: the stored one, or the first when it is not registered; undefined without any page.
 */
export function resolveLibraryPage(id: LibraryPageId, pages: readonly LibraryPageEntry[]): LibraryPageEntry | undefined {
  return pages.find(page => page.id === id) ?? pages[0]
}

/**
 * Project the registered `library.page` entries into rail rows, relabeled when the language changes.
 * @param ctx - the context whose slot registry and locale the projection follows.
 * @returns the observable list in registration order.
 */
export function libraryPagesSource(ctx: ClientContext): HostObservable<readonly LibraryPageEntry[]> {
  let version = -1
  let revision = -1
  let pages: readonly LibraryPageEntry[] = []
  return {
    getSnapshot: () => {
      const nextVersion = ctx.slots.getVersion('library.page')
      const nextRevision = ctx.locale.getSnapshot().revision
      if (nextVersion !== version || nextRevision !== revision) {
        version = nextVersion
        revision = nextRevision
        pages = ctx.slots.entries('library.page').map(({ options }) => {
          /* v8 ignore next -- list-slot registration requires id */
          const id = options.id ?? ''
          return { id, label: resolveSlotLabel(options.label) ?? id }
        })
      }
      return pages
    },
    subscribe: (listener) => {
      const offs = [ctx.slots.subscribe('library.page', listener), ctx.locale.subscribe(listener)]
      return () => { for (const off of offs) off() }
    },
  }
}
