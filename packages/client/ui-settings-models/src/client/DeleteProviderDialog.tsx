/** Confirms the removal of one provider and reports why a removal failed. */

import { useCallback, useState } from 'react'
import type { ReactNode } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ModelsOperations } from './operations.ts'
import { providerCopy, removeProviderProfile } from './provider-target.tsx'
import type { EditorTarget } from './provider-target.tsx'
import type { ModelsSettingsStore } from './store.ts'
import type { ModelsKey } from './locales.ts'
import styles from './ModelsSection.module.css'

/** Props of {@link DeleteProviderDialog}. */
export interface DeleteProviderDialogProps {
  /** The provider to remove; absent while the dialog is closed. */
  target: EditorTarget | undefined
  /** The page's Host operations. */
  operations: ModelsOperations
  /** The page store to refresh after the removal. */
  controller: ModelsSettingsStore
  /** Section copy. */
  t: (key: ModelsKey) => string
  /** Close the dialog; `removed` reports whether the provider was removed. */
  onClose: (removed: boolean) => void
}

/**
 * Render the confirmation. The dialog stays open while the removal runs, and after one that failed.
 * @param props - the target, the Host operations, and the close callback.
 * @returns the dialog.
 */
export function DeleteProviderDialog({ target, operations, controller, t, onClose }: DeleteProviderDialogProps): ReactNode {
  const [deleting, setDeleting] = useState(false)
  const [failure, setFailure] = useState<string | undefined>(undefined)
  const close = useCallback((): void => {
    if (deleting) return
    setFailure(undefined)
    onClose(false)
  }, [deleting, onClose])
  const confirm = useCallback((): void => {
    /* v8 ignore next -- the action only renders with a target and is disabled while a deletion is pending */
    if (target === undefined || deleting) return
    setDeleting(true)
    setFailure(undefined)
    void removeProviderProfile(operations, controller, target)
      .then((message) => {
        if (message === undefined) onClose(true)
        else setFailure(message)
      })
      .finally(() => { setDeleting(false) })
  }, [controller, deleting, onClose, operations, target])
  /** Copy that names the provider; empty while the dialog closes. */
  const say = (key: ModelsKey): string => target === undefined ? '' : providerCopy(t(key), target)
  return (
    <Modal
      open={target !== undefined}
      onClose={close}
      title={say('deleteTitle')}
      closeLabel={t('close')}
      description={say(target?.credentialRef === undefined ? 'deleteDescription' : 'deleteDescriptionWithCredential')}
      className={styles['deleteDialog'] as string}
      footer={(
        <>
          <Button variant="outline" data-modal-autofocus disabled={deleting} onClick={close}>
            {t('cancel')}
          </Button>
          <Button variant="outline" className={styles['deleteConfirm']} disabled={deleting} onClick={confirm}>
            {say(deleting ? 'deleting' : 'deleteConfirm')}
          </Button>
        </>
      )}
    >
      {failure === undefined ? null : <p className={styles['error']}>{failure}</p>}
    </Modal>
  )
}
