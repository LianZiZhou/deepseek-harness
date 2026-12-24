/** A Host stream of whole sets, followed into one store while the page is registered. */

import type { ClientRemote } from '@deepseek-ai/dsh-api-gateway/client'
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'

/** The Remote stream error code that asks the Gateway to reconnect. */
const CARRIER_LOST = 'gateway/carrier-lost'

/** How to open one set stream. */
export interface HostSetOptions<Frame, Item> {
  /** Stream name in diagnostics. */
  readonly name: string
  readonly open: (signal: AbortSignal) => AsyncIterable<Frame>
  /** The complete set a frame carries. */
  readonly read: (frame: Frame) => readonly Item[]
}

/**
 * Follow one Host set. The last set stays while the carrier reconnects, and the set empties when the stream fails for
 * good, because its items can no longer be known to run.
 * @param remote - Client Remote captured while the plugin context is current.
 * @param options - the stream and how to read its frames.
 * @returns the latest set and the disposer that stops the stream.
 */
export function followHostSet<Frame, Item>(
  remote: Pick<ClientRemote, '$stream'>, options: HostSetOptions<Frame, Item>,
): { readonly set: ObservableSnapshot<readonly Item[]>; readonly dispose: () => void } {
  const set = createSnapshotStore<readonly Item[]>([])
  const stream = remote.$stream<Frame>({
    name: options.name,
    open: options.open,
    // The set has no natural end while followed: an end after the first frame is a carrier interruption.
    ended: accepted => accepted
      ? Object.assign(new Error(`${options.name} ended before release`), { code: CARRIER_LOST } as const)
      : new Error(`${options.name} ended before its first frame`),
  })
  const lifetime = new AbortController()
  void (async () => {
    try {
      for await (const frame of stream) {
        if (lifetime.signal.aborted) return
        set.set(options.read(frame.value))
        frame.accept()
      }
    } catch (error) {
      if (lifetime.signal.aborted) return
      set.set([])
      console.error(`[ui-running] ${options.name} stopped. Reload the page to follow it again:`, error)
    }
  })()
  return {
    set,
    dispose: () => {
      lifetime.abort()
      void stream.dispose()
    },
  }
}
