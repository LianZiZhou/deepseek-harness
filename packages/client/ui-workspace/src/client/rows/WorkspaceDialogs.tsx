/** Workspace removal dialog, keyed by its captured request. */
import { useCallback, useEffect, useState } from 'react'
import { Button, Checkbox, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { WorkspaceActionRequest, WorkspaceBrowserProps } from '../contract/slots.ts'
import css from './WorkspaceBrowser.module.css'

type Props = Pick<WorkspaceBrowserProps, 'deleteWorkspace' | 'settleWorkspaceAction' | 't'> & {
  request: WorkspaceActionRequest
  workspaces: readonly WorkspaceView[]
  /** Trash retention in days, `0` without automatic purging, `null` while unknown. */
  trashRetentionDays: number | null
}

/** @param props - captured request, current Workspace list, and the deletion. @returns the confirmation dialog. */
export function WorkspaceDialogs({ request, workspaces, deleteWorkspace, trashRetentionDays, settleWorkspaceAction, t }: Props) {
  const [deleting, setDeleting] = useState(false)
  const [deleteCommittedId, setDeleteCommittedId] = useState<WorkspaceId | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [deleteSessions, setDeleteSessions] = useState(false)
  // Set once the Host refused because the Sessions still run work; the next confirmation stops it.
  const [activeCount, setActiveCount] = useState<number | null>(null)
  const sessionCount = workspaces.find(workspace => workspace.workspaceId === request.workspaceId)?.sessionIds.length ?? 0
  const withSessions = deleteSessions && sessionCount > 0
  useEffect(() => {
    if (deleteCommittedId === null
      || workspaces.some(workspace => workspace.workspaceId === deleteCommittedId)) return
    setDeleting(false)
    setDeleteCommittedId(null)
    setDeleteSessions(false)
    setActiveCount(null)
    settleWorkspaceAction()
  }, [deleteCommittedId, workspaces, settleWorkspaceAction])
  const closeDelete = useCallback((): void => {
    if (deleting) return
    settleWorkspaceAction()
    setDeleteError(null)
    setDeleteSessions(false)
    setActiveCount(null)
  }, [deleting, settleWorkspaceAction])
  const confirmDelete = useCallback((): void => {
    /* v8 ignore next -- the button is disabled while deleting. */
    if (deleting) return
    setDeleting(true)
    setDeleteCommittedId(null)
    setDeleteError(null)
    const deletion = withSessions
      ? deleteWorkspace(request.workspaceId, { deleteSessions: true, ...activeCount === null ? {} : { stopActivity: true } })
      : deleteWorkspace(request.workspaceId)
    deletion.then((outcome) => {
      if (outcome.kind === 'active') {
        setDeleting(false)
        setActiveCount(outcome.sessions.length)
        return
      }
      // Keep the confirmation pending until this component has rendered the
      // committed list projection without the deleted id. Closing earlier
      // exposes one stale React frame to the next Create Workspace gesture.
      setDeleteCommittedId(request.workspaceId)
    }).catch((reason: unknown) => {
      setDeleting(false)
      setDeleteError(reason instanceof Error ? reason.message : String(reason))
    })
  }, [activeCount, request.workspaceId, deleteWorkspace, deleting, withSessions])
  const chooseDeleteSessions = useCallback((next: boolean): void => {
    setDeleteSessions(next)
    setActiveCount(null)
  }, [])
  const sessionsPlural = sessionCount === 1 ? 'one' : 'other'
  const deleteDescription = !withSessions
    ? t('delete.desc', { name: request.displayTitle })
    : trashRetentionDays === null || trashRetentionDays === 0
      ? t(`delete.descWithSessions.${sessionsPlural}`, { name: request.displayTitle, n: sessionCount })
      : t(`delete.descWithSessionsDays.${sessionsPlural}`, { name: request.displayTitle, n: sessionCount, days: trashRetentionDays })

  return (
    <Modal
      open
      onClose={closeDelete}
      closeLabel={t('close')}
      tone="warning"
      title={t('delete.workspace')}
      description={deleteDescription}
      footer={(
        <>
          <Button variant="outline" disabled={deleting} onClick={closeDelete}>{t('cancel')}</Button>
          <Button
            variant="outline"
            className={css.deleteAction}
            disabled={deleting}
            onClick={confirmDelete}
          >
            {t(activeCount !== null && withSessions ? 'delete.stopAndDelete' : 'delete')}
          </Button>
        </>
      )}
    >
      {sessionCount > 0 && (
        <Checkbox
          checked={deleteSessions}
          disabled={deleting}
          label={t(`delete.alsoSessions.${sessionsPlural}`, { n: sessionCount })}
          onChange={chooseDeleteSessions}
        />
      )}
      {activeCount !== null && withSessions && (
        <div className={css.renameError} role="alert">
          {t(activeCount === 1 ? 'delete.sessionsActive.one' : 'delete.sessionsActive.other', { n: activeCount })}
        </div>
      )}
      {deleting && <div className={css.deleteStatus} role="status">{t('delete.pending')}</div>}
      {deleteError !== null && <div className={css.renameError} role="alert">{deleteError}</div>}
    </Modal>
  )
}
