/** One project: its name, savings, and switch on a line, and its details with management actions below. */
import { useCallback, useId, useMemo } from 'react'
import {
  Button, fileSizeText, IconChevronDownOutlineRegular, IconFolderCloseRegular, Switch, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { WorkspaceTotals } from '@deepseek-ai/dsh-context-mode/types'
import { abbreviateHomePath, pathPartsOf } from '@deepseek-ai/dsh-util-workspace-path'
import { ProjectActions } from './ProjectActions.tsx'
import type { ProjectListProps } from './ProjectList.tsx'
import { Sparkline, Trend } from './Trend.tsx'
import { Facts } from './UsageCard.tsx'
import { keptShare, usageBuckets, usageTotals } from './usage.ts'
import css from './ContextMode.module.css'

/** Most bars a row's sparkline draws in its 64px. */
const SPARK_BARS = 15
/** Most bars the details chart draws. */
const DETAIL_BARS = 90

type RowProps = Omit<ProjectListProps, 'rows' | 'overrides' | 'edit' | 'directory'> & {
  readonly project: WorkspaceTotals
  readonly open: boolean
  /** The project's own setting; undefined follows the default. */
  readonly override: boolean | undefined
  readonly setOverride: (directory: string, enabled: boolean | undefined) => void
}

/** Figures of one project in the chosen period, with the index counts that have no period. */
function ProjectDetails({ project, today, range, override, disabled, setOverride, report, purge, t }: RowProps) {
  const { directory } = project
  const rows = useMemo(() => [project], [project])
  const totals = usageTotals(rows, today, range)
  const onFollow = useCallback(() => { setOverride(directory, undefined) }, [directory, setOverride])
  const used = project.updatedAt > 0
  const { health } = project
  const time = new Intl.DateTimeFormat(t('dateLocale'), { dateStyle: 'medium', timeStyle: 'short' })
  return (
    <div className={css.details}>
      {override !== undefined && (
        <div className={css.notice}>
          <span>{t(override ? 'customOn' : 'customOff')}</span>
          <Button size="sm" variant="outline" disabled={disabled} onClick={onFollow}>{t('inherit')}</Button>
        </div>
      )}
      {project.indexError !== undefined && <p className={css.failure} role="alert">{project.indexError}</p>}
      {!used && !health && <p className={css.muted}>{t('unused')}</p>}
      {health && (
        <p className={css.muted}>
          <span>{t('failures', { count: health.failures })}</span><br />
          <span>
            {health.lastSuccessAt === undefined ? t('noSuccess') : t('lastSuccess', { time: time.format(health.lastSuccessAt) })}
          </span>
        </p>
      )}
      {used && (
        <>
          <Trend buckets={usageBuckets(rows, today, range, DETAIL_BARS)} compact t={t} />
          <Facts t={t} items={[
            ['percent', keptShare(totals)],
            ['original', fileSizeText(totals.original)],
            ['calls', totals.calls],
            ['replaced', totals.replaced],
            ['sources', project.sources],
            ['chunks', project.chunks],
          ]} />
          {!health && <p className={css.muted}>{t('last', { time: time.format(project.updatedAt) })}</p>}
          {project.legacy && <p className={css.muted}>{t('legacy')}</p>}
          <ProjectActions key={String(project.purgeBlocked)} project={project} report={report} purge={purge} t={t} />
        </>
      )}
    </div>
  )
}

/**
 * Render one project row.
 * @param props - the project, the period, its drafted setting, and the Host operations.
 * @returns the list item.
 */
export function ProjectRow(props: RowProps) {
  const { project, open, home, today, range, override, enabledByDefault, disabled, selectProject, setOverride, t } = props
  const { directory } = project
  const id = useId()
  const parts = pathPartsOf(abbreviateHomePath(directory, home))
  const rows = useMemo(() => [project], [project])
  const { kept, calls } = useMemo(() => usageTotals(rows, today, range), [rows, today, range])
  const showCalls = kept === 0 && calls !== undefined && calls > 0
  const { health } = project
  const recovered = health?.lastSuccessAt !== undefined && health.lastSuccessAt > health.lastFailureAt
  const buckets = useMemo(() => usageBuckets(rows, today, range, SPARK_BARS), [rows, today, range])
  const onOpen = useCallback(() => { selectProject(open ? undefined : directory) }, [selectProject, open, directory])
  const onSwitch = useCallback((enabled: boolean) => { setOverride(directory, enabled) }, [setOverride, directory])
  const enabled = override ?? enabledByDefault
  return (
    <li className={css.row} data-open={open || undefined} data-off={!enabled || undefined}>
      <div className={css.line}>
        <button type="button" className={css.main} aria-expanded={open} aria-controls={`${id}-details`} title={directory} onClick={onOpen}>
          <span className={css.folder} aria-hidden="true"><IconFolderCloseRegular size={16} /></span>
          <span className={css.names}>
            <span className={css.nameLine}>
              <span className={css.name}>{parts.name}</span>
              {override !== undefined && <Tag tone="neutral" className={css.tag}>{t('custom')}</Tag>}
            </span>
            {parts.directory !== '' && <span className={css.path}>{parts.directory}</span>}
            {health && (
              <span className={recovered ? css.muted : css.failure}>
                {recovered ? t('recovered') : t(health.reason === 'index' ? 'indexFailed' : 'processingFailed')}
              </span>
            )}
          </span>
          {project.updatedAt > 0 && !showCalls && <Sparkline buckets={buckets} />}
          {project.updatedAt > 0 && (
            <span className={css.amount} data-zero={kept === 0 && !showCalls || undefined}>
              {showCalls ? t('callCount', { count: calls }) : fileSizeText(kept)}
            </span>
          )}
          <IconChevronDownOutlineRegular className={css.chevron} size={14} aria-hidden="true" />
        </button>
        <Switch checked={enabled} label={t('projectSwitch', { name: parts.name })} disabled={disabled} onChange={onSwitch} />
      </div>
      <div id={`${id}-details`} hidden={!open}>{open && <ProjectDetails {...props} />}</div>
    </li>
  )
}
