/** The import dialog: YAML from a file or pasted text, and the Host's report of what it stored. */

import { useCallback, useRef, type ChangeEvent, type DragEvent, type ReactNode } from 'react'
import { Button, Checkbox, IconUploadOutlineRegular, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { missingNames } from './KitSeat.tsx'
import type { KitImportDraft } from './kit-store.ts'
import type { KitPartProps } from './KitsPage.tsx'
import css from './KitsPage.module.css'

/** Allow a drop; without this the browser opens the file. */
function allowDrop(event: DragEvent): void {
  event.preventDefault()
}

/**
 * Render the import dialog.
 * @param props - the document, its replace choice and report, and the callbacks.
 * @returns the dialog.
 */
export function KitImportDialog({ state, importer, patchImport, runImport, closeImport, t }: Pick<
  KitPartProps, 'state' | 'patchImport' | 'runImport' | 'closeImport' | 't'
> & { readonly importer: KitImportDraft }): ReactNode {
  const file = useRef<HTMLInputElement>(null)
  const { report, error } = importer
  // 导入后名单会重新读取；模型不在目录中时不妨碍导入，但套用时会跳过。
  const unavailable = state.rows.flatMap(row => row.unavailable !== undefined && report?.imported.includes(row.kit) === true
    ? [{ kit: row.kit, names: row.unavailable.map(({ name }) => name).join(t('listSeparator')) }]
    : [])
  const run = useCallback((): void => { void runImport() }, [runImport])
  const setReplace = useCallback((replace: boolean): void => { patchImport({ replace }) }, [patchImport])
  const read = useCallback((picked: File | undefined): void => {
    if (picked !== undefined) void picked.text().then((yaml) => { patchImport({ yaml }) })
  }, [patchImport])
  const browse = useCallback((): void => { file.current?.click() }, [])
  return (
    <Modal
      open
      className={css.importDialog as string}
      onClose={closeImport}
      title={t('importTitle')}
      closeLabel={t('close')}
      footer={report === null
        ? (
          <>
            <Button variant="outline" onClick={closeImport}>{t('cancel')}</Button>
            <Button variant="primary" disabled={importer.busy || importer.yaml.trim() === ''} onClick={run}>{t('importConfirm')}</Button>
          </>
        )
        : <Button variant="primary" onClick={closeImport}>{t('close')}</Button>}
    >
      {report === null
        ? (
          <div className={css.importBody}>
            <textarea
              className={css.importText}
              rows={12}
              spellCheck={false}
              aria-label={t('importTitle')}
              placeholder={t('importHint')}
              value={importer.yaml}
              disabled={importer.busy}
              data-modal-autofocus
              onDragOver={allowDrop}
              onDrop={(event) => {
                event.preventDefault()
                read(event.dataTransfer.files[0])
              }}
              onChange={(event) => { patchImport({ yaml: event.target.value }) }}
            />
            <div className={css.importOptions}>
              <Checkbox checked={importer.replace} label={t('importReplace')} disabled={importer.busy} onChange={setReplace} />
              <Button size="sm" variant="outline" disabled={importer.busy} icon={<IconUploadOutlineRegular size={14} />} onClick={browse}>
                {t('importFile')}
              </Button>
              <input
                ref={file} type="file" accept=".yaml,.yml" hidden
                onChange={(event: ChangeEvent<HTMLInputElement>) => {
                  read(event.target.files?.[0])
                  // Choosing the same file again reads it again.
                  event.target.value = ''
                }}
              />
            </div>
            {error !== null && <p className={css.error} role="alert">{t('importFailed', { message: error })}</p>}
          </div>
        )
        : (
          <div className={css.importBody} role="status">
            <p className={css.importDone}>{t('importDone', { count: String(report.imported.length) })}</p>
            {report.skipped.map(entry => (
              <p key={`skip-${entry.kit}`} className={css.muted}>{t('importSkipped', { kit: entry.kit, reason: entry.reason })}</p>
            ))}
            {report.missing.map(entry => (
              <p key={`missing-${entry.kit}`} className={css.warn}>
                {t('importMissing', { kit: entry.kit, names: missingNames(entry.referents, t) })}
              </p>
            ))}
            {unavailable.map(({ kit, names }) => (
              <p key={`unavailable-${kit}`} className={css.warn}>{t('importUnavailable', { kit, names })}</p>
            ))}
          </div>
        )}
    </Modal>
  )
}
