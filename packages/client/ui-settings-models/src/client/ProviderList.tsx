/** The configured providers as rows: what each serves, its prompt-cache lifetime, and its credential. */

import type { ReactNode } from 'react'
import { Button, IconChevronRightOutlineRegular, IconPlusOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SettingsNamespaceView } from '@deepseek-ai/dsh-api-remotes/client'
import type { ModelsKey } from './locales.ts'
import { cacheSummary } from './prompt-cache.ts'
import { modelCountLabel, providerAuth, providerCacheSetting, providerHost, providerModelCount } from './provider-groups.ts'
import type { ProviderAuth } from './provider-groups.ts'
import { providerName, ProviderMark } from './ProviderMark.tsx'
import type { SettingsSchemaOperations } from './schema-operations.ts'
import type { SignInStore } from './sign-in-store.ts'
import { SignInSection } from './SignInSection.tsx'
import { PI_AI_ADAPTER_NS } from './store.ts'
import type { ProviderRow } from './store.ts'
import styles from './ModelsSection.module.css'
import css from './ProvidersPanel.module.css'

/** Section copy lookup. */
type Translate = (key: ModelsKey) => string

/** Props of {@link ProviderList}. */
export interface ProviderListProps {
  /** The configured providers, in directory order. */
  rows: readonly ProviderRow[]
  /** Namespace views by id. */
  namespaces: ReadonlyMap<string, SettingsNamespaceView>
  /** Settings schema and immutable path callbacks. */
  schema: SettingsSchemaOperations
  /** Whether the first read is still in flight. */
  loading: boolean
  /** The provider whose row takes the keyboard, because its page was just left. */
  focused: string | undefined
  /** The sign-in controller. */
  signIn: SignInStore
  /** Section copy. */
  t: Translate
  /** Whether settings accept writes. */
  writable: boolean
  /** What plugins add below the list. */
  footer: ReactNode
  /** Open one provider's page. */
  onOpen: (provider: string) => void
  /** Open the add page. */
  onAdd: () => void
}

/** Copy keys of the credential states that name no key. */
const AUTH_LABELS = {
  'signed-in': 'accountSignedIn', 'environment': 'providerKeyEnvironment', 'none': 'providerKeyNone', 'missing': 'credentialMissing', 'account': 'providerAccount',
} as const satisfies Partial<Record<ProviderAuth['kind'], ModelsKey>>

/** Whether a provider's own page shows a sign-in, which holds for every route of the pi-ai adapter. */
function isPiAiFlow(flowKey: string): boolean {
  return flowKey.startsWith(`${PI_AI_ADAPTER_NS}/`)
}

/** The dot of a credential state; an account's state is not known here, so it has none. */
function authDot(kind: Exclude<ProviderAuth['kind'], 'unknown' | 'accounts'>): string | undefined {
  switch (kind) {
    case 'missing': return styles['credentialDotMissing']
    case 'none': return css.dotNone
    case 'account': return undefined
    case 'signed-in':
    case 'environment':
    case 'key': return styles['credentialDotConfigured']
  }
}

/** The credential column: a dot for a known state, then the key's preview or the state in words. */
function AuthCell({ auth, t }: { readonly auth: ProviderAuth; readonly t: Translate }): ReactNode {
  if (auth.kind === 'unknown') return <span className={css.auth} />
  if (auth.kind === 'accounts') {
    return (
      <span className={css.auth} data-kind={auth.usable === 0 ? 'missing' : 'accounts'}>
        <span className={`${styles['credentialDot']} ${styles[auth.usable === 0 ? 'credentialDotMissing' : 'credentialDotConfigured']}`} aria-hidden="true" />
        <span className={css.authText}>
          {t(auth.usable === auth.total ? 'providerAccounts' : 'providerAccountsUsable')
            .replace('{count}', () => String(auth.total)).replace('{usable}', () => String(auth.usable))}
        </span>
      </span>
    )
  }
  const dot = authDot(auth.kind)
  return (
    <span className={css.auth} data-kind={auth.kind}>
      {dot === undefined ? null : <span className={`${styles['credentialDot']} ${dot}`} aria-hidden="true" />}
      <span className={css.authText}>
        {auth.kind === 'key' ? auth.masked ?? t('credentialConfigured') : t(AUTH_LABELS[auth.kind])}
      </span>
    </span>
  )
}

/** The cells of one row. */
function RowCells({ row, namespace, schema, t }: {
  readonly row: ProviderRow
  readonly namespace: SettingsNamespaceView | undefined
  readonly schema: SettingsSchemaOperations
  readonly t: Translate
}): ReactNode {
  const { entry } = row
  const host = providerHost(row, namespace, schema)
  const count = providerModelCount(row, namespace, schema)
  const setting = providerCacheSetting(row, namespace, schema)
  return (
    <>
      <ProviderMark entry={entry} />
      <span className={css.identity}>
        <span className={css.nameLine}>
          <span className={css.name}>{providerName(entry)}</span>
          {entry.declared === true ? <span className={styles['rowTag']}>{t('customTag')}</span> : null}
        </span>
        <span className={css.meta}>
          {host === undefined ? null : <span className={css.host}>{host}</span>}
          {count === undefined ? null : <span>{modelCountLabel(count, t)}</span>}
        </span>
        {entry.error === undefined ? null : <span className={css.rowError}>{entry.error}</span>}
      </span>
      <span className={css.cache} data-chosen={(setting !== undefined && setting !== 'short') || undefined}>
        {cacheSummary(entry.promptCache ?? [], setting, t)}
      </span>
      <AuthCell auth={providerAuth(row)} t={t} />
    </>
  )
}

/**
 * Render the list with its heading and add action.
 * @param props - the rows, their settings, and the navigation callbacks.
 * @returns the list view.
 */
export function ProviderList(props: ProviderListProps): ReactNode {
  const { rows, namespaces, schema, loading, focused, signIn, t, writable, footer, onOpen, onAdd } = props
  const blank = loading
    ? null
    : (
      <div className={css.blank}>
        <p className={css.blankTitle}>{t('providersEmpty')}</p>
        <p className={css.blankHint}>{t('providersEmptyHint')}</p>
        <Button variant="primary" disabled={!writable} onClick={onAdd}>{t('providerAddTitle')}</Button>
      </div>
    )
  return (
    <>
      <header className={css.head}>
        <h1 className={css.title}>
          {t('providers')}
          {rows.length === 0 ? null : <span className={css.count}>{rows.length}</span>}
        </h1>
        <Button variant="primary" icon={<IconPlusOutlineRegular size={14} />} disabled={!writable || loading} onClick={onAdd}>
          {t('providerAdd')}
        </Button>
      </header>
      {rows.length === 0
        ? blank
        : (
          <ul className={css.rows}>
            {rows.map((row) => {
              const { provider } = row.entry
              const cells = <RowCells row={row} namespace={namespaces.get(row.entry.settingsNs)} schema={schema} t={t} />
              return (
                <li key={provider}>
                  {/* The account's models come from its listing, so its row has no page to open. */}
                  {provider === 'deepseek-account'
                    ? <div className={css.row}>{cells}</div>
                    : (
                      <button type="button" className={css.row} autoFocus={provider === focused} onClick={() => { onOpen(provider) }}>
                        {cells}
                        <span className={css.chevron} aria-hidden="true"><IconChevronRightOutlineRegular size={14} /></span>
                      </button>
                    )}
                </li>
              )
            })}
          </ul>
        )}
      {loading ? null : <SignInSection controller={signIn} t={t} shownElsewhere={isPiAiFlow} />}
      {footer}
    </>
  )
}
