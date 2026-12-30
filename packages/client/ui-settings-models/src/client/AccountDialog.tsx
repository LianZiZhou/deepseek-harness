/** Adds keys to a provider, or edits one of its accounts: a name, the key, and a proxy of its own. */

import { useCallback, useState } from 'react'
import type { ChangeEvent, ReactNode } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { keysFailure, KeysInput, keysOf, NO_KEYS } from './KeysInput.tsx'
import type { KeysDraft } from './KeysInput.tsx'
import type { ModelsKey } from './locales.ts'
import { ProxyField, proxyDraftValid } from './ProxyField.tsx'
import type { ProxyDraft } from './proxy-address.ts'
import styles from './ModelsSection.module.css'
import css from './ProviderAccounts.module.css'

/** What the dialog hands to its owner. */
export interface AccountDraft {
  readonly name: string
  /** The keys to store; empty keeps the stored one. Only a new account may carry several. */
  readonly keys: readonly string[]
  readonly proxy: ProxyDraft
}

/** The account the dialog opens with; absent fields belong to a new account. */
export interface AccountDialogTarget {
  /** Heading of the dialog. */
  readonly title: string
  readonly name: string
  readonly proxy: string | undefined
  readonly proxyPasswordSaved: boolean
  /** `new` requires a key and takes several, `saved` replaces one, and `none` belongs to a sign-in. */
  readonly key: 'new' | 'saved' | 'none'
  /** Preview of the stored key. */
  readonly masked?: string
}

/** Props of {@link AccountDialog}. */
export interface AccountDialogProps {
  /** The account to edit. */
  target: AccountDialogTarget
  /** Section copy. */
  t: (key: ModelsKey) => string
  /** Close without a change. */
  onClose: () => void
  /** Store the draft; the dialog stays open with the message it returns. */
  onSave: (draft: AccountDraft) => Promise<string | undefined>
}

/** The label of the button that stores the draft. */
function submitLabel(adding: boolean, keys: number, t: (key: ModelsKey) => string): string {
  if (keys > 1) return t('accountAddSeveral').replace('{count}', () => String(keys))
  return t(adding ? 'accountAdd' : 'apply')
}

/**
 * Render the dialog.
 * @param props - the account, copy, and callbacks.
 * @returns the open dialog.
 */
export function AccountDialog({ target, t, onClose, onSave }: AccountDialogProps): ReactNode {
  const [name, setName] = useState(target.name)
  const [key, setKey] = useState<KeysDraft>(NO_KEYS)
  const [proxy, setProxy] = useState<ProxyDraft>({ address: target.proxy })
  const [reported, setReported] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | undefined>(undefined)
  const keys = keysOf(key)
  const badKey = keysFailure(key)
  const keyFailure = badKey ?? (target.key === 'new' && keys.length === 0 ? 'keyRequired' as const : undefined)
  const shownFailure = badKey ?? (reported ? keyFailure : undefined)
  const adding = target.key === 'new'

  const typeName = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setName(event.target.value) }, [])
  const save = useCallback((): void => {
    if (keyFailure !== undefined || !proxyDraftValid(proxy.address)) {
      setReported(true)
      return
    }
    setBusy(true)
    setFailure(undefined)
    void onSave({ name: name.trim(), keys, proxy }).then((message) => {
      // A stored draft closes the dialog, so only a refusal has a dialog left to change.
      if (message === undefined) return
      setFailure(message)
      setBusy(false)
    })
  }, [keyFailure, keys, name, onSave, proxy])

  return (
    <Modal
      open
      onClose={onClose}
      title={target.title}
      closeLabel={t('close')}
      className={css.dialog as string}
      footer={(
        <>
          <Button variant="outline" disabled={busy} onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" disabled={busy} onClick={save}>
            {submitLabel(adding, keys.length, t)}
          </Button>
        </>
      )}
    >
      <div className={css.form}>
        {target.key !== 'none' && (
          <div className={styles['field']}>
            <span className={styles['fieldLabel']}>{t('keyInput')}</span>
            <KeysInput
              value={key}
              multiple={adding}
              {...target.key === 'saved' && { saved: { masked: target.masked } }}
              invalid={shownFailure !== undefined}
              modalFocus={adding}
              t={t}
              disabled={busy}
              onChange={setKey}
            />
            {shownFailure !== undefined && <p className={styles['error']}>{t(shownFailure)}</p>}
            {adding && shownFailure === undefined && keys.length < 2 && <p className={styles['advancedHint']}>{t('accountKeysHint')}</p>}
          </div>
        )}
        <div className={styles['field']}>
          <span className={styles['fieldLabel']}>{t('accountName')}</span>
          <input
            className={styles['input']}
            type="text"
            value={name}
            placeholder={t('accountNamePlaceholder')}
            aria-label={t('accountName')}
            data-modal-autofocus={target.key === 'none' || undefined}
            disabled={busy}
            onChange={typeName}
          />
        </div>
        <div className={styles['field']}>
          <span className={styles['fieldLabel']}>{t('proxy')}</span>
          <ProxyField
            value={proxy}
            inheritLabel={t('proxyProvider')}
            passwordSaved={target.proxyPasswordSaved}
            reported={reported}
            t={t}
            disabled={busy}
            onChange={setProxy}
          />
        </div>
        {failure === undefined ? null : <p role="alert" className={styles['error']}>{failure}</p>}
      </div>
    </Modal>
  )
}
