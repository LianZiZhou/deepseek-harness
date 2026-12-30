/** Keyboard focus and scrolling of a page that shows a list, and one entry of it at a time. */
import { useEffect, useRef, type ReactNode } from 'react'
import { focusWithoutRing } from '../focus.ts'
import css from './PageRoot.module.css'

/** Props of {@link PageRoot}. */
export interface PageRootProps {
  /** Id of the entry whose page shows, the empty string for a new one, and null for the list. */
  readonly entry: string | null
  /** The list with its {@link PageRow}s, or the entry's page; either starts with a {@link PageHeading}. */
  readonly children: ReactNode
}

function scroller(element: HTMLElement): HTMLElement | undefined {
  for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
    if (/auto|scroll/u.test(getComputedStyle(parent).overflowY)) return parent
  }
  return undefined
}

/**
 * Render the list or an entry's page, and keep keyboard focus in it. An entry's page opens at its top with focus on
 * its title, unless one of its fields has taken focus; the list returns focus to the row of the entry that closed.
 * When a focused control leaves the page, as a save bar does after the save, focus moves to the title.
 * @param props - the shown entry and the content.
 * @returns the content in a wrapper that takes no part in layout.
 */
export function PageRoot({ entry, children }: PageRootProps): ReactNode {
  const root = useRef<HTMLDivElement>(null)
  const shown = useRef(entry)
  const focused = useRef<Element | null>(null)
  useEffect(() => {
    const element = root.current
    /* v8 ignore next -- the wrapper is mounted whenever this effect runs. */
    if (element === null) return
    const remember = (event: FocusEvent): void => { focused.current = event.target as Element }
    element.addEventListener('focusin', remember)
    return () => { element.removeEventListener('focusin', remember) }
  }, [])
  // Every render may have removed the focused control, so this runs after each one.
  useEffect(() => {
    const element = root.current
    /* v8 ignore next -- the wrapper is mounted whenever this effect runs. */
    if (element === null) return
    const previous = shown.current
    shown.current = entry
    // Storing a new entry gives its page an id, and the page stays.
    const moved = previous !== entry && (previous !== '' || entry === null)
    if (moved) scroller(element)?.scrollTo({ top: 0 })
    else if (focused.current === null || focused.current.isConnected) return
    focused.current = null
    const title = element.querySelector<HTMLElement>('[data-page-title]')
    const active = document.activeElement
    // A field or a dialog that holds focus keeps it; the title only held it for the page that was left.
    if (active !== null && active !== document.body && !(moved && active === title)) return
    const row = moved && entry === null
      ? [...element.querySelectorAll<HTMLElement>('[data-page-entry]')].find(candidate => candidate.dataset['pageEntry'] === previous)
      : undefined
    const target = row ?? title
    if (target !== null) focusWithoutRing(target, { preventScroll: !moved })
  })
  return <div ref={root} className={css.root}>{children}</div>
}
