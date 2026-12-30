/**
 * The models.dev catalog the template match editor offers as a vendor,
 * family, version, and model tree, with its freshness and a manual refresh.
 *
 * It is read when an editor first shows the tree, and again when the Host
 * reports `model-catalog/updated` or after a refresh this page started; a
 * deployment without the catalog answers `unavailable` and the editor keeps
 * its typed selectors only.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { ModelCatalogHierarchy, ModelCatalogStatus } from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'

/** What the tree picker renders. */
export interface ModelsDevState {
  /** `idle` before the first read; `unavailable` when the deployment mounts no catalog. */
  readonly status: 'idle' | 'loading' | 'ready' | 'unavailable' | 'error'
  /** The tree of the latest successful read. */
  readonly hierarchy: ModelCatalogHierarchy | null
  /** Freshness of that read. */
  readonly catalog: ModelCatalogStatus | null
  /** Whether a refresh this page started is running. */
  readonly refreshing: boolean
  /** The Host's message for the latest refused read or refresh; null once another one starts. */
  readonly failure: string | null
  /** The outcome of the latest refresh this page started, until the next one. */
  readonly refreshed: 'updated' | 'not-modified' | null
}

const INITIAL: ModelsDevState = {
  status: 'idle', hierarchy: null, catalog: null, refreshing: false, failure: null, refreshed: null,
}

/** Reads `modelCatalog.status` and `modelCatalog.hierarchy` for the match editor. */
export class PromptPresetModelsDevController {
  /** Catalog snapshot, bound by the renderer as `usePromptPresetModelsDev`. */
  readonly store: SnapshotStore<ModelsDevState> = createSnapshotStore(INITIAL)
  /** Monotonic read generation, so a superseded reply cannot overwrite a newer one. */
  private generation = 0
  private disposed = false

  /** Read through a call so a check after an `await` sees a dispose that ran meanwhile. */
  private isDisposed(): boolean {
    return this.disposed
  }

  /** @param ctx - the plugin context whose `remote:modelCatalog` answers the catalog. */
  constructor(private readonly ctx: ClientContext) {}

  private set(patch: Partial<ModelsDevState>): void {
    this.store.set({ ...this.store.getSnapshot(), ...patch })
  }

  /** Read the catalog once, unless a read already ran or is running. */
  ensure(): void {
    if (this.store.getSnapshot().status === 'idle') void this.load()
  }

  /** Re-read after the Host replaced its content; an unread catalog stays unread. */
  invalidate(): void {
    if (this.store.getSnapshot().status !== 'idle') void this.load()
  }

  /**
   * Read status and tree now, superseding a read in flight. The last tree stays
   * visible while loading and after a failure.
   * @returns when this read settles or is superseded.
   */
  async load(): Promise<void> {
    if (this.disposed) return
    const generation = ++this.generation
    if (this.store.getSnapshot().hierarchy === null) this.set({ status: 'loading' })
    const [status, hierarchy] = await Promise.all([
      this.ctx.remote.modelCatalog.status(),
      this.ctx.remote.modelCatalog.hierarchy(),
    ])
    if (generation !== this.generation) return
    if (!status.ok || !hierarchy.ok) {
      const error = !status.ok ? status.error : !hierarchy.ok ? hierarchy.error : undefined
      /* v8 ignore next -- one of the two replies failed to reach this branch. */
      if (error === undefined) return
      if (error.code === 'gateway/invocation-unavailable') {
        this.set({ status: 'unavailable', failure: null })
        return
      }
      this.set({ status: 'error', failure: error.message })
      return
    }
    this.set({ status: 'ready', hierarchy: hierarchy.value, catalog: status.value, failure: null })
  }

  /**
   * Ask the Host to download models.dev now, then re-read the tree. A refusal,
   * such as a deployment with network refresh off, keeps the served tree and
   * shows the Host's message.
   * @returns when the refresh and the re-read settle.
   */
  async refresh(): Promise<void> {
    if (this.disposed || this.store.getSnapshot().refreshing) return
    this.set({ refreshing: true, failure: null, refreshed: null })
    const result = await this.ctx.remote.modelCatalog.refresh()
    if (this.isDisposed()) return
    if (!result.ok) {
      this.set({ refreshing: false, failure: result.error.message })
      return
    }
    this.set({ refreshing: false, refreshed: result.value.outcome, catalog: result.value.status })
    await this.load()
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
