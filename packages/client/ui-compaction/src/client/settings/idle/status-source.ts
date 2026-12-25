/** What is planned for one idle Session, followed while its composer shows it. */

import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { IdleStatus, IdleStatusFrame } from '@deepseek-ai/dsh-idle-context/types'

/** A status with the difference between the Host's clock and this one. */
export interface LiveIdleStatus {
  readonly status: IdleStatus
  /** Add to `Date.now()` to read the Host's clock. */
  readonly skewMs: number
}

/** The part of a reconnecting Remote stream that the source reads. */
export interface IdleStream extends AsyncIterable<{ readonly value: IdleStatusFrame; accept(): void }> {
  dispose(): Promise<void>
}

/**
 * Build the observable status of one Session. The first subscriber opens the stream and the last one closes it.
 * @param open - opens one reconnecting status stream.
 * @param failed - receives a terminal stream failure; the status is `null` from then on.
 * @returns the observable status; `null` while there is nothing to show.
 */
export function createIdleSource(open: () => IdleStream, failed: (error: unknown) => void): ObservableSnapshot<LiveIdleStatus | null> {
  const state = createSnapshotStore<LiveIdleStatus | null>(null)
  const start = (): (() => void) => {
    const lifetime = { stopped: false }
    const stream = open()
    void (async () => {
      try {
        for await (const item of stream) {
          if (lifetime.stopped) return
          item.accept()
          const frame = item.value
          state.set(frame.kind === 'none' ? null : { status: frame.status, skewMs: frame.now - Date.now() })
        }
      } catch (error) {
        if (lifetime.stopped) return
        state.set(null)
        failed(error)
      }
    })()
    return () => {
      lifetime.stopped = true
      state.set(null)
      void stream.dispose()
    }
  }
  const subscribers = new Set<symbol>()
  let stop: (() => void) | undefined
  return {
    getSnapshot: () => state.getSnapshot(),
    subscribe: (listener) => {
      const subscriber = Symbol('subscriber')
      const unsubscribe = state.subscribe(listener)
      subscribers.add(subscriber)
      stop ??= start()
      return () => {
        if (!subscribers.delete(subscriber)) return
        unsubscribe()
        if (subscribers.size > 0) return
        stop?.()
        stop = undefined
      }
    },
  }
}
