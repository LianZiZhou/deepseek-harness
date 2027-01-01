/** Usage and projects of one Host reading; the period chosen here applies to every figure below it. */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Button, IconRefreshOutlineRegular, SegmentedControl, StateDot, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ContextModeReportKind, ContextModeStatus as Status } from '@deepseek-ai/dsh-context-mode/types'
import type { NS } from './locales.ts'
import { ProjectList, type ProjectListProps } from './ProjectList.tsx'
import { UsageCard } from './UsageCard.tsx'
import type { UsageRange } from './usage.ts'
import css from './ContextMode.module.css'

/** What the page knows about the Host's stores. `today` is the UTC day of the reading, matching the Host's daily records. */
export type StatusView =
  | { readonly phase: 'loading' }
  | { readonly phase: 'failed' }
  | {
    readonly phase: 'ready'
    readonly status: Status
    readonly today: string
    /** The Host account's home directory, which paths abbreviate to `~`. */
    readonly home: string | undefined
    /** A later reading failed, so these figures are from an earlier one. */
    readonly stale: boolean
  }

/** The settings page reads from the Host; management requests name a single project directory. */
export interface ContextModeStatusInjected {
  hooks: { contextModeStatus: HostObservable<StatusView>; contextModeProject: HostObservable<string | undefined> }
  /** Open one project's details; undefined closes them. */
  selectProject: (directory: string | undefined) => void
  /** @returns after the reading is published, whether or not it succeeded. */
  refresh: () => Promise<void>
  /**
   * @param directory - the project directory.
   * @param kind - the report to produce.
   * @returns the report text; rejects when the Host cannot produce it.
   */
  report: (directory: string, kind: ContextModeReportKind) => Promise<string>
  /**
   * @param directory - the confirmed project directory.
   * @returns after the store is cleared and a new reading has started; rejects when clearing fails.
   */
  purge: (directory: string) => Promise<void>
}

const RANGES: readonly UsageRange[] = ['week', 'month', 'quarter', 'all']

type StatusProps = Omit<ContextModeStatusInjected, 'hooks'> & Omit<ProjectListProps, 'rows' | 'today' | 'home' | 'range'> & {
  readonly view: StatusView
  /** The default-setting row that heads the project list. */
  readonly children: ReactNode
}

/**
 * Refresh control that shows its own progress and keeps the figures in place.
 * @param props - the reading to repeat, which settles whether or not it succeeds, and the translator.
 * @returns the icon button.
 */
export function RefreshButton({ refresh, t }: { readonly refresh: () => Promise<void>; readonly t: PropsLocale<typeof NS>['t'] }) {
  const [busy, setBusy] = useState(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const run = useCallback(async () => {
    setBusy(true)
    await refresh()
    if (mounted.current) setBusy(false)
  }, [refresh])
  const onClick = useCallback(() => { void run() }, [run])
  return (
    <Tooltip label={t('refresh')} side="top" portal>
      <Button size="sm" className={css.iconButton} aria-label={t('refresh')} aria-busy={busy} disabled={busy} onClick={onClick}>
        {busy ? <StateDot state="ongoing" /> : <IconRefreshOutlineRegular size={16} />}
      </Button>
    </Tooltip>
  )
}

/**
 * Render the usage card and the project list.
 * @param props - the reading, form drafts, and Host operations.
 * @returns both sections and the engine line.
 */
export function ContextModeStatus({ view, refresh, t, children, ...list }: StatusProps) {
  const id = useId()
  const [range, setRange] = useState<UsageRange>('month')
  const read = useCallback(() => { void refresh() }, [refresh])
  useEffect(read, [read])
  const ready = view.phase === 'ready' ? view : undefined
  const rows = ready?.status.workspaces ?? []
  const used = ready !== undefined && rows.some(row => row.updatedAt > 0)
  return (
    <>
      <section className={css.section} aria-label={t('statusTitle')}>
        <div className={css.head}>
          <h4 className={css.title}>{t('statusTitle')}</h4>
          {ready?.stale && <p className={css.failure} role="status">{t('refreshFailed')}</p>}
          <div className={css.controls}>
            {used && (
              <SegmentedControl<UsageRange> id={id} label={t('range')} value={range} onChange={setRange} className={css.ranges}
                options={RANGES.map(value => ({ value, label: t(value) }))} />
            )}
            {ready !== undefined && <RefreshButton refresh={refresh} t={t} />}
          </div>
        </div>
        {used
          ? (
            <div className={css.card} role="tabpanel" id={`${id}-${range}-panel`} aria-labelledby={`${id}-${range}`}>
              <UsageCard rows={rows} today={ready.today} range={range} t={t} />
            </div>
          )
          : (
            <div className={css.card}>
              <div className={css.blank}>
                {view.phase === 'loading' && <span role="status" aria-label={t('loading')}><StateDot state="ongoing" /></span>}
                {view.phase === 'failed' && <p className={css.failure} role="status">{t('loadFailed')}</p>}
                {view.phase === 'failed' && <Button size="sm" variant="outline" onClick={read}>{t('retry')}</Button>}
                {ready !== undefined && <p className={css.muted}>{t(rows.some(row => row.health) ? 'noData' : 'empty')}</p>}
              </div>
            </div>
          )}
      </section>
      <ProjectList {...list} rows={rows} today={ready?.today ?? ''} home={ready?.home} range={range} t={t}>{children}</ProjectList>
      {ready !== undefined && <p className={css.engine}>{t('engine', { version: ready.status.version, path: ready.status.storageDir })}</p>}
    </>
  )
}
