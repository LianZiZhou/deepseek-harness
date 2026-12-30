/** Data management row of General settings that imports exported Session ZIP files into a chosen Workspace. */

import { useCallback, useEffect, useId, useRef, useState, type DragEvent } from 'react'
import clsx from 'clsx'
import {
  Button, fileSizeText, FileTypeIcon, IconChevronDownOutlineRegular, IconFolderCloseRegular, IconUploadOutlineMedium, Modal,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type { SessionLogImportOutcome } from './import-request.ts'
import css from './ImportSessions.module.css'

/** Operations injected by the plugin. */
export interface SessionLogImportInjected {
  /**
   * Import one archive.
   * @param file - chosen ZIP.
   * @param workspaceId - target Workspace.
   * @param signal - aborted when the dialog closes.
   * @returns the outcome; it never rejects.
   */
  readonly importArchive: (file: File, workspaceId: WorkspaceId, signal: AbortSignal) => Promise<SessionLogImportOutcome>
  /** Reload the Session list after a batch ends or is cancelled. */
  readonly refreshSessions: () => void
}

/** Props composed by the `settings.general.group.data.item` slot. */
export type ImportSessionsRowProps =
  PropsRuntime<'settings.general.group.data.item'>
  & PropsRenderFactories
  & InjectFace<SessionLogImportInjected>
  & PropsLocale<'session-log-download'>

/**
 * Render the settings row and, while open, its dialog.
 * @param props - global hooks, import operations, and the locale seat.
 * @returns the row, or null for a Peer that is not the owner: the Host refuses its imports.
 */
export function ImportSessionsRow(props: ImportSessionsRowProps) {
  const { useRemoteAccess, t } = props
  // The import is an owner-only Fetch route without a Remote action; this action is granted to the owner alone.
  const isOwner = useRemoteAccess('settings/mutate')
  const [open, setOpen] = useState(false)
  const close = useCallback((): void => { setOpen(false) }, [])
  if (!isOwner) return null
  return (
    <div className={css.row}>
      <div className={css.rowText}>
        <div className={css.rowTitle}>{t('import.title')}</div>
        <div className={css.rowDescription}>{t('import.description')}</div>
      </div>
      <button type="button" className={css.rowAction} onClick={() => { setOpen(true) }}>{t('import.action')}</button>
      {open && <ImportDialog {...props} onClose={close} />}
    </div>
  )
}

interface FileOutcome {
  readonly file: File
  readonly outcome: SessionLogImportOutcome
}

type DialogState =
  | { readonly phase: 'editing' }
  | { readonly phase: 'running'; readonly index: number }
  | { readonly phase: 'done'; readonly outcomes: readonly FileOutcome[]; readonly workspace: string }

/** Identity of a chosen file, so choosing it twice lists it once. */
const fileKey = (file: File): string => `${file.name}\n${file.size}\n${file.lastModified}`

function ImportDialog({
  importArchive, refreshSessions, renderFactorySlot, useSessions, useWorkspaces, onClose, t,
}: ImportSessionsRowProps & { onClose: () => void }) {
  const workspaces = useWorkspaces(state => state.items)
  const currentSessionId = useSessions(state => Object.values(state.byId)
    .find(session => (session.retainedBy.mainView ?? 0) > 0)?.id)
  const [workspaceId, setWorkspaceId] = useState<WorkspaceId | undefined>(
    () => workspaces.find(item => currentSessionId !== undefined && item.sessionIds.includes(currentSessionId))?.workspaceId,
  )
  const [files, setFiles] = useState<readonly File[]>([])
  const [rejected, setRejected] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [state, setState] = useState<DialogState>({ phase: 'editing' })
  const fileInput = useRef<HTMLInputElement>(null)
  const workspaceButton = useRef<HTMLButtonElement>(null)
  const batch = useRef<AbortController | null>(null)
  const ids = useId()
  useEffect(() => () => { batch.current?.abort() }, [])
  const workspace = workspaces.find(item => item.workspaceId === workspaceId)
  const workspaceTitle = workspace === undefined ? '' : workspaceDisplayTitle(workspace.title, t('import.defaultWorkspace'))
  const add = (chosen: readonly File[]): void => {
    const zips = chosen.filter(file => file.name.toLowerCase().endsWith('.zip'))
    setRejected(zips.length < chosen.length)
    setFiles(current => [...new Map([...current, ...zips].map(file => [fileKey(file), file])).values()])
  }
  // A handled file drag must not reach the composer behind the dialog, which would attach the files.
  const claimFileDrag = (event: DragEvent<HTMLElement>): boolean => {
    if (!event.dataTransfer.types.includes('Files')) return false
    event.stopPropagation()
    event.preventDefault()
    return true
  }
  const acceptDrag = (event: DragEvent<HTMLElement>): void => {
    if (!claimFileDrag(event)) return
    event.dataTransfer.dropEffect = 'copy'
    setDragging(true)
  }
  const run = useCallback(async (target: WorkspaceId): Promise<void> => {
    const controller = new AbortController()
    batch.current = controller
    const outcomes: FileOutcome[] = []
    // The Host accepts one import at a time.
    for (const [index, file] of files.entries()) {
      setState({ phase: 'running', index })
      const outcome = await importArchive(file, target, controller.signal)
      if (controller.signal.aborted) break
      outcomes.push({ file, outcome })
    }
    refreshSessions()
    if (!controller.signal.aborted) setState({ phase: 'done', outcomes, workspace: workspaceTitle })
  }, [files, importArchive, refreshSessions, workspaceTitle])
  const start = useCallback((): void => { if (workspaceId !== undefined) void run(workspaceId) }, [run, workspaceId])
  const closePicker = useCallback((): void => { setPickerOpen(false) }, [])
  const pickWorkspace = useCallback((id: WorkspaceId): void => {
    setWorkspaceId(id)
    setPickerOpen(false)
  }, [])
  const remove = useCallback((file: File): void => { setFiles(current => current.filter(item => item !== file)) }, [])
  const frame = { open: true, onClose, closeLabel: t('dialog.close'), title: t('import.title'), className: clsx(css.dialog) }
  if (state.phase === 'done') {
    return (
      <Modal {...frame} footer={<Button variant="primary" onClick={onClose}>{t('import.done')}</Button>}>
        <Summary outcomes={state.outcomes} workspace={state.workspace} t={t} />
      </Modal>
    )
  }
  if (state.phase === 'running') {
    const progress = t('import.running', { current: String(state.index + 1), total: String(files.length) })
    return (
      <Modal {...frame} footer={<Button variant="outline" onClick={onClose}>{t('import.cancel')}</Button>}>
        <div className={css.form}>
          <div className={css.fileName}>{files[state.index]?.name}</div>
          <progress className={css.progress} aria-label={progress} value={state.index} max={files.length} />
          <div className={css.hint} role="status">{progress}</div>
        </div>
      </Modal>
    )
  }
  const ready = files.length > 0 && workspace !== undefined
  return (
    <Modal
      {...frame}
      footer={(
        <>
          <Button variant="outline" onClick={onClose}>{t('import.cancel')}</Button>
          <Button variant="primary" disabled={!ready} onClick={start}>{t('import.action')}</Button>
        </>
      )}
    >
      <div className={css.form}>
        <button
          type="button"
          className={clsx(css.drop, dragging && css.dragging)}
          aria-describedby={`${ids}-hint`}
          data-modal-autofocus
          onClick={() => { fileInput.current?.click() }}
          onDragEnter={acceptDrag}
          onDragOver={acceptDrag}
          onDragLeave={(event) => {
            claimFileDrag(event)
            // Moving onto a child element still reports a leave of the target.
            if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
            setDragging(false)
          }}
          onDrop={(event) => {
            if (!claimFileDrag(event)) return
            setDragging(false)
            add([...event.dataTransfer.files])
          }}
        >
          <IconUploadOutlineMedium size={16} className={css.dropIcon} />
          <span className={css.dropTitle}>{t('import.drop')}</span>
          <span className={css.hint} id={`${ids}-hint`}>{t('import.dropHint')}</span>
        </button>
        <input
          ref={fileInput}
          className={css.hiddenInput}
          type="file"
          multiple
          accept=".zip,application/zip"
          aria-label={t('import.files')}
          tabIndex={-1}
          onChange={(event) => {
            add([...event.target.files ?? []])
            event.target.value = ''
          }}
        />
        {rejected && <p className={css.failure} role="alert">{t('import.onlyZip')}</p>}
        {files.length > 0 && (
          <ul className={css.files} aria-label={t('import.files')}>
            {files.map(file => (
              <ChosenFile key={fileKey(file)} file={file} onRemove={remove} t={t} />
            ))}
          </ul>
        )}
        <div className={css.field}>
          <span className={css.label} id={`${ids}-workspace`}>{t('import.workspace')}</span>
          <button
            ref={workspaceButton}
            type="button"
            className={css.workspaceButton}
            aria-haspopup="menu"
            aria-expanded={pickerOpen}
            aria-labelledby={`${ids}-workspace ${ids}-workspace-value`}
            title={workspace?.path}
            onClick={() => { setPickerOpen(shown => !shown) }}
          >
            <IconFolderCloseRegular size={16} />
            <span className={css.workspaceTitle} id={`${ids}-workspace-value`}>
              {workspace === undefined ? t('import.chooseWorkspace') : workspaceTitle}
            </span>
            <IconChevronDownOutlineRegular size={14} className={css.workspaceChevron} />
          </button>
          {renderFactorySlot('workspace.picker', {
            open: pickerOpen,
            anchorRef: workspaceButton,
            selectedId: workspaceId,
            onPick: pickWorkspace,
            onClose: closePicker,
          })}
        </div>
        <p className={css.hint}>{t('import.note')}</p>
      </div>
    </Modal>
  )
}

function ChosenFile({ file, onRemove, t }: { file: File; onRemove: (file: File) => void; t: ImportSessionsRowProps['t'] }) {
  const remove = useCallback((): void => { onRemove(file) }, [file, onRemove])
  return (
    <li className={css.file}>
      <FileTypeIcon path={file.name} size={20} className={css.fileIcon} />
      <span className={css.fileName} title={file.name}>{file.name}</span>
      <span className={css.fileSize}>{fileSizeText(file.size)}</span>
      <Button variant="ghost" size="sm" aria-label={t('import.removeFile', { name: file.name })} onClick={remove}>{t('import.remove')}</Button>
    </li>
  )
}

function Summary({ outcomes, workspace, t }: {
  outcomes: readonly FileOutcome[]
  workspace: string
  t: ImportSessionsRowProps['t']
}) {
  const results = outcomes.flatMap(({ outcome }) => outcome.ok ? [outcome.result] : [])
  const missing = results.reduce((sum, result) => sum + result.missingAttachments, 0)
  const failed = outcomes.flatMap(({ file, outcome }) => outcome.ok ? [] : [{ file, reason: outcome.reason }])
  return (
    <div className={css.form} role="status">
      <div>{t('import.imported', { count: String(results.length), total: String(outcomes.length), name: workspace })}</div>
      {missing > 0 && <div className={css.hint}>{t('import.missingAttachments', { count: String(missing) })}</div>}
      {failed.length > 0 && (
        <ul className={css.files}>
          {failed.map(({ file, reason }) => (
            <li key={fileKey(file)}>
              <div className={css.fileName} title={file.name}>{file.name}</div>
              <div className={css.failure}>{t(`import.error.${reason}`)}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
