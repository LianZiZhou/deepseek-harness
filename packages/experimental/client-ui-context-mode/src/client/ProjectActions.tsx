/** Reports and cleanup of one project's store. */
import { useCallback, useState } from 'react'
import {
  Button, IconCheckOutlineRegular, IconCopyOutlineRegular, IconGaugeOutlineRegular, IconInspectOutlineRegular, IconTrashOutlineRegular,
  Modal, StateDot, useClipboardCopy,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ContextModeReportKind, WorkspaceTotals } from '@deepseek-ai/dsh-context-mode/types'
import { workspaceTitleOf } from '@deepseek-ai/dsh-util-workspace-path'
import type { ContextModeStatusInjected } from './ContextModeStatus.tsx'
import type { NS } from './locales.ts'
import css from './ContextMode.module.css'

type Translate = PropsLocale<typeof NS>['t']

type Action =
  | { readonly kind: 'idle' }
  | { readonly kind: 'confirm' }
  | { readonly kind: 'busy'; readonly run: ContextModeReportKind | 'purge' }
  | { readonly kind: 'failed'; readonly notice: 'reportFailed' | 'purgeFailed' }
  | { readonly kind: 'report'; readonly run: ContextModeReportKind; readonly text: string }

const IDLE: Action = { kind: 'idle' }

/** A finished report in its own dialog, so its length never moves the page. */
function ReportDialog({ title, directory, text, onClose, t }: {
  readonly title: string
  readonly directory: string
  readonly text: string
  readonly onClose: () => void
  readonly t: Translate
}) {
  const { copied, onCopy } = useClipboardCopy(text)
  return (
    <Modal open onClose={onClose} title={title} description={directory} closeLabel={t('close')} className={css.reportDialog as string}
      footer={(
        <Button variant="outline" icon={copied ? <IconCheckOutlineRegular size={14} /> : <IconCopyOutlineRegular size={14} />} onClick={onCopy}>
          {t(copied ? 'copied' : 'copy')}
        </Button>
      )}>
      <pre className={css.report}>{text}</pre>
    </Modal>
  )
}

/**
 * Render the report and cleanup buttons of a project that has stored something.
 * @param props - the project, the Host operations, and the translator.
 * @returns the action row with its dialogs and failure line.
 */
export function ProjectActions({ project, report, purge, t }: Pick<ContextModeStatusInjected, 'report' | 'purge'> & {
  readonly project: WorkspaceTotals
  readonly t: Translate
}) {
  const { directory } = project
  const [action, setAction] = useState<Action>(IDLE)
  const busy = action.kind === 'busy' ? action.run : undefined
  const run = useCallback(async (kind: ContextModeReportKind) => {
    setAction({ kind: 'busy', run: kind })
    try {
      setAction({ kind: 'report', run: kind, text: await report(directory, kind) })
    } catch (_unavailable) {
      // The failure belongs to this project's row; the figures stay usable.
      setAction({ kind: 'failed', notice: 'reportFailed' })
    }
  }, [directory, report])
  const onStats = useCallback(() => { void run('stats') }, [run])
  const onDoctor = useCallback(() => { void run('doctor') }, [run])
  const onAsk = useCallback(() => { setAction({ kind: 'confirm' }) }, [])
  const onClose = useCallback(() => { setAction(IDLE) }, [])
  const clear = useCallback(async () => {
    setAction({ kind: 'busy', run: 'purge' })
    try {
      await purge(directory)
      setAction(IDLE)
    } catch (_refused) {
      // The Host kept the store, so the row keeps its figures and says so.
      setAction({ kind: 'failed', notice: 'purgeFailed' })
    }
  }, [directory, purge])
  const onPurge = useCallback(() => { void clear() }, [clear])
  const name = workspaceTitleOf(directory)
  return (
    <>
      <div className={css.actions}>
        <Button size="sm" variant="outline" disabled={busy !== undefined} aria-busy={busy === 'stats'} onClick={onStats}
          icon={busy === 'stats' ? <StateDot state="ongoing" /> : <IconGaugeOutlineRegular size={14} />}>{t('stats')}</Button>
        <Button size="sm" variant="outline" disabled={busy !== undefined} aria-busy={busy === 'doctor'} onClick={onDoctor}
          icon={busy === 'doctor' ? <StateDot state="ongoing" /> : <IconInspectOutlineRegular size={14} />}>{t('doctor')}</Button>
        <Button size="sm" className={css.danger} disabled={busy !== undefined || project.purgeBlocked} aria-busy={busy === 'purge'} onClick={onAsk}
          icon={busy === 'purge' ? <StateDot state="ongoing" /> : <IconTrashOutlineRegular size={14} />}>{t('purge')}</Button>
      </div>
      {project.purgeBlocked && <p className={css.muted}>{t('blocked')}</p>}
      {action.kind === 'failed' && <p className={css.failure} role="alert">{t(action.notice)}</p>}
      {action.kind === 'report' && (
        <ReportDialog title={`${t(action.run)} · ${name}`} directory={directory} text={action.text} onClose={onClose} t={t} />
      )}
      <Modal open={action.kind === 'confirm'} onClose={onClose} tone="warning" title={t('purgeTitle', { name })} closeLabel={t('close')}
        footer={(
          <>
            <Button variant="outline" data-modal-autofocus onClick={onClose}>{t('purgeNo')}</Button>
            <Button variant="primary" onClick={onPurge}>{t('purgeYes')}</Button>
          </>
        )}>
        <p className={css.confirm}>{t('purgeConfirm', { directory })}</p>
      </Modal>
    </>
  )
}
