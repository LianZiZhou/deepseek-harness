/** Workspace rename and removal dialogs, keyed by their captured request. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Checkbox, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { WorkspaceActionRequest, WorkspaceBrowserProps } from '../contract/slots.ts'
import css from './WorkspaceBrowser.module.css'

type Props = Pick<WorkspaceBrowserProps, 'renameWorkspace' | 'deleteWorkspace' | 'settleWorkspaceAction' | 't'> & {
  request: WorkspaceActionRequest
  workspaces: readonly WorkspaceView[]
  /** Trash retention in days, `0` without automatic purging, `null` while unknown. */
  trashRetentionDays: number | null
}

/** @param props - captured request, current Workspace list, and existing mutations. @returns the active dialog. */
export function WorkspaceDialogs({
  request, workspaces, renameWorkspace, deleteWorkspace, trashRetentionDays, settleWorkspaceAction, t,
}: Props) {
  const composingRef = useRef(false)
  const renameTarget = request.action === 'rename' ? request : null
  const [renameDraft, setRenameDraft] = useState(request.displayTitle)
  const [renaming, setRenaming] = useState(false)
  const [renameError, setRenameError] = useState<string | null>(null)
  const renameTrimmed = renameDraft.trim()
  // Self is excluded by identity, not by title: the draft is seeded with the
  // localized label, which for an automatically titled Workspace equals its
  // own displayed title without being a conflict with itself.
  const renameDuplicate = renameTarget !== null && renameTrimmed !== ''
    && workspaces.some(w => w.workspaceId !== renameTarget.workspaceId && w.title === renameTrimmed)
  const renameBlocked = renaming || renameTrimmed === ''
    || renameTarget === null || renameTrimmed === renameTarget.storedTitle || renameDuplicate
  const closeRename = useCallback((): void => {
    if (renaming) return
    settleWorkspaceAction()
    setRenameError(null)
  }, [renaming, settleWorkspaceAction])
  const confirmRename = useCallback((): void => {
    if (renameBlocked) return
    setRenaming(true)
    setRenameError(null)
    renameWorkspace(renameTarget.workspaceId, renameTrimmed).then(() => {
      setRenaming(false)
      settleWorkspaceAction()
    }).catch((reason: unknown) => {
      setRenaming(false)
      setRenameError(reason instanceof Error ? reason.message : String(reason))
    })
  }, [renameBlocked, renameTarget, renameTrimmed, renameWorkspace, settleWorkspaceAction])

  const deleteTarget = request.action === 'delete' ? request : null
  const [deleting, setDeleting] = useState(false)
  const [deleteCommittedId, setDeleteCommittedId] = useState<WorkspaceId | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [deleteSessions, setDeleteSessions] = useState(false)
  // Set once the Host refused because the Sessions still run work; the next confirmation stops it.
  const [activeCount, setActiveCount] = useState<number | null>(null)
  const sessionCount = deleteTarget === null
    ? 0
    : workspaces.find(workspace => workspace.workspaceId === deleteTarget.workspaceId)?.sessionIds.length ?? 0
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
    /* v8 ignore next -- the Modal is absent without a target and its button is disabled while deleting. */
    if (deleting || deleteTarget === null) return
    setDeleting(true)
    setDeleteCommittedId(null)
    setDeleteError(null)
    const deletion = withSessions
      ? deleteWorkspace(deleteTarget.workspaceId, { deleteSessions: true, ...activeCount === null ? {} : { stopActivity: true } })
      : deleteWorkspace(deleteTarget.workspaceId)
    deletion.then((outcome) => {
      if (outcome.kind === 'active') {
        setDeleting(false)
        setActiveCount(outcome.sessions.length)
        return
      }
      // Keep the confirmation pending until this component has rendered the
      // committed list projection without the deleted id. Closing earlier
      // exposes one stale React frame to the next Create Workspace gesture.
      setDeleteCommittedId(deleteTarget.workspaceId)
    }).catch((reason: unknown) => {
      setDeleting(false)
      setDeleteError(reason instanceof Error ? reason.message : String(reason))
    })
  }, [activeCount, deleteTarget, deleteWorkspace, deleting, withSessions])
  const chooseDeleteSessions = useCallback((next: boolean): void => {
    setDeleteSessions(next)
    setActiveCount(null)
  }, [])
  const sessionsPlural = sessionCount === 1 ? 'one' : 'other'
  const deleteDescription = deleteTarget === null
    ? undefined
    : !withSessions
      ? t('delete.desc', { name: deleteTarget.displayTitle })
      : trashRetentionDays === null || trashRetentionDays === 0
        ? t(`delete.descWithSessions.${sessionsPlural}`, { name: deleteTarget.displayTitle, n: sessionCount })
        : t(`delete.descWithSessionsDays.${sessionsPlural}`, { name: deleteTarget.displayTitle, n: sessionCount, days: trashRetentionDays })

  return <>
    <Modal
      open={renameTarget !== null}
      onClose={closeRename}
      closeLabel={t('close')}
      title={t('rename.workspace.title')}
      footer={(
        <>
          <Button variant="outline" disabled={renaming} onClick={closeRename}>{t('cancel')}</Button>
          <Button variant="primary" disabled={renameBlocked} onClick={confirmRename}>{t('rename')}</Button>
        </>
      )}
    >
      <input
        className={css.renameInput}
        value={renameDraft}
        aria-label={t('field.workspaceName')}
        data-modal-autofocus
        disabled={renaming}
        onFocus={(e) => { e.target.select() }}
        onChange={(e) => { setRenameDraft(e.target.value); setRenameError(null) }}
        onCompositionStart={() => { composingRef.current = true }}
        onCompositionEnd={() => { composingRef.current = false }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !composingRef.current) {
            e.preventDefault()
            confirmRename()
          }
        }}
      />
      {renameDuplicate && (
        <div className={css.renameError} role="alert">{t('conflict.named', { name: renameTrimmed })}</div>
      )}
      {renameError !== null && <div className={css.renameError} role="alert">{renameError}</div>}
    </Modal>

    <Modal
      open={deleteTarget !== null}
      onClose={closeDelete}
      closeLabel={t('close')}
      title={t('delete.workspace')}
      {...deleteDescription === undefined ? {} : { description: deleteDescription }}
      footer={(
        <>
          <Button variant="outline" disabled={deleting} onClick={closeDelete}>{t('cancel')}</Button>
          <Button
            variant={withSessions ? 'primary' : 'outline'}
            className={withSessions ? css.dangerAction : css.deleteAction}
            disabled={deleting}
            onClick={confirmDelete}
          >
            {t(activeCount !== null && withSessions ? 'delete.stopAndDelete' : 'delete.workspace')}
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
  </>
}
