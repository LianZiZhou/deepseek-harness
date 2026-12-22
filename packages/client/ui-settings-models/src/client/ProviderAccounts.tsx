/**
 * The keys and sign-ins of one provider. A provider with only its own credential shows that credential's fields and
 * the actions that add another; from the second account on, a list shows every account in the order requests try them.
 * Each change is stored when it is made, apart from the staged settings around it.
 */

import { useCallback, useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import {
  Button, IconEllipsisOutlineRegular, IconPlusOutlineRegular, Menu, SegmentedControl, Switch,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { LlmAccountStatus } from '@deepseek-ai/dsh-api-remotes/client'
import type { AuthorizationEntryView } from '@deepseek-ai/dsh-api-settings-controller/types'
import { AccountDialog } from './AccountDialog.tsx'
import type { AccountDialogTarget, AccountDraft } from './AccountDialog.tsx'
import { connectionOutcome } from './ConnectionTest.tsx'
import { deriveKeyRef } from './key-ref.ts'
import type { ModelsKey } from './locales.ts'
import type { ConnectionTestOutcome, ModelsOperations } from './operations.ts'
import {
  accountState, isPageRef, MAIN_ACCOUNT, moveAccount, newKeyAccounts, newSignInId,
  proxyPasswordRef, proxyWrite, removeAccount, withAccounts,
} from './provider-accounts.ts'
import type { AccountConfig, AccountState, CredentialStates, ProfileChange } from './provider-accounts.ts'
import type { ProviderStatusStore } from './provider-status-store.ts'
import { DIRECT } from './proxy-address.ts'
import { isSignIn, SignInProgress } from './SignInSection.tsx'
import type { SignInStore } from './sign-in-store.ts'
import { PI_AI_ADAPTER_NS } from './store.ts'
import styles from './ModelsSection.module.css'
import css from './ProviderAccounts.module.css'

/** Section copy lookup. */
type Translate = (key: ModelsKey) => string

/** How requests pick an account. */
export type AccountRouting = 'in-order' | 'rotate'

/** What the page knows about the provider's own credential. */
export interface OwnCredential {
  /** Whether a key or environment credential is in effect; `undefined` while unknown. */
  readonly configured: boolean | undefined
  /** Preview of a key the page stored. */
  readonly masked: string | undefined
  /** Whether the provider can use a key at all. */
  readonly takesKey: boolean
}

/** Props of {@link ProviderAccounts}. */
export interface ProviderAccountsProps {
  /** Provider route key. */
  provider: string
  /** Every account in the order requests try them. */
  accounts: readonly AccountConfig[]
  /** Whether the profile lists accounts, so that the list shows even one. */
  listed: boolean
  /** Whether a settings layer below the user's lists accounts. */
  inherited: boolean
  /** How requests pick an account. */
  routing: AccountRouting
  /** State of the provider's own credential. */
  own: OwnCredential
  /** Credential states of the other accounts. */
  credentials: CredentialStates
  /** The page's sign-in controller; absent when the adapter has no sign-ins. */
  signIn: SignInStore | undefined
  /** Runtime states of the accounts. */
  status: ProviderStatusStore
  /** The page's Host operations. */
  operations: ModelsOperations
  /** Namespace whose adapter family tests connections. */
  settingsNs: string
  /** Store a profile change now; it returns the refusal message, or `undefined`. */
  write: (change: ProfileChange) => Promise<string | undefined>
  /** Section copy. */
  t: Translate
  /** Disable writes. */
  disabled: boolean
  /** The fields of the provider's only credential. */
  children: ReactNode
}

const ROUTING_HINTS: Readonly<Record<AccountRouting, ModelsKey>> = { 'in-order': 'accountInOrderHint', 'rotate': 'accountRotateHint' }

/** Copy of the failures that make an account rest. */
const REASONS: Readonly<Record<string, ModelsKey>> = {
  ACCOUNT_QUOTA: 'accountQuota',
  QUOTA: 'accountQuota',
  RATE_LIMIT: 'accountRateLimit',
  AUTH: 'accountRejected',
  INVALID_CREDENTIAL: 'accountRejected',
  ACCOUNT_TOKEN_INVALID: 'accountRejected',
  ACCOUNT_SIGN_IN_REQUIRED: 'accountRejected',
  TIMEOUT: 'accountUnreachable',
  TRANSPORT: 'accountUnreachable',
}

/** The record key of an account's sign-in. */
function flowKeyOf(provider: string, account: string): string {
  return `${PI_AI_ADAPTER_NS}/${provider}${account === MAIN_ACCOUNT ? '' : `--${account}`}`
}

/** A time within a day as the clock shows it, or with its date. */
function clock(at: number, t: Translate): string {
  const time = { hour: '2-digit', minute: '2-digit' } as const
  const distant = at - Date.now() > 20 * 3_600_000
  return new Intl.DateTimeFormat(t('formatLocale'), distant ? { month: 'numeric', day: 'numeric', ...time } : time).format(at)
}

/** Render again when the next rest ends, because the Host announces only its start. */
function useRestEnds(statuses: readonly LlmAccountStatus[]): void {
  const [, setEnded] = useState(0)
  const next = Math.min(...statuses.map(status => status.restingUntil ?? Infinity).filter(until => until > Date.now()))
  useEffect(() => {
    if (!Number.isFinite(next)) return
    const timer = setTimeout(() => { setEnded(next) }, Math.min(next - Date.now() + 50, 2_147_483_647))
    return () => { clearTimeout(timer) }
  }, [next])
}

/** One account with everything its row shows. */
interface AccountView {
  readonly account: AccountConfig
  readonly title: string
  /** The credential's preview under a name, and the account's own proxy. */
  readonly detail: readonly string[]
  readonly state: AccountState
  /** Whether the next request starts with it. */
  readonly first: boolean
  readonly signsIn: boolean
  readonly signedIn: boolean
  readonly flow: AuthorizationEntryView | undefined
  readonly masked: string | undefined
}

/** A sign-in has no preview to show, so it is named by its number. */
function signInName(id: string, t: Translate): string {
  const number = id === MAIN_ACCOUNT ? '1' : /\d+$/.exec(id)?.[0]
  return t('accountNumbered').replace('{number}', () => number ?? id)
}

/** The state column of a row. */
function stateText({ state, first, signsIn }: AccountView, routing: AccountRouting, t: Translate): string {
  switch (state.kind) {
    case 'off': return t('accountOff')
    case 'missing': return t(signsIn ? 'accountSignedOut' : 'accountKeyMissing')
    case 'resting': {
      const reason = state.code === undefined ? undefined : REASONS[state.code]
      return `${reason === undefined ? '' : `${t(reason)} · `}${t('accountBack').replace('{time}', () => clock(state.until, t))}`
    }
    case 'ready':
      if (routing === 'rotate') return t('accountReady')
      return t(first ? 'accountInUse' : 'accountStandby')
  }
}

/** Ids of the row menu. */
type RowAction = 'first' | 'up' | 'down' | 'test' | 'edit' | 'sign-out' | 'remove'

/** Props of one row. */
interface AccountRowProps {
  readonly view: AccountView
  readonly routing: AccountRouting
  readonly position: number
  readonly count: number
  /** Whether it is the only account that is on, which must stay on. */
  readonly lastOn: boolean
  readonly removable: boolean
  readonly tested: ConnectionTestOutcome | 'running' | undefined
  readonly signIn: SignInStore | undefined
  readonly disabled: boolean
  readonly t: Translate
  readonly onToggle: (id: string, on: boolean) => void
  readonly onAction: (id: string, action: RowAction) => void
}

/** The outcome of a row's connection test. */
function RowTest({ tested, t }: Pick<AccountRowProps, 'tested' | 't'>): ReactNode {
  if (tested === undefined) return null
  if (tested === 'running') return <p role="status" className={css.rowNote}>{t('testRunning')}</p>
  const { tone, text } = connectionOutcome(tested, t)
  return <p role="status" className={css.rowNote} data-tone={tone}>{text}</p>
}

/** Starts one sign-in method of an account that is signed out. */
function SignInButton({ method, disabled, onBegin, children }: {
  readonly method: AuthorizationEntryView['methods'][number]
  readonly disabled: boolean
  readonly onBegin: (method: string) => void
  readonly children: ReactNode
}): ReactNode {
  const begin = useCallback((): void => { onBegin(method.id) }, [method.id, onBegin])
  return <Button size="sm" variant="outline" title={method.label} disabled={disabled} onClick={begin}>{children}</Button>
}

function AccountRow(props: AccountRowProps): ReactNode {
  const { view, routing, position, count, signIn, disabled, t, onToggle, onAction } = props
  const { account, state, flow } = view
  const [open, setOpen] = useState(false)
  const close = useCallback((): void => { setOpen(false) }, [])
  const toggleMenu = useCallback((): void => { setOpen(shown => !shown) }, [])
  const toggle = useCallback((on: boolean): void => { onToggle(account.id, on) }, [account.id, onToggle])
  const select = useCallback((id: string): void => {
    setOpen(false)
    onAction(account.id, id as RowAction)
  }, [account.id, onAction])
  const flowKey = flow?.key
  const beginSignIn = useCallback((method: string): void => {
    if (flowKey !== undefined) void signIn?.begin(flowKey, method)
  }, [flowKey, signIn])
  const cancelSignIn = useCallback((): void => {
    if (flowKey !== undefined) void signIn?.cancel(flowKey)
  }, [flowKey, signIn])
  const items: MenuEntry[] = [
    ...position > 0 ? [{ id: 'first', label: t('accountMakeFirst') }] : [],
    ...position > 1 ? [{ id: 'up', label: t('accountMoveUp') }] : [],
    ...count > 2 && position < count - 1 ? [{ id: 'down', label: t('accountMoveDown') }] : [],
    ...count > 1 ? [{ type: 'separator' as const, id: 'order' }] : [],
    { id: 'test', label: t('test') },
    { id: 'edit', label: t('edit') },
    ...view.signsIn && view.signedIn ? [{ id: 'sign-out', label: t('accountSignOut') }] : [],
    ...props.removable ? [{ type: 'separator' as const, id: 'danger' }, { id: 'remove', label: t('accountRemove'), danger: true }] : [],
  ]
  const attempt = flow === undefined ? undefined : signIn?.attempt(flow.key)
  const signing = attempt !== undefined && (attempt.busy || attempt.prompt !== undefined)
  const methods = flow?.methods.filter(method => method.id !== 'api-key') ?? []
  return (
    <li className={css.account} data-state={state.kind} data-first={(view.first && routing === 'in-order') || undefined}>
      <div className={css.accountHead}>
        <span className={css.dot} aria-hidden="true" />
        <span className={css.accountText}>
          <span className={css.accountTitle} data-key={account.name === undefined && !view.signsIn || undefined}>{view.title}</span>
          {view.detail.length === 0 ? null : <span className={css.accountDetail}>{view.detail.join(' · ')}</span>}
        </span>
        <span className={css.accountState} title={state.kind === 'resting' ? state.message : undefined}>{stateText(view, routing, t)}</span>
        {signing && flow !== undefined
          ? <Button size="sm" variant="outline" onClick={cancelSignIn}>{t('signInCancel')}</Button>
          : null}
        {!signing && state.kind === 'missing' && view.signsIn && flow !== undefined
          ? methods.map(method => (
            <SignInButton key={method.id} method={method} disabled={disabled || flow.inFlight} onBegin={beginSignIn}>
              {methods.length > 1 ? method.label : t('accountSignIn')}
            </SignInButton>
          ))
          : null}
        <Switch
          checked={account.disabled !== true}
          label={t('accountUse').replace('{account}', () => view.title)}
          disabled={disabled || props.lastOn}
          title={props.lastOn ? t('accountLastOn') : undefined}
          onChange={toggle}
        />
        <Menu
          open={open}
          align="end"
          onClose={close}
          items={items}
          onSelect={select}
          anchor={(
            <Button
              size="sm"
              aria-label={t('accountActions').replace('{account}', () => view.title)}
              title={t('providerActions')}
              aria-haspopup="menu"
              aria-expanded={open}
              disabled={disabled}
              icon={<IconEllipsisOutlineRegular size={16} />}
              onClick={toggleMenu}
            />
          )}
        />
      </div>
      <RowTest tested={props.tested} t={t} />
      {flow === undefined || attempt === undefined || signIn === undefined
        ? null
        : <SignInProgress flow={flow} state={attempt} controller={signIn} t={t} />}
    </li>
  )
}

/** The dialog that is open: a new key, or one account. */
type Editing = { readonly kind: 'add' } | { readonly kind: 'edit'; readonly id: string }

const NO_FLOWS: readonly AuthorizationEntryView[] = []
const noSubscription = (): (() => void) => () => {}

/**
 * Render the provider's credential fields with its account actions, or its account list.
 * @param props - the accounts, their states, and the operations that change them.
 * @returns rows of the page's connection card.
 */
export function ProviderAccounts(props: ProviderAccountsProps): ReactNode {
  const { provider, accounts, routing, own, credentials, signIn, status, operations, settingsNs, write, t } = props
  const id = useId()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | undefined>(undefined)
  const [editing, setEditing] = useState<Editing | undefined>(undefined)
  const [tests, setTests] = useState<Readonly<Record<string, ConnectionTestOutcome | 'running'>>>({})
  const disabled = props.disabled || busy
  const flows = useSyncExternalStore(
    signIn === undefined ? noSubscription : listener => signIn.store.subscribe(listener),
    () => signIn?.store.getSnapshot(),
  )
  if (flows?.status === 'idle') void signIn?.load()
  const running = useSyncExternalStore(listener => status.store.subscribe(listener), () => status.store.getSnapshot().accounts)
  useEffect(() => { void status.ensure() }, [status])
  const statuses = useMemo(() => running.filter(entry => entry.provider === provider), [provider, running])
  useRestEnds(statuses)

  const known = flows?.status === 'ready' ? flows.flows : NO_FLOWS
  const ownFlow = known.find(flow => flow.key === flowKeyOf(provider, MAIN_ACCOUNT) && isSignIn(flow))
  const views = accounts.map((account): Omit<AccountView, 'first'> => {
    const main = account.id === MAIN_ACCOUNT
    const flow = main ? ownFlow : known.find(candidate => candidate.key === flowKeyOf(provider, account.id))
    const signedIn = flow?.signedIn === true
    const signsIn = main ? own.configured !== true && (signedIn || !own.takesKey) : account.apiKeyEnv === undefined
    const info = account.apiKeyEnv === undefined ? undefined : credentials[account.apiKeyEnv]
    const masked = main ? own.masked : info?.masked
    const configured = ((): boolean | undefined => {
      if (signsIn) return flow === undefined ? undefined : signedIn
      return main ? own.configured : info?.configured
    })()
    // A key without a preview comes from the environment, or is not stored.
    const keyName = masked ?? t(configured === true ? 'providerKeyEnvironment' : 'keyInput')
    const credential = signsIn ? signInName(account.id, t) : keyName
    return {
      account, signsIn, signedIn, flow, masked,
      title: account.name ?? credential,
      detail: [
        ...account.name === undefined ? [] : [credential],
        ...account.proxy === undefined ? [] : [account.proxy === DIRECT ? t('proxyDirect') : account.proxy],
      ],
      state: accountState(account, configured, statuses.find(entry => entry.account === account.id)),
    }
  })
  const firstReady = views.findIndex(view => view.state.kind === 'ready')
  const on = accounts.filter(account => account.disabled !== true)

  /** Run one change with the list locked, and show why it was refused. */
  const change = useCallback(async (run: () => Promise<string | undefined>): Promise<string | undefined> => {
    setBusy(true)
    setFailure(undefined)
    const message = await run()
    setBusy(false)
    return message
  }, [])
  const store = useCallback((next: readonly AccountConfig[], ownKey?: string): Promise<string | undefined> => {
    const list = withAccounts(next, props.inherited)
    return write(profile => list(ownKey === undefined ? profile : { ...profile, apiKeyEnv: ownKey }))
  }, [props.inherited, write])
  const report = useCallback((done: Promise<string | undefined>): void => { void done.then(setFailure) }, [])

  const toggle = useCallback((account: string, enabled: boolean): void => {
    report(change(() => store(accounts.map(entry => entry.id === account ? { ...entry, disabled: !enabled } : entry))))
  }, [accounts, change, report, store])

  const remove = useCallback((account: AccountConfig, flow: AuthorizationEntryView | undefined): void => {
    const removal = removeAccount(accounts, account.id)
    if (removal === undefined) return
    const kept = new Set([removal.ownKey, ...removal.accounts.flatMap(entry => [entry.apiKeyEnv, entry.proxyPasswordEnv])])
    const refs = [account.apiKeyEnv, account.proxyPasswordEnv].filter((ref): ref is string =>
      ref !== undefined && !kept.has(ref) && isPageRef(provider, ref) && credentials[ref]?.writable !== false)
    report(change(async () => {
      // The stored secrets go first, so a refusal leaves a row from which the removal can be repeated.
      if (account.apiKeyEnv === undefined && flow?.signedIn === true) {
        const refused = await signIn?.signOut(flow.key)
        if (refused !== undefined) return refused
      }
      for (const ref of refs) {
        const refused = await operations.removeCredential(ref)
        if (refused !== undefined) return refused
      }
      return await store(removal.accounts, removal.ownKey)
    }))
  }, [accounts, change, credentials, operations, provider, report, signIn, store])

  const test = useCallback((account: string): void => {
    setTests(previous => ({ ...previous, [account]: 'running' }))
    void operations.testConnection(settingsNs, { provider, account }).then((outcome) => {
      setTests(previous => ({ ...previous, [account]: outcome }))
    })
  }, [operations, provider, settingsNs])

  const act = useCallback((account: string, action: RowAction): void => {
    const position = accounts.findIndex(entry => entry.id === account)
    const view = views[position]
    if (view === undefined) return
    const move = (to: number): void => { report(change(() => store(moveAccount(accounts, account, to)))) }
    switch (action) {
      case 'first': move(0); return
      case 'up': move(position - 1); return
      case 'down': move(position + 1); return
      case 'test': test(account); return
      case 'edit': setEditing({ kind: 'edit', id: account }); return
      case 'sign-out':
        if (view.flow !== undefined && signIn !== undefined) report(change(() => signIn.signOut(view.flow?.key ?? '')))
        return
      case 'remove': remove(view.account, view.flow)
    }
  }, [accounts, change, remove, report, signIn, store, test, views])

  /** Store the secrets of an edit, then the settings that name them. */
  const saveEdit = useCallback(async (account: AccountConfig, draft: AccountDraft): Promise<string | undefined> => {
    const main = account.id === MAIN_ACCOUNT
    const proxy = proxyWrite(account, draft.proxy, proxyPasswordRef(provider, account.id))
    const [key] = draft.keys
    const keyRef = account.apiKeyEnv ?? deriveKeyRef(provider)
    for (const [ref, value] of [[keyRef, key], [proxy.fields.proxyPasswordEnv, proxy.password]] as const) {
      if (ref === undefined || value === undefined) continue
      const refused = await operations.storeCredential(ref, value)
      if (refused !== undefined) return refused
    }
    const { proxy: _proxy, proxyPasswordEnv: _password, name: _name, ...others } = account
    const next = { ...others, name: draft.name, ...proxy.fields }
    const ownKey = main && key !== undefined ? keyRef : undefined
    const refused = await store(accounts.map(entry => entry.id === account.id ? next : entry), ownKey)
    if (refused !== undefined || proxy.obsolete === undefined || !isPageRef(provider, proxy.obsolete)) return refused
    return await operations.removeCredential(proxy.obsolete)
  }, [accounts, operations, provider, store])

  /** Store new keys with the accounts that use them; refused settings take the stored keys back. */
  const saveNew = useCallback(async (draft: AccountDraft): Promise<string | undefined> => {
    const added = newKeyAccounts(provider, accounts, draft.keys.length)
    const stored: string[] = []
    const undo = async (message: string): Promise<string> => {
      for (const ref of stored) await operations.removeCredential(ref)
      return message
    }
    const entries: AccountConfig[] = []
    for (const [index, { id: account, ref }] of added.entries()) {
      const proxy = proxyWrite({}, draft.proxy, proxyPasswordRef(provider, account))
      const secrets = [[ref, draft.keys[index]], [proxy.fields.proxyPasswordEnv, proxy.password]] as const
      for (const [name, value] of secrets) {
        if (name === undefined || value === undefined) continue
        const refused = await operations.storeCredential(name, value)
        if (refused !== undefined) return await undo(refused)
        stored.push(name)
      }
      const name = draft.name === '' || added.length === 1 ? draft.name : `${draft.name} ${String(index + 1)}`
      entries.push({ id: account, name, apiKeyEnv: ref, ...proxy.fields })
    }
    const refused = await store([...accounts, ...entries])
    return refused === undefined ? undefined : await undo(refused)
  }, [accounts, operations, provider, store])

  const edited = editing?.kind === 'edit' ? views.find(view => view.account.id === editing.id) : undefined
  const save = useCallback(async (draft: AccountDraft): Promise<string | undefined> => {
    const message = await change(() => edited === undefined ? saveNew(draft) : saveEdit(edited.account, draft))
    if (message === undefined) setEditing(undefined)
    return message
  }, [change, edited, saveEdit, saveNew])
  const closeDialog = useCallback((): void => { setEditing(undefined) }, [])
  const openAdd = useCallback((): void => { setEditing({ kind: 'add' }) }, [])
  const addSignIn = useCallback((): void => {
    const account = newSignInId(accounts)
    report(change(async () => {
      const refused = await store([...accounts, { id: account }])
      if (refused !== undefined || signIn === undefined) return refused
      await signIn.load()
      const methods = ownFlow?.methods.filter(method => method.id !== 'api-key') ?? []
      const [only] = methods
      const key = flowKeyOf(provider, account)
      const listed = signIn.store.getSnapshot().flows.some(flow => flow.key === key)
      // Several methods are a choice, which the new row offers.
      if (only !== undefined && methods.length === 1 && listed) void signIn.begin(key, only.id)
      return undefined
    }))
  }, [accounts, change, ownFlow, provider, report, signIn, store])
  const setRouting = useCallback((next: AccountRouting): void => {
    report(change(() => write(profile => ({ ...profile, accountRouting: next }))))
  }, [change, report, write])

  const dialog = ((): AccountDialogTarget | undefined => {
    if (editing === undefined) return undefined
    if (editing.kind === 'add') return { title: t('accountAddTitle'), name: '', proxy: undefined, proxyPasswordSaved: false, key: 'new' }
    if (edited === undefined) return undefined
    return {
      title: edited.title,
      name: edited.account.name ?? '',
      proxy: edited.account.proxy,
      proxyPasswordSaved: edited.account.proxyPasswordEnv !== undefined,
      key: edited.signsIn ? 'none' : 'saved',
      ...edited.masked === undefined ? {} : { masked: edited.masked },
    }
  })()
  const list = props.listed || accounts.length > 1
  // A second credential helps only once the first one is there.
  const extendable = list || own.configured === true || ownFlow?.signedIn === true
  const actions = extendable && (
    <div className={css.accountActions} {...!list && { 'data-own': true }}>
      {own.takesKey && (
        <Button size="sm" icon={<IconPlusOutlineRegular size={12} />} disabled={disabled} onClick={openAdd}>{t('accountAddTitle')}</Button>
      )}
      {ownFlow !== undefined && (
        <Button size="sm" icon={<IconPlusOutlineRegular size={12} />} disabled={disabled} onClick={addSignIn}>{t('accountAddSignIn')}</Button>
      )}
      {failure !== undefined && <p role="alert" className={styles['error']}>{failure}</p>}
    </div>
  )
  return (
    <>
      {list
        ? (
          <div className={css.accounts} data-page-row role="group" aria-label={t('accounts')}>
            <div className={css.accountsHead}>
              <span className={css.accountText}>
                <span className={styles['fieldLabel']}>{t('accounts')}</span>
                {accounts.length > 1 && <span className={styles['advancedHint']}>{t(ROUTING_HINTS[routing])}</span>}
              </span>
              {accounts.length > 1 && (
                <SegmentedControl
                  id={id}
                  kind="radio"
                  label={t('accountRouting')}
                  value={routing}
                  disabled={disabled}
                  options={[
                    { value: 'in-order', label: t('accountInOrder') },
                    { value: 'rotate', label: t('accountRotate') },
                  ]}
                  onChange={setRouting}
                />
              )}
            </div>
            <ul className={css.accountRows}>
              {views.map((view, index) => (
                <AccountRow
                  key={view.account.id}
                  view={{ ...view, first: index === firstReady }}
                  routing={routing}
                  position={index}
                  count={views.length}
                  lastOn={on.length === 1 && view.account.disabled !== true}
                  removable={removeAccount(accounts, view.account.id) !== undefined}
                  tested={tests[view.account.id]}
                  signIn={signIn}
                  disabled={disabled}
                  t={t}
                  onToggle={toggle}
                  onAction={act}
                />
              ))}
            </ul>
            {actions}
          </div>
        )
        : (
          <>
            {props.children}
            {actions}
          </>
        )}
      {dialog !== undefined && <AccountDialog key={edited?.account.id ?? 'add'} target={dialog} t={t} onClose={closeDialog} onSave={save} />}
    </>
  )
}
