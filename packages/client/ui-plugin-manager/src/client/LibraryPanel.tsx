/**
 * The Library page: a rail of the registered `library.page` entries with their counts, the resource kinds first, and
 * the selected page beside it.
 */
import { useCallback, type ReactNode } from 'react'
import type { InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { isKindPage, resolveLibraryPage, type LibraryPageEntry, type LibraryPanelFace } from './library-pages.ts'
import css from './LibraryPanel.module.css'

/** Page props: the `main` panel share, the library dictionary, the `library.page` renderer, and the frame's face. */
export type LibraryPanelProps = PropsRuntime<'main'>
  & PropsLocale<'capabilityLibrary'>
  & PropsRenderSlots<'library.page'>
  & InjectFace<LibraryPanelFace>

/**
 * Render the Library page.
 * @param props - the dictionary, the page renderer, and the frame's face.
 * @returns the rail and the selected page.
 */
export function LibraryPanel(props: LibraryPanelProps): ReactNode {
  const { t, renderSlot } = props
  const stored = props.usePage(page => page)
  const pages = props.usePages(list => list)
  const page = resolveLibraryPage(stored, pages)
  const group = (heading: string, entries: readonly LibraryPageEntry[]): ReactNode => entries.length === 0
    ? null
    : (
      <div className={css.railGroup}>
        <h2 className={css.railHeading}>{heading}</h2>
        <ul className={css.railEntries}>
          {entries.map(entry => <RailEntry key={entry.id} {...props} entry={entry} current={entry.id === page?.id} />)}
        </ul>
      </div>
    )

  return (
    <section className={css.page} aria-label={t('panel')} data-library-panel="">
      <nav className={css.rail} aria-label={t('rail.label')}>
        <header className={css.railHead} data-window-drag="">
          <h1 className={css.railTitle}>{t('panel')}</h1>
        </header>
        <div className={css.railBody}>
          {group(t('rail.capabilities'), pages.filter(entry => isKindPage(entry.id)))}
          {group(t('rail.presets'), pages.filter(entry => !isKindPage(entry.id)))}
        </div>
      </nav>
      {/* Each page starts at its top, so a new one gets a scroller of its own. */}
      <div key={page?.id} className={css.scroll}>
        <div className={css.content} data-library-page={page?.id}>
          {page === undefined ? null : renderSlot('library.page', { view: 'page' }, { only: page.id })}
        </div>
      </div>
    </section>
  )
}

function RailEntry({ entry, current, openPage, renderSlot }: LibraryPanelProps & {
  readonly entry: LibraryPageEntry
  readonly current: boolean
}): ReactNode {
  const open = useCallback(() => { openPage(entry.id) }, [entry.id, openPage])
  return (
    <li>
      <button type="button" className={css.railEntry} aria-current={current ? 'page' : undefined} data-library-rail={entry.id} onClick={open}>
        <span className={css.railIcon} aria-hidden="true">{renderSlot('library.page', { view: 'icon' }, { only: entry.id })}</span>
        <span className={css.railLabel}>{entry.label}</span>
        <span className={css.railCount}>{renderSlot('library.page', { view: 'count' }, { only: entry.id })}</span>
      </button>
    </li>
  )
}
