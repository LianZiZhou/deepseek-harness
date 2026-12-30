/** Rename and delete dialogs the sidebar group menu opens, mounted in the frame-wide overlay layer. */
import { useCallback, useMemo, type ReactNode } from 'react'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import { DeleteDialog, RenameDialog } from './GroupsPage.tsx'

/** One pending rename or deletion of a group. */
export interface GroupDialogRequest {
  readonly action: 'rename' | 'delete'
  readonly groupId: string
  readonly title: string
}

/** The pending request, its settlement, and the two edits. */
export interface GroupDialogOverlayInjected {
  hooks: { dialogRequest: HostObservable<GroupDialogRequest | null> }
  /** Close the dialog. */
  settleDialog: () => void
  /**
   * Save a new title.
   * @param groupId - renamed group.
   * @param title - non-blank title.
   */
  renameGroup: (groupId: string, title: string) => void
  /**
   * Delete one group and keep its members.
   * @param groupId - deleted group.
   * @returns settlement once stored; rejects when the Host refused it.
   */
  deleteGroup: (groupId: string) => Promise<void>
}

/** Props of the dialog overlay entry. */
export type GroupDialogOverlayProps = PropsRuntime<'shell.overlay'> & PropsLocale<'workspaceGrouping'>
  & InjectFace<GroupDialogOverlayInjected>

/**
 * Render nothing until the group menu requests a dialog, then one dialog per request.
 * @param props - the request hook, its settlement, the edits, and the locale seat.
 * @returns the dialog, or null.
 */
export function GroupDialogOverlay({ useDialogRequest, settleDialog, renameGroup, deleteGroup, t }: GroupDialogOverlayProps): ReactNode {
  const request = useDialogRequest(value => value)
  const rename = useCallback((title: string) => {
    if (request === null) return
    renameGroup(request.groupId, title)
    settleDialog()
  }, [renameGroup, request, settleDialog])
  const remove = useCallback(
    () => request === null ? Promise.resolve() : deleteGroup(request.groupId),
    [deleteGroup, request],
  )
  const titles = useMemo(() => request === null ? [] : [request.title], [request])
  if (request === null) return null
  return request.action === 'rename'
    ? <RenameDialog key={request.groupId} title={request.title} onClose={settleDialog} onSave={rename} t={t} />
    : <DeleteDialog key={request.groupId} titles={titles} onClose={settleDialog} onDelete={remove} t={t} />
}
