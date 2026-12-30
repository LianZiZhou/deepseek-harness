/** Figures that the Host computed from the user's own requests. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { CompactionInsights } from '@deepseek-ai/dsh-compaction-insights/types'

/** What the page renders of the figures. */
export interface UsageState {
  /** Whether an answer is awaited. */
  readonly busy: boolean
  /** Whether the latest request failed; the figures before it stay. */
  readonly failed: boolean
  /** Absent before the first answer, and always on a Host that does not compute them. */
  readonly insights?: CompactionInsights
}

/** Reads the figures when the page shows them. */
export class UsageReader {
  /** Figures read last, bound by the renderer as `useUsage`. */
  readonly store: SnapshotStore<UsageState> = createSnapshotStore<UsageState>({ busy: false, failed: false })
  /** Counts requests, so an answer that a later one replaced is dropped. */
  private generation = 0

  /** @param ctx - context whose Host can provide `remote:compactionInsights`. */
  constructor(private readonly ctx: Context) {}

  /** Read the newest figures; while older Sessions are not counted, let the Host count some of them. */
  ensure(): void { void this.request('read') }

  /** Compute the figures again. */
  update(): void { void this.request('refresh') }

  /** Compute figures that were shown before again, after the settings they depend on changed. */
  invalidate(): void {
    if (this.store.getSnapshot().insights !== undefined) this.update()
  }

  /** Drop the answer of a request in flight. */
  dispose(): void { this.generation += 1 }

  private async request(action: 'read' | 'refresh'): Promise<void> {
    const remote = this.ctx.get('remote:compactionInsights') as Context['remote']['compactionInsights'] | undefined
    if (remote === undefined) return
    const generation = ++this.generation
    this.store.set({ ...this.store.getSnapshot(), busy: true, failed: false })
    const response = await remote[action]()
    if (generation !== this.generation) return
    if (!response.ok) {
      this.store.set({ ...this.store.getSnapshot(), busy: false, failed: true })
      return
    }
    const incomplete = action === 'read' && response.value.unreadSessions > 0
    this.store.set({ busy: incomplete, failed: false, insights: response.value })
    if (incomplete) await this.request('refresh')
  }
}
