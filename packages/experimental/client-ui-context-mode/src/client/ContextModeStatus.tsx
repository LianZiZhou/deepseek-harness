/** The context-mode bundle's detail section: the engine, what each folder stored, its reports, and clearing it. */
import type { PluginDetailProps } from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { useCallback, useEffect, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ContextModeReportKind, ContextModeStatus as Status, WorkspaceTotals } from '@deepseek-ai/dsh-context-mode/types'
import type { NS } from './locales.ts'
import css from './ContextMode.module.css'

/** The Host's answer as the section shows it. */
export type StatusView =
  | { readonly phase: 'loading' }
  | { readonly phase: 'failed' }
  | { readonly phase: 'ready'; readonly status: Status }

/** Entry-injected status and the section's verbs. */
export interface ContextModeStatusInjected {
  hooks: { contextModeStatus: HostObservable<StatusView> }
  /** Ask the Host for the status again. */
  refresh: () => void
  /**
   * @param directory - a folder the status lists.
   * @param kind - which report.
   * @returns the report text; rejects when the Host cannot produce it.
   */
  report: (directory: string, kind: ContextModeReportKind) => Promise<string>
  /**
   * @param directory - a folder the status lists.
   * @returns after the Host cleared it and the status was read again; rejects when the Host refused.
   */
  purge: (directory: string) => Promise<void>
}

/** Props of the detail section entry. */
export type ContextModeStatusProps = PluginDetailProps & PropsLocale<typeof NS> & InjectFace<ContextModeStatusInjected> & {
  /** Package whose detail page carries this section. */
  readonly bundle: string
}

function bytes(value: number): string {
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / 1024 / 1024).toFixed(1)} MB`
}

/** One folder's totals, its report actions, and the two-step clear. */
function WorkspaceRow({ workspace, t, report, purge }: {
  readonly workspace: WorkspaceTotals
  readonly t: ContextModeStatusProps['t']
  readonly report: ContextModeStatusInjected['report']
  readonly purge: ContextModeStatusInjected['purge']
}) {
  const { directory } = workspace
  const [text, setText] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [failure, setFailure] = useState<'reportFailed' | 'purgeFailed' | undefined>(undefined)
  const run = useCallback(async (kind: ContextModeReportKind): Promise<void> => {
    setBusy(true); setFailure(undefined)
    try { setText(await report(directory, kind)) } catch (_unavailable) {
      // The Host's reason is in its log; the row says which action failed.
      setFailure('reportFailed')
    } finally { setBusy(false) }
  }, [directory, report])
  const onStats = useCallback((): void => { void run('stats') }, [run])
  const onDoctor = useCallback((): void => { void run('doctor') }, [run])
  const onClose = useCallback((): void => { setText(undefined) }, [])
  const onAsk = useCallback((): void => { setConfirming(true) }, [])
  const onKeep = useCallback((): void => { setConfirming(false) }, [])
  const onPurge = useCallback((): void => {
    setBusy(true); setFailure(undefined)
    purge(directory).catch((_refused: unknown) => {
      // The row stays listed while the Host keeps the folder's data.
      setFailure('purgeFailed')
    }).finally(() => { setBusy(false); setConfirming(false) })
  }, [directory, purge])
  const kept = Math.max(0, workspace.originalBytes - workspace.pointerBytes)
  const percent = workspace.originalBytes === 0 ? 0 : Math.round(kept * 100 / workspace.originalBytes)
  return (
    <li className={css.workspace}>
      <div className={css.directory} title={directory}>{directory}</div>
      <dl className={css.totals}>
        <dt>{t('replaced')}</dt><dd>{workspace.replaced}</dd>
        <dt>{t('keptOut')}</dt><dd>{t('keptOutValue', { kept: bytes(kept), original: bytes(workspace.originalBytes), percent: String(percent) })}</dd>
      </dl>
      <div className={css.actions}>
        <Button size="sm" disabled={busy} onClick={onStats}>{t('stats')}</Button>
        <Button size="sm" disabled={busy} onClick={onDoctor}>{t('doctor')}</Button>
        {!confirming && <Button size="sm" disabled={busy} onClick={onAsk}>{t('purge')}</Button>}
      </div>
      {confirming && (
        <div className={css.confirm} role="group" aria-label={t('purgeConfirm')}>
          <span>{t('purgeConfirm')}</span>
          <Button size="sm" variant="outline" disabled={busy} onClick={onPurge}>{t('purgeYes')}</Button>
          <Button size="sm" disabled={busy} onClick={onKeep}>{t('purgeNo')}</Button>
        </div>
      )}
      {failure !== undefined && <p className={css.failure} role="alert">{t(failure)}</p>}
      {text !== undefined && (
        <div className={css.report}>
          <pre>{text}</pre>
          <Button size="sm" onClick={onClose}>{t('closeReport')}</Button>
        </div>
      )}
    </li>
  )
}

/**
 * Render the section on the context-mode bundle's page while the bundle is on.
 * @param props - the page subject, the injected status and verbs, and the translator.
 * @returns the section, or null on any other page.
 */
export function ContextModeStatus(props: ContextModeStatusProps) {
  const { subject, bundle, t, refresh, report, purge } = props
  const view = props.useContextModeStatus(value => value)
  const shown = subject.kind === 'bundle' && subject.pkg.name === bundle && subject.pkg.enabled
  useEffect(() => { if (shown) refresh() }, [shown, refresh])
  if (!shown) return null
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
          {view.status.workspaces.length === 0
            ? <p className={css.muted}>{t('empty')}</p>
            : (
              <ul className={css.workspaces}>
                {view.status.workspaces.map(workspace => (
                  <WorkspaceRow key={workspace.directory} workspace={workspace} t={t} report={report} purge={purge} />
                ))}
              </ul>
            )}
        </>
      )}
    </section>
  )
}
