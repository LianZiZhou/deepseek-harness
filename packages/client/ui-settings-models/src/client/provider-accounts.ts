/**
 * The accounts of one provider as its page edits them: the stored list, the changes that keep it valid, and the
 * credential references the page names. The provider's own credential is the account `main`.
 */

import type { CredentialInfo, LlmAccountStatus } from '@deepseek-ai/dsh-api-remotes/client'
import { deriveKeyRef } from './key-ref.ts'
import { proxyTakesPassword, splitProxyAddress } from './proxy-address.ts'
import type { ProxyDraft } from './proxy-address.ts'

/** Account id of the provider's own credential. */
export const MAIN_ACCOUNT = 'main'

/** One stored account; its fields follow the provider configuration's `accounts` entries. */
export interface AccountConfig {
  readonly id: string
  readonly name?: string
  /** Credential reference of its key; an account other than `main` without one signs in. */
  readonly apiKeyEnv?: string
  readonly proxy?: string
  readonly proxyPasswordEnv?: string
  readonly disabled?: boolean
}

/** One provider profile, or the user's layer of it. */
export type Profile = Record<string, unknown>

/** Computes a profile from the current one; it must not mutate its argument. */
export type ProfileChange = (profile: Profile) => Profile

/** What an account can do now. */
export type AccountState =
  | { readonly kind: 'off' }
  /** Its key is not stored, or nobody signed in. */
  | { readonly kind: 'missing' }
  | { readonly kind: 'resting'; readonly until: number; readonly code: string | undefined; readonly message: string | undefined }
  | { readonly kind: 'ready' }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key]
  return typeof value === 'string' && value !== '' ? value : undefined
}

/**
 * The entries a profile lists.
 * @param profile - the profile, or a layer of it.
 * @returns its entries in order; empty when it lists none.
 */
export function listedAccounts(profile: unknown): readonly AccountConfig[] {
  const listed = isRecord(profile) ? profile['accounts'] : undefined
  return Array.isArray(listed) ? listed.filter((entry): entry is AccountConfig => isRecord(entry) && typeof entry['id'] === 'string') : []
}

/**
 * Every account of a profile, in the order requests try them.
 * @param profile - the resolved profile.
 * @returns the listed accounts with the provider's own credential; it comes first unless the profile places it.
 */
export function accountsOf(profile: unknown): readonly AccountConfig[] {
  const listed = listedAccounts(profile)
  const own = isRecord(profile) ? text(profile, 'apiKeyEnv') : undefined
  const withKey = (account: AccountConfig): AccountConfig => own === undefined ? account : { ...account, apiKeyEnv: own }
  return listed.some(account => account.id === MAIN_ACCOUNT)
    ? listed.map(account => account.id === MAIN_ACCOUNT ? withKey(account) : account)
    : [withKey({ id: MAIN_ACCOUNT }), ...listed]
}

/** Whether an entry only repeats what an unlisted `main` already means. */
function isPlainMain(account: AccountConfig): boolean {
  return Object.keys(account).every(key => key === 'id' || key === 'apiKeyEnv') && account.id === MAIN_ACCOUNT
}

/**
 * Store a new account list.
 * @param accounts - every account in order, as {@link accountsOf} returned them.
 * @param inherited - whether a lower settings layer lists accounts, which an absent list would bring back.
 * @returns the change that writes the shortest list with this meaning.
 */
export function withAccounts(accounts: readonly AccountConfig[], inherited: boolean): ProfileChange {
  const [first, ...rest] = accounts
  const listed = first !== undefined && isPlainMain(first) && (rest.length > 0 || !inherited) ? rest : accounts
  const stored = listed.map(({ id, name, apiKeyEnv, proxy, proxyPasswordEnv, disabled }) => ({
    id,
    ...name === undefined || name === '' ? {} : { name },
    ...apiKeyEnv === undefined || id === MAIN_ACCOUNT ? {} : { apiKeyEnv },
    ...proxy === undefined || proxy === '' ? {} : { proxy },
    ...proxyPasswordEnv === undefined ? {} : { proxyPasswordEnv },
    ...disabled === true ? { disabled } : {},
  }))
  return (profile) => {
    const { accounts: _replaced, ...others } = profile
    return stored.length === 0 ? others : { ...others, accounts: stored }
  }
}

/** A key account that a user is adding. */
export interface NewAccount {
  readonly id: string
  readonly ref: string
}

/**
 * Name the next key accounts of a provider.
 * @param provider - provider route key.
 * @param accounts - its current accounts.
 * @param count - how many keys are added.
 * @returns unused ids with unused credential references.
 */
export function newKeyAccounts(provider: string, accounts: readonly AccountConfig[], count: number): readonly NewAccount[] {
  const ids = new Set(accounts.map(account => account.id))
  const refs = new Set(accounts.map(account => account.apiKeyEnv))
  const added: NewAccount[] = []
  for (let number = 2; added.length < count; number += 1) {
    const candidate = { id: `key-${String(number)}`, ref: `${deriveKeyRef(provider)}_${String(number)}` }
    if (!ids.has(candidate.id) && !refs.has(candidate.ref)) added.push(candidate)
  }
  return added
}

/**
 * Name the next account that signs in.
 * @param accounts - the provider's current accounts.
 * @returns an unused id.
 */
export function newSignInId(accounts: readonly AccountConfig[]): string {
  const ids = new Set(accounts.map(account => account.id))
  let number = 2
  while (ids.has(`account-${String(number)}`)) number += 1
  return `account-${String(number)}`
}

