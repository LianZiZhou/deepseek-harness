/** Windows and thresholds of the models that the page estimates and advises on, read from the Host by provider. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { CompactionModelFacts } from '@deepseek-ai/dsh-compaction-control/types'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'

/** Models by provider id. A provider that is still read has no entry; one whose read failed has an empty list. */
export type ModelFacts = ReadonlyMap<string, readonly CompactionModelFacts[]>

/** Reads each provider's models once, and again after they changed. */
export class ModelFactsReader {
  /** Facts read so far, bound by the renderer as `useModelFacts`. */
  readonly store: SnapshotStore<ModelFacts> = createSnapshotStore<ModelFacts>(new Map())
  /** The latest read of each provider, so an answer that a later read replaced is dropped. */
  private readonly reads = new Map<string, symbol>()

  /** @param ctx - context that provides `remote:compactionControl`. */
  constructor(private readonly ctx: Context) {}

  /**
   * Read providers that were not read before.
   * @param providers - provider ids.
   */
  ensure(providers: readonly string[]): void {
    for (const provider of providers) if (!this.reads.has(provider)) void this.read(provider)
  }

  /** Read every provider again that was asked for. */
  refresh(): void {
    for (const provider of this.reads.keys()) void this.read(provider)
  }

  /** Drop the answers of reads in flight. */
  dispose(): void { this.reads.clear() }

  private async read(provider: string): Promise<void> {
    const generation = Symbol(provider)
    this.reads.set(provider, generation)
    const response = await this.ctx.remote.compactionControl.describeProvider(provider)
    if (this.reads.get(provider) !== generation) return
    // Without the facts the estimate shows an example, so a failure needs no message of its own.
    this.store.set(new Map(this.store.getSnapshot()).set(provider, response.ok ? response.value.models : []))
  }
}
