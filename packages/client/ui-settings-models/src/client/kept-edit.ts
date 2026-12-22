/** Holds what an editor of the providers page has not saved while another panel replaces the page. */

import { useEffect } from 'react'

/** The holder of one shown page: the page's editor writes it, and reads it when the page is shown again. */
export interface KeptEdit<T> {
  current: T | undefined
}

/**
 * Keep an editor's unsaved values up to date in its page's holder.
 * @param holder - the page's holder; without one nothing is kept.
 * @param value - the unsaved values, the same object until one changes; `undefined` when there is nothing to keep, as
 * while a save is running, whose outcome would make them stale.
 */
export function useKeptEdit<T>(holder: KeptEdit<T> | undefined, value: T | undefined): void {
  useEffect(() => { if (holder !== undefined) holder.current = value }, [holder, value])
}
