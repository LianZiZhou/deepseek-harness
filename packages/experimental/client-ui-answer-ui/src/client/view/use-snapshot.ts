/** Subscribes a component to a snapshot store passed as a plain value. */
import { useCallback, useSyncExternalStore } from 'react'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'

/**
 * Read a store and render again when it changes.
 * @param store - store whose identity stays the same while its state changes.
 * @returns the current state.
 */
export function useSnapshot<State>(store: ObservableSnapshot<State>): State {
  const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store])
  return useSyncExternalStore(subscribe, () => store.getSnapshot())
}
