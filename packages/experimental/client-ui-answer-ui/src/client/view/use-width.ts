/** Element width as state. */
import { useLayoutEffect, useState } from 'react'

/**
 * Follow a figure's width, because SVG text must not scale with it.
 * @returns the element's ref callback and its width in pixels, 0 before the first measurement.
 */
export function useWidth(): [(element: HTMLElement | null) => void, number] {
  const [element, setElement] = useState<HTMLElement | null>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    if (element === null) return
    const measure = (): void => { setWidth(Math.floor(element.clientWidth)) }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [element])
  return [setElement, width]
}
