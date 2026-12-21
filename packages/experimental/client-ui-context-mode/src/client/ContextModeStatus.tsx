/** 项目筛选、覆盖草稿及仅针对选中项目的管理操作。 */
import { useCallback, useEffect, useMemo, useState, type ChangeEvent, type MouseEvent } from 'react'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ContextModeReportKind, ContextModeStatus as Status, WorkspaceTotals } from '@deepseek-ai/dsh-context-mode/types'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import type { NS } from './locales.ts'
import type { ContextModeFormInjected, ContextModeFormState } from './settings-form.ts'
import { Usage } from './Usage.tsx'
import css from './ContextMode.module.css'

/** 日期取自刷新时的 UTC 日历，与 Host 的日统计一致。 */
export type StatusView =
  | { readonly phase: 'loading' }
  | { readonly phase: 'failed' }
  | { readonly phase: 'ready'; readonly status: Status; readonly today: string }

/** 设置页从 Host 获取数据，管理请求只接收单个项目路径。 */
export interface ContextModeStatusInjected {
  hooks: { contextModeStatus: HostObservable<StatusView>; contextModeProject: HostObservable<string | undefined> }
  /** 切换项目，undefined 表示显示所有项目。 */
  selectProject: (directory: string | undefined) => void
  refresh: () => void
  /**
   * @param directory - 项目目录。
   * @param kind - 报告类型。
   * @returns 报告正文，Host 无法生成时拒绝。
   */
  report: (directory: string, kind: ContextModeReportKind) => Promise<string>
  /**
   * @param directory - 已确认的项目目录。
   * @returns 清理成功并发起刷新后完成，清理失败时拒绝。
   */
  purge: (directory: string) => Promise<void>
}

type StatusProps = Omit<ContextModeStatusInjected, 'hooks'> & {
  readonly t: PropsLocale<typeof NS>['t']
  readonly view: StatusView
  readonly directory: string | undefined
  readonly overrides: ContextModeFormState['projectOverrides']
  readonly edit: ContextModeFormInjected['edit']
  readonly disabled: boolean
}

type Action = 'idle' | 'confirm' | 'busy' | 'reportFailed' | 'purgeFailed' | { text: string }

function ProjectActions({ workspace, t, report, purge }: Pick<StatusProps, 't' | 'report' | 'purge'> & {
  readonly workspace: WorkspaceTotals
}) {
  const { directory } = workspace
  const hasData = workspace.updatedAt > 0
  const purgeBlocked = !hasData || workspace.purgeBlocked
  const [action, setAction] = useState<Action>('idle')
  const busy = action === 'busy'
  const confirming = action === 'confirm' && !purgeBlocked
  const run = useCallback(async (kind: ContextModeReportKind | 'purge') => {
    setAction('busy')
    try {
      if (kind === 'purge') {
        await purge(directory)
        setAction('idle')
      } else {
        setAction({ text: await report(directory, kind) })
      }
    } catch (_unavailable) {
      // 错误只属于发起操作的项目，不影响其他项目的统计。
      setAction(kind === 'purge' ? 'purgeFailed' : 'reportFailed')
    }
  }, [directory, purge, report])
  const onStats = useCallback(() => { void run('stats') }, [run])
  const onDoctor = useCallback(() => { void run('doctor') }, [run])
  const onAsk = useCallback(() => { setAction('confirm') }, [])
  const onPurge = useCallback(() => { void run('purge') }, [run])
  const onClose = useCallback(() => { setAction('idle') }, [])
  return (
    <div className={css.group}>
      <div className={css.actions}>
        {hasData && <Button size="sm" disabled={busy} onClick={onStats}>{t('stats')}</Button>}
        {hasData && <Button size="sm" disabled={busy} onClick={onDoctor}>{t('doctor')}</Button>}
        {!confirming && <Button size="sm" disabled={busy || purgeBlocked} onClick={onAsk}>{t('purge')}</Button>}
      </div>
      {purgeBlocked && <p className={css.muted}>{t('blocked')}</p>}
      {busy && <p className={css.muted} role="status">{t('loading')}</p>}
      {confirming && (
        <div className={css.actions} role="group" aria-label={t('purge')}>
          <p>{t('purgeConfirm', { directory })}</p>
          <Button size="sm" variant="outline" onClick={onClose}>{t('purgeNo')}</Button>
          <Button size="sm" onClick={onPurge}>{t('purgeYes')}</Button>
        </div>
      )}
      {(action === 'reportFailed' || action === 'purgeFailed') && <p className={css.failure} role="alert">{t(action)}</p>}
      {typeof action === 'object' && (
        <div className={css.group}>
          <pre className={css.report}>{action.text}</pre>
          <Button size="sm" onClick={onClose}>{t('closeReport')}</Button>
        </div>
      )}
    </div>
  )
}

