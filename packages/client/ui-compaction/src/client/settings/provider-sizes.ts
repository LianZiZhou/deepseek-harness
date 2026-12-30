/** Sizes of one provider's page: the stored choices, the facts of its models, and writes that apply at once. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { CompactionControlSettings, CompactionModelFacts } from '@deepseek-ai/dsh-compaction-control/types'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SettingsFormScope } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { sizeWrite, type ProviderSizes } from './sizes.ts'

/** The stored sizes a provider page reads. */
export interface StoredSizes {
  /** Whether the Host serves the settings. */
  readonly available: boolean
  /** Whether the Host document accepts writes. */
  readonly writable: boolean
  /** Size for models without a more specific one; `''` keeps the shipped policy. */
  readonly global: string
  readonly providers: ProviderSizes
}

/** The models of the provider whose page is shown. */
export interface ProviderModelsState {
  /** Provider the models belong to; `undefined` before the first page. */
  readonly provider: string | undefined
  readonly status: 'loading' | 'ready' | 'error'
  /** The provider's latest list, which stays while it is read again and after a failure; absent before the first one. */
  readonly models?: readonly CompactionModelFacts[] | undefined
}

/** The registration-side face the provider section injects. */
export interface ProviderSizesFace {
  hooks: {
    /** Stored sizes bound by the renderer as useStoredSizes. */
    storedSizes: SnapshotStore<StoredSizes>
    /** Model facts bound by the renderer as useProviderModels. */
    providerModels: SnapshotStore<ProviderModelsState>
  }
  /** Read the models of the provider whose page is shown. */
  showProvider: (provider: string) => void
  /** Read the shown provider's models again after a failure. */
  retryModels: () => void
  /** Store or clear one size at once; resolves to whether the Host accepted it. */
  storeSize: (provider: string, model: string | undefined, value: string) => Promise<boolean>
}

const NO_MODELS: ProviderModelsState = { provider: undefined, status: 'loading' }

/** Serves the compact-at section of every provider page. */
export class ProviderSizesController {
  private readonly sizes: SnapshotStore<StoredSizes>
  private readonly models: SnapshotStore<ProviderModelsState> = createSnapshotStore(NO_MODELS)
  private readonly unsubscribe: () => void
  /** Settles with the last write, so each write is built from the sizes the one before it left. */
  private writes: Promise<unknown> = Promise.resolve()
  /** Counts reads, so an answer that a later read replaced is dropped. */
  private generation = 0

  /**
   * @param ctx - context that provides `remote:compactionControl`.
   * @param scope - the bound settings scope of the `compaction-control` namespace.
   */
  constructor(private readonly ctx: Context, private readonly scope: SettingsFormScope<CompactionControlSettings>) {
    this.sizes = createSnapshotStore(this.stored())
    this.unsubscribe = scope.subscribe(() => { this.sizes.set(this.stored()) })
  }

  /**
   * Build the face the section's slot registration injects.
   * @returns the section's snapshots and actions.
   */
  inject(): ProviderSizesFace {
    return {
      hooks: { storedSizes: this.sizes, providerModels: this.models },
      showProvider: (provider) => { if (this.models.getSnapshot().provider !== provider) void this.read(provider) },
      retryModels: () => { this.refresh() },
      storeSize: (provider, model, value) => this.store(provider, model, value),
    }
  }

  /** Read the shown provider's models again, after its adapter or a model changed. */
  refresh(): void {
    const { provider } = this.models.getSnapshot()
    if (provider !== undefined) void this.read(provider)
  }

  /** Release the settings subscription and drop the answer of a read in flight. */
  dispose(): void {
    this.generation += 1
    this.unsubscribe()
  }

  private stored(): StoredSizes {
    const { status, writable, value } = this.scope.getSnapshot()
    return { available: status === 'ready', writable, global: value?.compactAt ?? '', providers: value?.providers ?? {} }
  }

  private async read(provider: string): Promise<void> {
    const generation = ++this.generation
    const shown = this.models.getSnapshot()
    this.models.set({ provider, status: 'loading', models: shown.provider === provider ? shown.models : undefined })
    const response = await this.ctx.remote.compactionControl.describeProvider(provider)
    if (generation !== this.generation) return
    this.models.set(response.ok
      ? { provider, status: 'ready', models: response.value.models }
      : { ...this.models.getSnapshot(), status: 'error' })
  }

  private store(provider: string, model: string | undefined, value: string): Promise<boolean> {
    const write = this.writes.then(async (): Promise<boolean> => {
      const { value: section, base } = this.scope.getSnapshot()
      if (section === undefined) return false
      const ops = sizeWrite(section, base, provider, model, value)
      if (ops.length === 0) return true
      try {
        return await this.scope.mutate(ops)
      } catch (_transportFailure) {
        // The connection dropped before an answer; the section reports it as a write that was not stored.
        return false
      }
    })
    this.writes = write
    return write
  }
}
