/**
 * The Library page: a rail of the resource kinds with their counts and the settings pages of prompt templates and
 * scenario kits, and the selected kind's list or settings page beside it.
 */
import { useCallback, useEffect, useMemo, type ReactNode } from 'react'
import type { CapabilityKind } from '@deepseek-ai/dsh-api-remotes/client'
import {
  IconAgentPresetOutlineRegular, IconHubOutlineRegular, IconSettingsOutlineRegular, IconSlidersTwoOutlineRegular,
  IconSkillOutlineRegular, type IconProps,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  InjectFace, PropsLocale, PropsRenderFactories, PropsRuntime,
} from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: the `settings.section.view` Factory the page renders a settings page through.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { LibraryDetail } from './LibraryDetail.tsx'
import { LIBRARY_ENTRY_KINDS } from './library-model.ts'
import { resolveLibraryPage, type LibraryPanelFace } from './library-pages.ts'
import css from './LibraryPanel.module.css'

/** Page props: the `main` panel share, the library dictionary, the Factory renderer, and the Library face. */
export type LibraryPanelProps = PropsRuntime<'main'>
  & PropsLocale<'capabilityLibrary'>
  & PropsRenderFactories
  & InjectFace<LibraryPanelFace>

const KIND_ICONS: Readonly<Record<CapabilityKind, (props: IconProps) => ReactNode>> = {
  skill: IconSkillOutlineRegular,
  mcp: IconHubOutlineRegular,
}

const SETTINGS_ICONS: ReadonlyMap<string, (props: IconProps) => ReactNode> = new Map([
  ['prompt-presets', IconSlidersTwoOutlineRegular],
  ['scenario-kits', IconAgentPresetOutlineRegular],
])

/**
 * Render the Library page and read the listing on first display.
 * @param props - the dictionary, the Factory renderer, and the Library face.
 * @returns the rail and the selected page.
 */
export function LibraryPanel(props: LibraryPanelProps): ReactNode {
  const { t, ensure, openPage, renderFactorySlot } = props
  useEffect(() => { ensure() }, [ensure])
  const stored = props.usePage(page => page)
  const settingsPages = props.useSettingsPages(pages => pages)
  const status = props.useLibrary(state => state.status)
  const items = props.useLibrary(state => state.items)
  const counts = useMemo(() => {
    const result: Record<CapabilityKind, number> = { skill: 0, mcp: 0 }
    for (const item of items) result[item.kind] += 1
    return result
  }, [items])
  const page = resolveLibraryPage(stored, settingsPages)
  const showSkills = useCallback((): void => { openPage('skill') }, [openPage])

  return (
    <section className={css.page} aria-label={t('panel')} data-library-panel="">
      <nav className={css.rail} aria-label={t('rail.label')}>
        <header className={css.railHead} data-window-drag="">
          <h1 className={css.railTitle}>{t('panel')}</h1>
        </header>
        <div className={css.railBody}>
          <RailGroup heading={t('rail.capabilities')}>
            {LIBRARY_ENTRY_KINDS.map(kind => (
              <RailEntry
                key={kind}
                id={kind}
                label={t(kind === 'skill' ? 'entry.skill' : 'entry.mcp')}
                icon={KIND_ICONS[kind]}
                count={status === 'ready' ? counts[kind] : undefined}
                current={page.kind === 'capability' && page.capability === kind}
                onOpen={openPage}
              />
            ))}
          </RailGroup>
          {settingsPages.length === 0
            ? null
            : (
              <RailGroup heading={t('rail.presets')}>
                {settingsPages.map(entry => (
                  <RailEntry
                    key={entry.id}
                    id={entry.id}
                    label={entry.label}
                    icon={SETTINGS_ICONS.get(entry.id) ?? IconSettingsOutlineRegular}
                    count={undefined}
                    current={page.kind === 'settings' && page.id === entry.id}
                    onOpen={openPage}
                  />
                ))}
              </RailGroup>
            )}
        </div>
      </nav>
      <div className={css.scroll}>
        <div className={css.content} data-library-page={page.kind === 'capability' ? page.capability : page.id}>
          {page.kind === 'capability'
            ? <LibraryDetail {...props} kind={page.capability} />
            : renderFactorySlot('settings.section.view', { id: page.id, close: showSkills })}
        </div>
      </div>
    </section>
  )
}

function RailGroup({ heading, children }: { readonly heading: string; readonly children: ReactNode }): ReactNode {
  return (
    <div className={css.railGroup}>
      <h2 className={css.railHeading}>{heading}</h2>
      <ul className={css.railEntries}>{children}</ul>
    </div>
  )
}

function RailEntry({ id, label, icon: Icon, count, current, onOpen }: {
  readonly id: string
  readonly label: string
  readonly icon: (props: IconProps) => ReactNode
  readonly count: number | undefined
  readonly current: boolean
  readonly onOpen: (id: string) => void
}): ReactNode {
  return (
    <li>
      <button
        type="button"
        className={css.railEntry}
        aria-current={current ? 'page' : undefined}
        data-library-rail={id}
        onClick={() => { onOpen(id) }}
      >
        <Icon size={16} className={css.railIcon} />
        <span className={css.railLabel}>{label}</span>
        {count === undefined ? null : <span className={css.railCount}>{count}</span>}
      </button>
    </li>
  )
}
