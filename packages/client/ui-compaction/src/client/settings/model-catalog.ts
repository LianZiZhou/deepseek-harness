/** The Host's model catalog, read when the compaction page first shows it. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { ModelCatalogSelection, ModelProviderGroup } from '@deepseek-ai/dsh-api-settings-controller/types'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'

/** Host events after which a provider can serve other models, or the same ones with other windows or caches. */
export const MODEL_EVENTS = [
  'credentials/record-updated', 'credentials/reference-updated', 'llm/adapters-updated', 'llm/models-updated', 'model-catalog/updated',
] as const

/** What the page renders of the catalog. */
export interface ModelCatalogState {
  /** `idle` before the first read. */
  status: 'idle' | 'loading' | 'ready' | 'error'
  /** Provider groups of the latest successful read. */
  groups: readonly ModelProviderGroup[]
  /** Model of new conversations; absent before the first successful read. */
  default?: ModelCatalogSelection
}

const INITIAL: ModelCatalogState = { status: 'idle', groups: [] }

/** Reads `models/catalog` for the summary-model menu and for the names of providers and models. */
export class SummaryModelCatalog {
  /** Catalog snapshot, bound by the renderer as `useModelCatalog`. */
  readonly store: SnapshotStore<ModelCatalogState> = createSnapshotStore(INITIAL)
  /** Counts reads, so an answer that a later read replaced is dropped. */
  private generation = 0

  /** @param ctx - context that provides `remote:models`. */
  constructor(private readonly ctx: Context) {}

  /** Read the catalog unless it was read before. */
  ensure(): void {
    if (this.store.getSnapshot().status === 'idle') void this.read()
  }

  /** Read the catalog again after providers changed; a catalog nobody asked for stays unread. */
  invalidate(): void {
    if (this.store.getSnapshot().status !== 'idle') void this.read()
  }

  /** Read the catalog again after a failed read. */
  retry(): void { void this.read() }

  /** Drop the answer of a read in flight. */
  dispose(): void { this.generation += 1 }

  /** Read the catalog; the groups of the last successful read stay in view until the answer, and after a failure. */
  private async read(): Promise<void> {
    const generation = ++this.generation
    this.store.set({ ...this.store.getSnapshot(), status: 'loading' })
    const response = await this.ctx.remote.models.catalog()
    if (generation !== this.generation) return
    this.store.set(response.ok
      ? { status: 'ready', groups: response.value.groups, default: response.value.default }
      : { ...this.store.getSnapshot(), status: 'error' })
  }
}
