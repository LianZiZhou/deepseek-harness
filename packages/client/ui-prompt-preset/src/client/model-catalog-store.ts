/**
 * The Host model catalog the automatic-selection editor offers as checkboxes.
 *
 * The catalog is read on demand, when an editor first shows it, and again on
 * an explicit refresh or an adapter change; it never gates saving, because a
 * typed pattern is valid whether or not a listed model matches it.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { ModelProviderGroup } from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'

/** What the editor renders for the model catalog. */
export interface ModelCatalogState {
  /** `idle` before the first read. */
  status: 'idle' | 'loading' | 'ready' | 'error'
  /** Provider groups from the latest successful read. */
  groups: readonly ModelProviderGroup[]
  /** Whether any provider-local catalog request failed in the latest read. */
  partial: boolean
}

const INITIAL: ModelCatalogState = { status: 'idle', groups: [], partial: false }

/** Reads `session/modelCatalog` for the prompt-preset editor. */
export class PromptPresetModelCatalogController {
  /** Catalog snapshot, bound by the renderer as `usePromptPresetModelCatalog`. */
  readonly store: SnapshotStore<ModelCatalogState> = createSnapshotStore(INITIAL)
  /** Monotonic read generation, so a superseded reply cannot overwrite a newer one. */
  private generation = 0
  private disposed = false

  /** @param ctx - the plugin context whose `remote.session` answers the catalog. */
  constructor(private readonly ctx: ClientContext) {}

  /** Read the catalog once, unless a read already ran or is running. */
  ensure(): void {
    if (this.store.getSnapshot().status === 'idle') void this.refresh()
  }

  /** Re-read the catalog after it was shown once; an unread catalog stays unread. */
  invalidate(): void {
    if (this.store.getSnapshot().status !== 'idle') void this.refresh()
  }

  /**
   * Read the catalog now, superseding a read in flight. Groups from the last
   * successful read stay visible while loading and after a failure.
   * @returns when this read settles or is superseded.
   */
  async refresh(): Promise<void> {
    if (this.disposed) return
    const generation = ++this.generation
    this.store.set({ ...this.store.getSnapshot(), status: 'loading' })
    const response = await this.ctx.remote.session.modelCatalog()
    if (generation !== this.generation) return
    this.store.set(response.ok
      ? { status: 'ready', groups: response.value.groups, partial: response.value.failures.length > 0 }
      : { ...this.store.getSnapshot(), status: 'error' })
  }

  /** Forget the Host's catalog after a reconnect; the next editor reads it again. */
  reset(): void {
    this.generation += 1
    this.store.set(INITIAL)
  }

  /** Suppress late settlements. */
  dispose(): void {
    this.disposed = true
    this.generation += 1
  }
}