/**
 * The credential reference that holds the password of a proxy.
 * @param provider - provider route key.
 * @param account - the account that has the proxy; omission names the provider's own.
 * @returns a reference such as `OPENAI_PROXY_PASSWORD`.
 */
export function proxyPasswordRef(provider: string, account?: string): string {
  const base = `${deriveKeyRef(provider).slice(0, -'_API_KEY'.length)}_PROXY_PASSWORD`
  return account === undefined ? base : `${base}_${account.toUpperCase().replaceAll('-', '_')}`
}

/**
 * Whether this page named a credential reference, so that it may delete the stored value with its account.
 * @param provider - provider route key.
 * @param ref - the reference.
 * @returns whether it follows the page's naming.
 */
export function isPageRef(provider: string, ref: string): boolean {
  const key = deriveKeyRef(provider)
  return ref === key || (ref.startsWith(`${key}_`) && /^\d+$/.test(ref.slice(key.length + 1))) || ref.startsWith(proxyPasswordRef(provider))
}

/** The proxy fields of a provider or account. */
export type ProxyConfig = Pick<AccountConfig, 'proxy' | 'proxyPasswordEnv'>

/** The settings and credential changes that store one drafted proxy. */
export interface ProxyWrite {
  /** The new fields; an absent one is removed. */
  readonly fields: ProxyConfig
  /** A password to store under `fields.proxyPasswordEnv`. */
  readonly password?: string
  /** A stored password that nothing uses afterwards. */
  readonly obsolete?: string
}

/**
 * Plan how a drafted proxy is stored.
 * @param previous - the stored fields.
 * @param draft - the drafted address and password.
 * @param ref - the reference to use when a password is stored for the first time.
 * @returns the fields to write with the credential changes that belong to them.
 */
export function proxyWrite(previous: ProxyConfig, draft: ProxyDraft, ref: string): ProxyWrite {
  const { address, password: pasted } = splitProxyAddress(draft.address ?? '')
  const fields = address === '' ? {} : { proxy: address }
  if (!proxyTakesPassword(address)) {
    return { fields, ...previous.proxyPasswordEnv === undefined ? {} : { obsolete: previous.proxyPasswordEnv } }
  }
  const password = draft.password ?? pasted
  const passwordRef = previous.proxyPasswordEnv ?? (password === undefined ? undefined : ref)
  return {
    fields: { ...fields, ...passwordRef === undefined ? {} : { proxyPasswordEnv: passwordRef } },
    ...password === undefined ? {} : { password },
  }
}

/** The outcome of taking one account away. */
export interface AccountRemoval {
  /** The remaining accounts in order. */
  readonly accounts: readonly AccountConfig[]
  /** The provider's own key reference afterwards, when removing `main` promotes another key. */
  readonly ownKey?: string
}

/**
 * Take one account away. Another key takes the place of a removed `main`, which every provider must have.
 * @param accounts - the current accounts.
 * @param id - the account to remove.
 * @returns the remaining accounts, or `undefined` when no key can replace `main`.
 */
export function removeAccount(accounts: readonly AccountConfig[], id: string): AccountRemoval | undefined {
  const remaining = accounts.filter(account => account.id !== id)
  if (id !== MAIN_ACCOUNT) return { accounts: remaining }
  const next = remaining.find(account => account.apiKeyEnv !== undefined)
  if (next?.apiKeyEnv === undefined) return undefined
  return { accounts: remaining.map(account => account === next ? { ...account, id: MAIN_ACCOUNT } : account), ownKey: next.apiKeyEnv }
}

/**
 * Move one account.
 * @param accounts - the current accounts.
 * @param id - the account to move.
 * @param to - its new position.
 * @returns the reordered accounts.
 */
export function moveAccount(accounts: readonly AccountConfig[], id: string, to: number): readonly AccountConfig[] {
  const moved = accounts.filter(account => account.id === id)
  const others = accounts.filter(account => account.id !== id)
  return [...others.slice(0, to), ...moved, ...others.slice(to)]
}

/**
 * What an account can do now.
 * @param account - the account.
 * @param configured - whether its credential is stored; `undefined` while that is unknown.
 * @param status - what the running process knows about it.
 * @returns its state.
 */
export function accountState(account: AccountConfig, configured: boolean | undefined, status: LlmAccountStatus | undefined): AccountState {
  if (account.disabled === true) return { kind: 'off' }
  if (configured === false) return { kind: 'missing' }
  if (status?.restingUntil !== undefined && status.restingUntil > Date.now()) {
    return { kind: 'resting', until: status.restingUntil, code: status.failure?.code, message: status.failure?.message }
  }
  return { kind: 'ready' }
}

/**
 * Every credential reference that a profile's accounts and proxies name.
 * @param profile - the resolved profile.
 * @returns the references, without the provider's own key.
 */
export function accountRefs(profile: unknown): readonly string[] {
  const own = isRecord(profile) ? [text(profile, 'proxyPasswordEnv')] : []
  return [...own, ...listedAccounts(profile).flatMap(account => [account.apiKeyEnv, account.proxyPasswordEnv])]
    .filter((ref): ref is string => typeof ref === 'string')
}

/**
 * Read several keys from pasted text.
 * @param pasted - clipboard text.
 * @returns the distinct keys, one per line, without the name an `.env` line gives them.
 */
export function pastedKeys(pasted: string): readonly string[] {
  return [...new Set(pasted.split(/\r?\n/)
    .map(line => line.trim().replace(/^(?:export\s+)?[A-Z][A-Z0-9_]*=/, '').replace(/^(["'])(.*)\1$/, '$2').trim())
    .filter(line => line !== ''))]
}

/** Credential states by reference. */
export type CredentialStates = Readonly<Record<string, CredentialInfo>>