const modes = [['inherit', undefined], ['on', true], ['off', false]] as const

function ProjectMode({ directory, t, overrides, edit, disabled }: Pick<StatusProps, 't' | 'overrides' | 'edit' | 'disabled'> & {
  readonly directory: string
}) {
  const current = overrides.find(item => item.directory === directory)?.enabled
  const select = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    const enabled = modes.find(([key]) => key === event.currentTarget.value)?.[1]
    if (current === enabled) return
    const next = overrides.filter(item => item.directory !== directory)
    if (enabled !== undefined) next.push({ directory, enabled })
    edit('projectOverrides', JSON.stringify(next))
  }, [current, directory, overrides, edit])
  return (
    <div className={css.actions} role="group" aria-label={t('mode')}>
      <span>{t('mode')}</span>
      {modes.map(([label, value]) => (
        <Button key={label} size="sm" variant={current === value ? 'primary' : 'outline'} aria-pressed={current === value}
          disabled={disabled} value={label} onClick={select}>{t(label)}</Button>
      ))}
    </div>
  )
}

/**
 * 项目搜索只过滤选择列表；选择项目才改变统计和操作目标。
 * @param props - 状态、表单草稿与 Host 操作。
 * @returns 设置页的项目统计区。
 */
export function ContextModeStatus({ view, directory, selectProject, refresh, t, overrides, disabled, edit, report, purge }: StatusProps) {
  const [query, setQuery] = useState('')
  const onQuery = useCallback((event: ChangeEvent<HTMLInputElement>) => { setQuery(event.currentTarget.value) }, [])
  const onProject = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    selectProject(event.currentTarget.value || undefined)
  }, [selectProject])
  useEffect(() => { refresh() }, [refresh])
  const projects = view.phase === 'ready' ? view.status.workspaces : undefined
  const index = useMemo(() => new TextSearchIndex(projects ?? [], row => ({ substring: [row.directory] })), [projects])
  const matches = index.search(query)
  const selected = projects?.find(row => row.directory === directory)
  return (
    <section className={css.status} aria-label={t('statusTitle')}>
      <div className={css.header}>
        <h3>{t('statusTitle')}</h3>
        <Button size="sm" onClick={refresh}>{t('refresh')}</Button>
      </div>
      {view.phase === 'loading' && <p className={css.muted} role="status">{t('loading')}</p>}
      {view.phase === 'failed' && <p className={css.failure} role="status">{t('loadFailed')}</p>}
      {view.phase === 'ready' && (
        <>
          <p className={css.muted}>{t('engine', { version: view.status.version, path: view.status.storageDir })}</p>
          {view.status.workspaces.length === 0 ? <p className={css.muted}>{t('empty')}</p> : (
            <>
              <div className={css.group}>
                <Input type="search" aria-label={t('search')} placeholder={t('search')} value={query}
                  onChange={onQuery} />
                <div className={css.projects} role="group" aria-label={t('directory')}>
                  <Button size="sm" className={css.project} aria-pressed={!selected} onClick={onProject}>
                    {t('allProjects')}
                  </Button>
                  {matches.map(row => (
                    <Button size="sm" className={css.project} key={row.directory} aria-pressed={row === selected}
                      value={row.directory} onClick={onProject}>{row.directory}</Button>
                  ))}
                  {matches.length === 0 && <p role="status" className={css.muted}>{t('noMatch')}</p>}
                </div>
              </div>
              <div className={css.group}>
                <h4>{selected?.directory ?? t('allProjects')}</h4>
                {selected && <ProjectMode directory={selected.directory} t={t} overrides={overrides} edit={edit} disabled={disabled} />}
                {selected?.indexError && <p className={css.failure} role="alert">{selected.indexError}</p>}
              </div>
              <Usage rows={selected ? [selected] : view.status.workspaces} today={view.today} t={t} />
              {selected && (
                <ProjectActions key={`${selected.directory}:${Boolean(selected.purgeBlocked)}`} workspace={selected} t={t} report={report} purge={purge} />
              )}
            </>
          )}
        </>
      )}
    </section>
  )
}
