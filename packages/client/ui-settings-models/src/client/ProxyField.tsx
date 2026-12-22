/**
 * The network proxy of a provider or of one account: follow the level above, connect directly, or use an address.
 * A pasted address gives its password to the password field, because the address is stored in readable settings.
 */

import { useCallback, useId, useState } from 'react'
import type { ChangeEvent, ReactNode } from 'react'
import { SegmentedControl } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ModelsKey } from './locales.ts'
import { DIRECT, isProxyAddress, proxyTakesPassword, splitProxyAddress } from './proxy-address.ts'
import type { ProxyDraft } from './proxy-address.ts'
import styles from './ModelsSection.module.css'
import css from './ProviderAccounts.module.css'

/** The three ways to connect. */
type ProxyMode = 'inherit' | 'direct' | 'custom'

/** Props of {@link ProxyField}. */
export interface ProxyFieldProps {
  /** The drafted proxy. */
  value: ProxyDraft
  /** Name of the choice that follows the level above. */
  inheritLabel: string
  /** Whether a password is stored for the current address. */
  passwordSaved: boolean
  /** Whether a refused save asks for a usable address. */
  reported: boolean
  /** Section copy. */
  t: (key: ModelsKey) => string
  /** Disable edits. */
  disabled: boolean
  /** Replace the draft. */
  onChange: (next: ProxyDraft) => void
}

function modeOf(address: string | undefined): ProxyMode {
  if (address === undefined) return 'inherit'
  return address === DIRECT ? 'direct' : 'custom'
}

/**
 * Whether a drafted proxy can be saved.
 * @param address - the drafted address.
 * @returns whether it follows, connects directly, or names a proxy.
 */
export function proxyDraftValid(address: string | undefined): boolean {
  return address === undefined || address === DIRECT || isProxyAddress(splitProxyAddress(address).address)
}

/**
 * Render the proxy choice with its address and password.
 * @param props - the draft, its labels, and the change callback.
 * @returns the field.
 */
export function ProxyField({ value, inheritLabel, passwordSaved, reported, t, disabled, onChange }: ProxyFieldProps): ReactNode {
  const id = useId()
  const mode = modeOf(value.address)
  /** The address left when another choice was made, which choosing the address again brings back. */
  const [last, setLast] = useState('')
  const choose = useCallback((next: ProxyMode): void => {
    if (mode === 'custom') setLast(value.address ?? '')
    if (next === 'custom') onChange({ address: last })
    else onChange({ address: next === 'direct' ? DIRECT : undefined })
  }, [last, mode, onChange, value.address])
  const type = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    onChange({ ...value, address: event.target.value })
  }, [onChange, value])
  const settle = useCallback((): void => {
    const { address, password } = splitProxyAddress(value.address ?? '')
    if (address !== value.address) onChange({ ...value, address, ...password === undefined ? {} : { password } })
  }, [onChange, value])
  const typePassword = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    onChange({ address: value.address, ...event.target.value === '' ? {} : { password: event.target.value } })
  }, [onChange, value.address])
  const address = value.address ?? ''
  const invalid = mode === 'custom' && (reported || address !== '') && !proxyDraftValid(address)
  return (
    <div className={css.proxy}>
      <SegmentedControl
        id={id}
        kind="radio"
        label={t('proxy')}
        value={mode}
        disabled={disabled}
        className={css.proxyModes}
        options={[
          { value: 'inherit', label: inheritLabel },
          { value: 'direct', label: t('proxyDirect') },
          { value: 'custom', label: t('proxyCustom') },
        ]}
        onChange={choose}
      />
      {mode === 'custom'
        ? (
          <div className={css.proxyInputs}>
            <input
              className={styles['input']}
              type="text"
              value={address}
              placeholder="http://127.0.0.1:7890"
              aria-label={t('proxyAddress')}
              aria-invalid={invalid}
              spellCheck={false}
              autoComplete="off"
              disabled={disabled}
              onChange={type}
              onBlur={settle}
            />
            {proxyTakesPassword(address)
              ? (
                <input
                  className={styles['input']}
                  type="password"
                  value={value.password ?? ''}
                  placeholder={t(passwordSaved ? 'proxyPasswordSaved' : 'proxyPassword')}
                  aria-label={t('proxyPassword')}
                  autoComplete="new-password"
                  disabled={disabled}
                  onChange={typePassword}
                />
              )
              : null}
            {invalid
              ? <p className={styles['error']}>{t('proxyInvalid')}</p>
              : <p className={styles['advancedHint']}>{t('proxyHint')}</p>}
          </div>
        )
        : null}
    </div>
  )
}
