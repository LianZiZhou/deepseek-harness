/** An API key input that also takes a paste of several keys, one per line. */

import { useCallback } from 'react'
import type { ChangeEvent, ClipboardEvent, ReactNode } from 'react'
import { apiKeyFailure } from './apiKey.ts'
import type { ApiKeyFailureKey } from './apiKey.ts'
import { ApiKeyInput } from './ApiKeyInput.tsx'
import type { ModelsKey } from './locales.ts'
import { pastedKeys } from './provider-accounts.ts'
import styles from './ModelsSection.module.css'
import css from './ProviderAccounts.module.css'

/** Drafted keys. */
export interface KeysDraft {
  /** Text of the input. */
  readonly typed: string
  /** Keys of a paste with several lines, which replace the input. */
  readonly several: readonly string[]
}

/** The draft of an untouched field. */
export const NO_KEYS: KeysDraft = { typed: '', several: [] }

/**
 * The keys a draft holds.
 * @param draft - the drafted keys.
 * @returns the keys without surrounding spaces; empty for an untouched field.
 */
export function keysOf(draft: KeysDraft): readonly string[] {
  if (draft.several.length > 0) return draft.several
  const typed = draft.typed.trim()
  return typed === '' ? [] : [typed]
}

/**
 * Why a draft cannot be stored.
 * @param draft - the drafted keys.
 * @returns the copy key of the first problem, or `undefined`.
 */
export function keysFailure(draft: KeysDraft): ApiKeyFailureKey | undefined {
  const values = draft.several.length > 0 ? draft.several : [draft.typed]
  return values.map(value => apiKeyFailure(value)).find(found => found !== undefined)
}

/** Enough of a key to recognize it. */
function preview(key: string): string {
  return key.length < 12 ? '••••' : `${key.slice(0, 3)}…${key.slice(-4)}`
}

/** Props of {@link KeysInput}. */
export interface KeysInputProps {
  /** The drafted keys. */
  value: KeysDraft
  /** Whether a paste may hold several keys. */
  multiple: boolean
  /** The stored key that the draft replaces. */
  saved?: { readonly masked: string | undefined }
  /** Whether the field shows as failed. */
  invalid: boolean
  /** Whether the form needs a key. */
  required?: boolean
  /** Whether the input takes the focus of the dialog around it. */
  modalFocus?: boolean
  /** Section copy. */
  t: (key: ModelsKey) => string
  /** Disable edits. */
  disabled: boolean
  /** Replace the draft. */
  onChange: (next: KeysDraft) => void
}

/**
 * Render the input, or the pasted keys with an action that drops them.
 * @param props - the draft, its stored key, and the change callback.
 * @returns the control without its label.
 */
export function KeysInput({
  value, multiple, saved, invalid, required = false, modalFocus = false, t, disabled, onChange,
}: KeysInputProps): ReactNode {
  const type = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    onChange({ typed: event.target.value, several: [] })
  }, [onChange])
  const paste = useCallback((event: ClipboardEvent<HTMLInputElement>): void => {
    const found = multiple ? pastedKeys(event.clipboardData.getData('text')) : []
    if (found.length < 2) return
    event.preventDefault()
    onChange({ typed: '', several: found })
  }, [multiple, onChange])
  const drop = useCallback((): void => { onChange(NO_KEYS) }, [onChange])
  if (value.several.length > 0) {
    return (
      <div className={css.several}>
        <ul className={css.severalKeys} aria-label={t('keyInput')}>
          {value.several.map(key => <li key={key}>{preview(key)}</li>)}
        </ul>
        <button type="button" className={styles['textAction']} disabled={disabled} onClick={drop}>{t('accountKeysClear')}</button>
      </div>
    )
  }
  return (
    <ApiKeyInput
      t={t}
      value={value.typed}
      {...saved === undefined ? {} : { saved }}
      placeholder={t('keyPlaceholder')}
      aria-label={t('keyInput')}
      invalid={invalid}
      required={required}
      data-modal-autofocus={modalFocus || undefined}
      disabled={disabled}
      onChange={type}
      onPaste={paste}
    />
  )
}
