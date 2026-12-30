/** One line under the model list's heading that lets a provider follow models.dev, and says what that added. */

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { relativeTime } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ModelsKey } from './locales.ts'
import type { ProviderStatusStore } from './provider-status-store.ts'
import styles from './ModelsSection.module.css'
import css from './ProviderAccounts.module.css'

/** Props of {@link ModelSync}. */
export interface ModelSyncProps {
  /** Whether the profile synchronizes. */
  enabled: boolean
  /** Models the route gained from it. */
  added: readonly string[]
  /** Whether the user declared the provider, so models.dev only describes its models. */
  declared: boolean
  /** The models.dev catalog's state and refresh. */
  status: ProviderStatusStore
  /** Store whether the profile synchronizes; it returns the refusal message, or `undefined`. */
  onChange: (enabled: boolean) => Promise<string | undefined>
  /** Section copy. */
  t: (key: ModelsKey) => string
  /** Disable the actions. */
  disabled: boolean
}

/** Word how long ago the last synchronization was, in the interface language. */
function syncedAgo(at: string, t: (key: ModelsKey) => string): string {
  const { unit, n } = relativeTime(Date.parse(at), Date.now())
  if (unit === 'now') return t('syncJustNow')
  return t('syncOn').replace('{time}', () => new Intl.RelativeTimeFormat(t('formatLocale'), { numeric: 'auto' }).format(-n, unit))
}

/** Word what synchronizing gave the provider; a declared one lists its own models and gains none. */
function gained(count: number, declared: boolean, t: (key: ModelsKey) => string): string[] {
  if (count > 0) return [t('syncAdded').replace('{count}', () => String(count))]
  return declared ? [] : [t('syncNothingNew')]
}

/**
 * Render the line.
 * @param props - the profile's choice, what it added, and the operations.
 * @returns the line; nothing in a composition that does not download models.dev.
 */
export function ModelSync({ enabled, added, declared, status, onChange, t, disabled }: ModelSyncProps): ReactNode {
  const { catalog, syncing, syncFailure } = useSyncExternalStore(
    listener => status.store.subscribe(listener), () => status.store.getSnapshot(),
  )
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState<string | undefined>(undefined)
  useEffect(() => { void status.ensure() }, [status])
  const change = useCallback((next: boolean): void => {
    setBusy(true)
    setRefused(undefined)
    void onChange(next).then(async (message) => {
      setRefused(message)
      if (message === undefined && next) await status.sync()
      setBusy(false)
    })
  }, [onChange, status])
  const start = useCallback((): void => { change(true) }, [change])
  const stop = useCallback((): void => { change(false) }, [change])
  const again = useCallback((): void => { void status.sync() }, [status])
  if (catalog?.networkEnabled !== true) return null
  const locked = disabled || busy || syncing
  const failure = refused ?? (syncFailure === undefined ? undefined : `${t('syncFailed')} ${syncFailure}`)
  const synced = [syncedAgo(catalog.checkedAt, t), ...gained(added.length, declared, t)].join(' · ')
  const text = ((): string => {
    if (!enabled) return t(declared ? 'syncHintDeclared' : 'syncHint')
    return syncing ? t('syncRunning') : synced
  })()
  return (
    <>
      <p className={css.sync}>
        <span role="status" title={added.length === 0 ? undefined : added.join('\n')}>
          {text}
        </span>
        {enabled
          ? (
            <>
              <button type="button" className={styles['textAction']} disabled={locked} onClick={again}>{t('syncAgain')}</button>
              <button type="button" className={styles['textAction']} disabled={locked} onClick={stop}>{t('syncStop')}</button>
            </>
          )
          : <button type="button" className={styles['textAction']} disabled={locked} onClick={start}>{t('syncStart')}</button>}
      </p>
      {failure === undefined ? null : <p role="alert" className={styles['error']}>{failure}</p>}
    </>
  )
}
