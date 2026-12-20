/** Rename dialog the sidebar group menu opens, mounted in the frame-wide overlay layer. */
import { useCallback, type ReactNode } from 'react'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import { RenameDialog } from './GroupsPage.tsx'

/** One pending rename of a group. */
export interface GroupRenameRequest {
  readonly groupId: string
  readonly title: string
}

/** The pending rename, its settlement, and the rename itself. */
export interface RenameOverlayInjected {
  hooks: { renameRequest: HostObservable<GroupRenameRequest | null> }
  /** Close the dialog. */
  settleRename: () => void
  /**
   * Save a new title.
   * @param groupId - renamed group.
   * @param title - non-blank title.
   */
  renameGroup: (groupId: string, title: string) => void
}

/** Props of the rename overlay entry. */
export type RenameOverlayProps = PropsRuntime<'shell.overlay'> & PropsLocale<'workspaceGrouping'> & InjectFace<RenameOverlayInjected>

/**
 * Render nothing until a rename is requested, then one dialog per request.
 * @param props - the request hook, its settlement, the rename, and the locale seat.
 * @returns the dialog, or null.
 */
export function RenameOverlay({ useRenameRequest, settleRename, renameGroup, t }: RenameOverlayProps): ReactNode {
  const request = useRenameRequest(value => value)
  const save = useCallback((title: string) => {
    if (request === null) return
    renameGroup(request.groupId, title)
    settleRename()
  }, [renameGroup, request, settleRename])
  if (request === null) return null
  return (
    <RenameDialog
      key={request.groupId}
      title={request.title}
      onClose={settleRename}
      onSave={save}
      t={t}
    />
  )
}
