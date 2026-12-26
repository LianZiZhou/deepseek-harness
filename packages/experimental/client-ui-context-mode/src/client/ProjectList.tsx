/** Every known project with its savings and switch; opening a row shows that project's details in place. */
import { useCallback, useMemo, useState, type ChangeEvent, type ReactNode } from 'react'
import { IconChevronDownOutlineRegular, IconSearchOutlineRegular, Input } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { WorkspaceTotals } from '@deepseek-ai/dsh-context-mode/types'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import type { ContextModeStatusInjected } from './ContextModeStatus.tsx'
import type { NS } from './locales.ts'
import { ProjectRow } from './ProjectRow.tsx'
import type { ContextModeFormInjected, ContextModeFormState } from './settings-form.ts'
import { usageTotals, type UsageRange } from './usage.ts'
import css from './ContextMode.module.css'

/** A shorter list is scanned faster than it is filtered. */
const FILTER_THRESHOLD = 5

/** The projects of one reading with the form drafts and Host operations their rows use. */
export interface ProjectListProps extends Pick<ContextModeStatusInjected, 'selectProject' | 'report' | 'purge'> {
  readonly rows: readonly WorkspaceTotals[]
  readonly today: string
  readonly home: string | undefined
  readonly range: UsageRange
  /** The project whose details are open. */
  readonly directory: string | undefined
  readonly overrides: ContextModeFormState['projectOverrides']
  readonly enabledByDefault: boolean
  readonly disabled: boolean
  readonly edit: ContextModeFormInjected['edit']
  readonly t: PropsLocale<typeof NS>['t']
}

/**
 * Render the default setting and the project rows, the largest savings of the period first. Projects without any
 * record stay folded until asked for or matched by the filter.
 * @param props - the projects, the period, drafts and operations; `children` is the default-setting row.
 * @returns the projects section.
 */
export function ProjectList({ rows, overrides, edit, directory, children, ...shared }: ProjectListProps & {
  readonly children: ReactNode
}) {
  const { today, range, t } = shared
  const [query, setQuery] = useState('')
  const [unfolded, setUnfolded] = useState(false)
  const onQuery = useCallback((event: ChangeEvent<HTMLInputElement>) => { setQuery(event.currentTarget.value) }, [])
  const onFold = useCallback(() => { setUnfolded(open => !open) }, [])
  const setOverride = useCallback((target: string, enabled: boolean | undefined) => {
    const next = [...overrides]
    const at = next.findIndex(item => item.directory === target)
    // An existing entry keeps its place, so returning to the saved choice leaves nothing to save.
    next.splice(at === -1 ? next.length : at, 1, ...enabled === undefined ? [] : [{ directory: target, enabled }])
    edit('projectOverrides', JSON.stringify(next))
  }, [overrides, edit])
  const index = useMemo(() => new TextSearchIndex(rows, row => ({ substring: [row.directory] })), [rows])
  const ranked = useMemo(() => {
    const kept = new Map(rows.map(row => [row, usageTotals([row], today, range).kept]))
    return rows.filter(row => row.updatedAt > 0 || row.health !== undefined)
      .sort((a, b) => Number(kept.get(b)) - Number(kept.get(a)))
  }, [rows, today, range])
  const filtering = query.trim() !== ''
  const matches = new Set(filtering ? index.search(query) : rows)
  const used = ranked.filter(row => matches.has(row))
  const unused = rows.filter(row => row.updatedAt === 0 && row.health === undefined && matches.has(row))
  const showUnused = filtering || unfolded || unused.some(row => row.directory === directory)
  const draw = (row: WorkspaceTotals) => (
    <ProjectRow key={row.directory} {...shared} project={row} open={row.directory === directory} setOverride={setOverride}
      override={overrides.find(item => item.directory === row.directory)?.enabled} />
  )
  return (
    <section className={css.section} aria-label={t('projects')}>
      <div className={css.head}>
        <h4 className={css.title}>{t('projects')}{rows.length > 0 && <span className={css.count}>{rows.length}</span>}</h4>
        {rows.length > FILTER_THRESHOLD && (
          <Input type="search" className={css.filter as string} icon={<IconSearchOutlineRegular size={14} />}
            aria-label={t('search')} placeholder={t('search')} value={query} onChange={onQuery} />
        )}
      </div>
      <div className={css.card}>
        {!filtering && children}
        {used.length > 0 && <ul className={css.rows}>{used.map(draw)}</ul>}
        {filtering && matches.size === 0 && <p role="status" className={css.blank}>{t('noMatch')}</p>}
        {unused.length > 0 && !filtering && (
          <button type="button" className={css.fold} aria-expanded={showUnused} onClick={onFold}>
            {t('unusedProjects')}<span className={css.count}>{unused.length}</span>
            <IconChevronDownOutlineRegular className={css.chevron} size={14} aria-hidden="true" />
          </button>
        )}
        {showUnused && unused.length > 0 && <ul className={css.rows}>{unused.map(draw)}</ul>}
      </div>
    </section>
  )
}
