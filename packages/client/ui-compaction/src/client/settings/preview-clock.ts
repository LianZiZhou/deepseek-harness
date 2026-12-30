/** Time of the gallery's previews: one timer that runs only while a preview on screen may move. */

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type { RefObject } from 'react'
import { SIMULATED_RUN_MS, STILL_MOMENT_MS } from './simulated-run.ts'

/** Distance between two frames; the displays move smoothly between them with their own transitions. */
const FRAME_MS = 100

const noop = (): void => {}

/** Counts simulated time in steps while someone listens, so a preview that was paused goes on where it stopped. */
export class PreviewClock {
  private elapsed = 0
  private timer: ReturnType<typeof setInterval> | undefined
  private readonly listeners = new Set<() => void>()

  /**
   * Run the clock for one preview.
   * @param listener - called after each step.
   * @returns the release; the clock stops with the last one.
   */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    this.timer ??= setInterval(() => { this.step() }, FRAME_MS)
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size > 0) return
      clearInterval(this.timer)
      this.timer = undefined
    }
  }

  /**
   * Read the time.
   * @returns milliseconds since the start of the current simulated run.
   */
  readonly read = (): number => this.elapsed

  private step(): void {
    if (document.hidden) return
    this.elapsed = (this.elapsed + FRAME_MS) % SIMULATED_RUN_MS
    for (const listener of this.listeners) listener()
  }
}

/** Whether an element is on screen; `false` until the browser reports it. */
function useOnScreen(target: RefObject<Element | null>, enabled: boolean): boolean {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const element = target.current
    if (!enabled || element === null) return
    const observer = new IntersectionObserver((entries) => { setShown(entries.at(-1)?.isIntersecting === true) })
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [enabled, target])
  return shown
}

/**
 * Follow the clock while an element is on screen.
 * @param clock - the gallery's clock.
 * @param target - element of the preview.
 * @param still - whether previews must not move.
 * @returns the simulated time to draw.
 */
export function usePreviewTime(clock: PreviewClock, target: RefObject<Element | null>, still: boolean): number {
  // Without the observer nothing tells which previews are visible, so none moves.
  const moves = !still && typeof IntersectionObserver === 'function'
  const shown = useOnScreen(target, moves)
  const running = moves && shown
  const subscribe = useCallback((listener: () => void) => running ? clock.subscribe(listener) : noop, [clock, running])
  const elapsed = useSyncExternalStore(subscribe, clock.read)
  return moves ? elapsed : STILL_MOMENT_MS
}
