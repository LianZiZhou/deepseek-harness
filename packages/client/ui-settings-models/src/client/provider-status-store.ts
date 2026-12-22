/** Runtime facts the provider pages show beside the stored settings: resting accounts and the models.dev catalog. */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { LlmAccountStatus, ModelCatalogStatus } from '@deepseek-ai/dsh-api-remotes/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'

/** What the store publishes. */
export interface ProviderStatusState {
  /** Whether a page asked for these facts; background events read nothing before that. */
  readonly asked: boolean
  /** One entry per account of every running provider. */
  readonly accounts: readonly LlmAccountStatus[]
  /** The models.dev catalog; absent while unread and in a composition without it. */
  readonly catalog: ModelCatalogStatus | undefined
  /** Whether a refresh this page started is running. */
  readonly syncing: boolean
  /** Why the last refresh this page started failed. */
  readonly syncFailure: string | undefined
}

/** Reads account and catalog states, and refreshes the catalog on request. */
export class ProviderStatusStore {
  /** The snapshot provider pages render from. */
  readonly store: SnapshotStore<ProviderStatusState> = createSnapshotStore<ProviderStatusState>({
    asked: false, accounts: [], catalog: undefined, syncing: false, syncFailure: undefined,
  })

  /** @param remote - the page plugin's Remote namespaces. */
  constructor(private readonly remote: ClientContext['remote']) {}

  /**
   * Read both facts once, for the first page that shows them.
   * @returns when both answers are published.
   */
  async ensure(): Promise<void> {
    if (this.store.getSnapshot().asked) return
    this.store.set({ ...this.store.getSnapshot(), asked: true })
    await this.reload()
  }

  /**
   * Read both facts again, after a page asked for them.
   * @returns when both answers are published.
   */
  async reload(): Promise<void> {
    await Promise.all([this.reloadAccounts(), this.reloadCatalog()])
  }

  /**
   * Read the account states again. A refused read keeps the last ones, which only annotate the rows.
   * @returns when the answer is published.
   */
  async reloadAccounts(): Promise<void> {
    if (!this.store.getSnapshot().asked) return
    const answer = await this.remote.llm.listAccountStatuses()
    if (answer.ok) this.store.set({ ...this.store.getSnapshot(), accounts: answer.value })
  }

  /**
   * Read the catalog state again. A composition without the catalog refuses, and its pages offer no synchronization.
   * @returns when the answer is published.
   */
  async reloadCatalog(): Promise<void> {
    if (!this.store.getSnapshot().asked) return
    const answer = await this.remote.modelCatalog.status()
    this.store.set({ ...this.store.getSnapshot(), catalog: answer.ok ? answer.value : undefined })
  }

  /**
   * Download models.dev now.
   * @returns when the catalog state after the download is published.
   */
  async sync(): Promise<void> {
    if (this.store.getSnapshot().syncing) return
    this.store.set({ ...this.store.getSnapshot(), syncing: true, syncFailure: undefined })
    const answer = await this.remote.modelCatalog.refresh()
    this.store.set({
      ...this.store.getSnapshot(),
      syncing: false,
      ...answer.ok ? { catalog: answer.value.status } : { syncFailure: answer.error.message },
    })
  }
}
