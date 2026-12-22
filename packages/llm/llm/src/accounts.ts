/**
 * Several accounts of one provider: configuration fields, the order requests try them in, and takeover.
 *
 * An account is one API key or one stored sign-in, optionally with a network proxy of its own. The provider's own
 * credential is the account named {@link MAIN_ACCOUNT}, so a provider without an `accounts` list has exactly one.
 * Adapters embed {@link PROVIDER_ACCOUNT_FIELDS} in their provider configuration and dispatch each request through
 * {@link streamAcrossAccounts}. Which account is resting is process memory: a restart tries every account again.
 *
 * @module @deepseek-ai/dsh-llm/accounts
 */

import z from '@deepseek-ai/schemastery'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { HarnessError } from './error.ts'
import type { BuiltinLlmFailureCode } from './error.ts'
import { normalizeLlmFailure } from './adapter-failure.ts'
import type { LlmAccountStatus, LlmFailure, StreamChunk } from './types.ts'

/** Account id of the provider's own credential. */
export const MAIN_ACCOUNT = 'main'

const DEFAULT_ACCOUNT_REST_MS = 300_000
const DEFAULT_ACCOUNT_STICKY_MS = 300_000

/** Network proxy of one provider or account. */
export interface ProviderProxyConfig {
  /**
   * `direct`, `host:port`, or an `http`, `https`, or `socks5` URL that may carry a user name. Omission follows the
   * provider for an account, and the process-wide proxy settings for a provider. A configured proxy also applies to
   * hosts that the process-wide bypass list names.
   */
  proxy?: string
  /** Credential reference of the password that accompanies the user name in {@link proxy}. */
  proxyPasswordEnv?: string
}

/** One account of a provider. */
export interface ProviderAccountConfig extends ProviderProxyConfig {
  /** Lowercase hyphenated id, unique within the provider; `main` places the provider's own credential in the order. */
  id: string
  /** Name shown by configuration surfaces. */
  name?: string
  /** Credential reference of this account's API key. Omission uses the sign-in stored for the account. */
  apiKeyEnv?: string
  /** Keeps the account configured without sending requests with it. */
  disabled?: boolean
}

/** How a request picks an account: the first available one, or the next one for each new conversation. */
export type AccountRouting = 'in-order' | 'rotate'

/** The account and proxy fields of one provider's configuration. */
export interface ProviderAccountsConfig extends ProviderProxyConfig {
  /** Accounts in the order requests try them. The provider's own credential comes first unless `main` is listed. */
  accounts?: ProviderAccountConfig[]
  /** How a request picks an account (default `in-order`). */
  accountRouting?: AccountRouting
  /** How long an account is passed over after a failure that names no retry delay, in milliseconds (default 300000). */
  accountRestMs?: number
  /**
   * How long a conversation stays with the account that last answered it, in milliseconds (default 300000), because
   * another account cannot read the prompt cache of the first. Zero picks an account for every request.
   */
  accountStickyMs?: number
}

/** A resolved proxy: an address the transport accepts and the reference of its password. */
export interface ResolvedProxy {
  readonly address: string
  readonly passwordEnv?: string
}

/** One enabled or disabled account with its effective proxy. */
export interface ResolvedProviderAccount {
  readonly id: string
  /** Name shown by configuration surfaces. */
  readonly name?: string
  /** The account's credential reference; absent for a stored sign-in. */
  readonly apiKeyEnv?: string
  /** The account's own proxy, else the provider's; absent follows the process-wide settings. */
  readonly proxy?: ResolvedProxy
  readonly disabled: boolean
}

/** Validated accounts of one provider, in configured order; never empty. */
export interface ResolvedProviderAccounts {
  readonly accounts: readonly ResolvedProviderAccount[]
  readonly routing: AccountRouting
  readonly restMs: number
  readonly stickyMs: number
}

const proxyFields = {
  proxy: z.string(),
  proxyPasswordEnv: z.string().role('credential-ref'),
}

const accountSchema: z<ProviderAccountConfig> = z.object({
  id: z.string().pattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).required(),
  name: z.string(),
  apiKeyEnv: z.string().role('credential-ref'),
  ...proxyFields,
  disabled: z.boolean(),
})

/** Schemas of the {@link ProviderAccountsConfig} fields, spread into a provider's configuration schema. */
export const PROVIDER_ACCOUNT_FIELDS = {
  ...proxyFields,
  accounts: z.array(accountSchema),
  accountRouting: z.union([z.const('in-order'), z.const('rotate')]).default('in-order'),
  accountRestMs: z.number().step(1).min(1).max(MAX_TIMER_DELAY_MS).default(DEFAULT_ACCOUNT_REST_MS),
  accountStickyMs: z.number().step(1).min(0).max(MAX_TIMER_DELAY_MS).default(DEFAULT_ACCOUNT_STICKY_MS),
}

/**
 * Why a proxy address cannot be used: text that names no host, an unsupported scheme, or a password in the address.
 * `proxyAddressIssue` of `dsh-http-proxy` is the check for the connections that package opens.
 * @param address - the configured address.
 * @returns the issue, or `undefined` for a usable address.
 */
export type ProxyAddressCheck = (address: string) => 'invalid' | 'scheme' | 'password' | undefined

const PROXY_DEFECTS: Record<NonNullable<ReturnType<ProxyAddressCheck>>, string> = {
  invalid: 'is not a proxy address; use "direct", host:port, or a URL such as http://127.0.0.1:7890',
  scheme: 'must use http, https, or socks5',
  password: 'must not contain a password; store it as a credential and name that credential in proxyPasswordEnv',
}

/**
 * Validate one proxy setting.
 * @param config - the fields to read.
 * @param path - diagnostic path of the object that holds them.
 * @param addressIssue - checks the address.
 * @returns the proxy, or `undefined` when none is configured.
 * @throws Error when the address is unusable or a password has no address.
 */
export function resolveProviderProxy(
  config: ProviderProxyConfig,
  path: string,
  addressIssue: ProxyAddressCheck,
): ResolvedProxy | undefined {
  if (config.proxy === undefined || config.proxy === '') {
    if (config.proxyPasswordEnv === undefined) return undefined
    throw /* plain-error: plugin load-time config validation fails loud without a machine code. */ new Error(`${path}.proxyPasswordEnv needs a proxy`)
  }
  const issue = addressIssue(config.proxy)
  // The address is not quoted because a refused one can contain a password.
  if (issue !== undefined) {
    throw /* plain-error: plugin load-time config validation fails loud without a machine code. */ new Error(`${path}.proxy ${PROXY_DEFECTS[issue]}`)
  }
  return { address: config.proxy, ...config.proxyPasswordEnv === undefined ? {} : { passwordEnv: config.proxyPasswordEnv } }
}

/**
 * Validate and default one provider's accounts.
 * @param config - the provider's account fields and its own credential reference.
 * @param path - diagnostic path naming the provider configuration.
 * @param addressIssue - checks each proxy address.
 * @returns every account in the order requests try them.
 * @throws Error for a duplicate account, an unusable proxy, or a credential reference on the `main` entry.
 */
export function resolveProviderAccounts(
  config: ProviderAccountsConfig & { apiKeyEnv?: string },
  path: string,
  addressIssue: ProxyAddressCheck,
): ResolvedProviderAccounts {
  const shared = resolveProviderProxy(config, path, addressIssue)
  const listed = config.accounts ?? []
  const seen = new Set<string>()
  const accounts: ResolvedProviderAccount[] = listed.map((account) => {
    const own = `${path}.accounts "${account.id}"`
    if (seen.has(account.id)) {
      throw /* plain-error: plugin load-time config validation fails loud without a machine code. */ new Error(`${own} is listed twice`)
    }
    seen.add(account.id)
    const main = account.id === MAIN_ACCOUNT
    if (main && account.apiKeyEnv !== undefined) {
      throw /* plain-error: plugin load-time config validation fails loud without a machine code. */ new Error(
        `${own} is the provider's own credential; set apiKeyEnv on the provider instead`,
      )
    }
    const apiKeyEnv = main ? config.apiKeyEnv : account.apiKeyEnv
    const proxy = resolveProviderProxy(account, own, addressIssue) ?? shared
    return {
      id: account.id,
      ...account.name === undefined ? {} : { name: account.name },
      ...apiKeyEnv === undefined ? {} : { apiKeyEnv },
      ...proxy === undefined ? {} : { proxy },
      disabled: account.disabled ?? false,
    }
  })
  if (!seen.has(MAIN_ACCOUNT)) {
    accounts.unshift({
      id: MAIN_ACCOUNT,
      ...config.apiKeyEnv === undefined ? {} : { apiKeyEnv: config.apiKeyEnv },
      ...shared === undefined ? {} : { proxy: shared },
      disabled: false,
    })
  }
  return {
    accounts,
    routing: config.accountRouting ?? 'in-order',
    restMs: config.accountRestMs ?? DEFAULT_ACCOUNT_REST_MS,
    stickyMs: config.accountStickyMs ?? DEFAULT_ACCOUNT_STICKY_MS,
  }
}

/** Failures that another account of the same provider can avoid. */
const ACCOUNT_FAILURES: ReadonlySet<string> = new Set<BuiltinLlmFailureCode>([
  'ACCOUNT_QUOTA', 'ACCOUNT_SIGN_IN_REQUIRED', 'ACCOUNT_TOKEN_INVALID', 'AUTH', 'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL',
  'QUOTA', 'RATE_LIMIT',
])

/** Failures of the connection, which only an account with a different proxy can avoid. */
const CONNECTION_FAILURES: ReadonlySet<string> = new Set<BuiltinLlmFailureCode>(['TIMEOUT', 'TRANSPORT'])

/** Whether two accounts reach the provider the same way. */
function sameProxy(left: ResolvedProviderAccount, right: ResolvedProviderAccount): boolean {
  return left.proxy?.address === right.proxy?.address && left.proxy?.passwordEnv === right.proxy?.passwordEnv
}

/** Whether `next` may answer a request on which `account` failed. */
function avoids(failure: LlmFailure, account: ResolvedProviderAccount, next: ResolvedProviderAccount): boolean {
  return ACCOUNT_FAILURES.has(failure.code) || (CONNECTION_FAILURES.has(failure.code) && !sameProxy(account, next))
}

/** What the process remembers about one account. */
interface AccountState {
  /** The credential and proxy these facts were observed with; facts of another pair are discarded. */
  readonly identity: string
  restingUntil?: number
  failure?: LlmFailure
  lastAnsweredAt?: number
}

/** The account that last answered one conversation. */
interface Affinity {
  readonly account: string
  readonly at: number
}

/** What decides whether an account's requests succeed. */
function identityOf(account: ResolvedProviderAccount): string {
  return JSON.stringify([account.apiKeyEnv, account.proxy?.address, account.proxy?.passwordEnv])
}

/** Remembers, for one adapter, which accounts are resting and which account serves each conversation. */
export class ProviderAccountPool {
  private readonly states = new Map<string, Map<string, AccountState>>()
  private readonly affinities = new Map<string, Map<string, Affinity>>()
  private readonly lastStarted = new Map<string, string>()

  /**
   * @param changed - called with the provider after an account starts or stops resting, or first answers.
   */
  constructor(private readonly changed: (provider: string) => void = () => {}) {}

  /**
   * The accounts one request tries, in order: the account that serves the conversation, then the available ones, then
   * the resting ones by the time their rest ends.
   * @param provider - provider route.
   * @param config - the provider's accounts.
   * @param conversation - Session id of the request, when it has one.
   * @returns every enabled account; empty when all are disabled.
   */
  order(provider: string, config: ResolvedProviderAccounts, conversation?: string): readonly ResolvedProviderAccount[] {
    const enabled = config.accounts.filter(account => !account.disabled)
    if (enabled.length < 2) return enabled
    const now = Date.now()
    const ends = new Map(enabled.map(account => [account, this.restEnd(provider, account, now)]))
    const endOf = (account: ResolvedProviderAccount): number => ends.get(account) ?? 0
    const ready = enabled.filter(account => endOf(account) === 0)
    const resting = enabled.filter(account => endOf(account) > 0).sort((left, right) => endOf(left) - endOf(right))
    const affinity = conversation === undefined ? undefined : this.affinities.get(provider)?.get(conversation)
    const kept = affinity === undefined || now - affinity.at >= config.stickyMs
      ? undefined
      : ready.find(account => account.id === affinity.account)
    if (kept !== undefined) return [kept, ...ready.filter(account => account !== kept), ...resting]
    if (config.routing === 'in-order' || ready.length < 2) return [...ready, ...resting]
    const last = enabled.findIndex(account => account.id === this.lastStarted.get(provider))
    const next = ready.findIndex(account => enabled.indexOf(account) > last)
    const start = Math.max(next, 0)
    const first = ready[start]
    if (first !== undefined) this.lastStarted.set(provider, first.id)
    return [...ready.slice(start), ...ready.slice(0, start), ...resting]
  }

  /**
   * Pass over an account after a failure. A missing credential is not remembered, because storing one fixes it.
   * @param provider - provider route.
   * @param account - the account that failed.
   * @param failure - why the request failed.
   * @param restMs - rest when the failure names no retry delay.
   * @returns the time the account becomes available again.
   */
  rest(provider: string, account: ResolvedProviderAccount, failure: LlmFailure, restMs: number): number {
    if (failure.code === ('MISSING_CREDENTIAL' satisfies BuiltinLlmFailureCode)) return Number.POSITIVE_INFINITY
    const restingUntil = Date.now() + (failure.providerRetryAfterMs ?? restMs)
    const state = this.state(provider, account)
    state.restingUntil = restingUntil
    state.failure = failure
    this.changed(provider)
    return restingUntil
  }

  /**
   * Record that an account answered.
   * @param provider - provider route.
   * @param account - the account that answered.
   * @param stickyMs - how long the conversation stays with the account.
   * @param conversation - Session id of the request, when it has one.
   */
  answered(provider: string, account: ResolvedProviderAccount, stickyMs: number, conversation?: string): void {
    const now = Date.now()
    const state = this.state(provider, account)
    const visible = state.restingUntil !== undefined || state.lastAnsweredAt === undefined
    delete state.restingUntil
    delete state.failure
    state.lastAnsweredAt = now
    if (conversation !== undefined) {
      const conversations = this.affinities.get(provider) ?? new Map<string, Affinity>()
      this.affinities.set(provider, conversations)
      for (const [id, affinity] of conversations) if (now - affinity.at >= stickyMs) conversations.delete(id)
      if (stickyMs > 0) conversations.set(conversation, { account: account.id, at: now })
    }
    if (visible) this.changed(provider)
  }

  /**
   * Try a resting account again, because its credential changed.
   * @param provider - provider route.
   * @param account - account id.
   */
  wake(provider: string, account: string): void {
    const state = this.states.get(provider)?.get(account)
    if (state?.restingUntil === undefined) return
    delete state.restingUntil
    delete state.failure
    this.changed(provider)
  }

  /**
   * What the process knows about a provider's accounts.
   * @param provider - provider route.
   * @param config - the provider's accounts.
   * @returns one entry per configured account, in order.
   */
  statuses(provider: string, config: ResolvedProviderAccounts): LlmAccountStatus[] {
    const now = Date.now()
    return config.accounts.map((account) => {
      const state = this.known(provider, account)
      const restingUntil = this.restEnd(provider, account, now)
      const failure = restingUntil === 0 ? undefined : state?.failure
      return {
        provider,
        account: account.id,
        ...restingUntil === 0 ? {} : { restingUntil },
        ...failure === undefined ? {} : { failure: { code: failure.code, message: failure.message } },
        ...state?.lastAnsweredAt === undefined ? {} : { lastAnsweredAt: state.lastAnsweredAt },
      }
    })
  }

  /** End of the account's rest, or zero when it is available. */
  private restEnd(provider: string, account: ResolvedProviderAccount, now: number): number {
    const until = this.known(provider, account)?.restingUntil ?? 0
    return until > now ? until : 0
  }

  /** The facts observed with the account's current credential and proxy. */
  private known(provider: string, account: ResolvedProviderAccount): AccountState | undefined {
    const state = this.states.get(provider)?.get(account.id)
    return state?.identity === identityOf(account) ? state : undefined
  }

  private state(provider: string, account: ResolvedProviderAccount): AccountState {
    const accounts = this.states.get(provider) ?? new Map<string, AccountState>()
    this.states.set(provider, accounts)
    const state = this.known(provider, account) ?? { identity: identityOf(account) }
    accounts.set(account.id, state)
    return state
  }
}

/** One request to dispatch across a provider's accounts. */
export interface AccountDispatch {
  readonly pool: ProviderAccountPool
  readonly provider: string
  readonly accounts: ResolvedProviderAccounts
  /** Session id of the request, when it has one. */
  readonly conversation?: string
  /** Caller cancellation; an aborted request never moves to another account. */
  readonly signal?: AbortSignal
  /**
   * Send the request with one account. Called again for the next account while no content has arrived.
   * @param account - the account to use.
   * @returns the provider's chunks; it may throw as any adapter stream may.
   */
  attempt(account: ResolvedProviderAccount): AsyncIterable<StreamChunk>
}

/** Why an attempt produced nothing: the failure, and how to deliver it when no account is left. */
interface FailedAttempt {
  readonly failure: LlmFailure
  readonly deliver: { readonly thrown: unknown } | { readonly chunks: readonly StreamChunk[] }
}

/**
 * Stream one request, moving to the next account when an account is refused before any content arrives. When every
 * account fails, the request fails as the account that becomes available first did, so retry policy can wait for it.
 * @param dispatch - the accounts and the per-account request.
 * @returns the chunks of the account that answered.
 * @throws HarnessError `MISSING_CREDENTIAL` when every account is disabled, and whatever the reported attempt threw.
 */
export async function* streamAcrossAccounts(dispatch: AccountDispatch): AsyncGenerator<StreamChunk> {
  const { pool, provider, accounts, conversation } = dispatch
  const order = pool.order(provider, accounts, conversation)
  const [first, ...remaining] = order
  if (first === undefined) {
    throw new HarnessError(`every account of provider "${provider}" is turned off`, 'MISSING_CREDENTIAL' satisfies BuiltinLlmFailureCode)
  }
  if (remaining.length === 0) {
    yield* dispatch.attempt(first)
    return
  }
  let reported: { readonly until: number; readonly attempt: FailedAttempt } | undefined
  let account: ResolvedProviderAccount | undefined = first
  while (account !== undefined) {
    const failed = yield* firstContent(dispatch, account)
    if (failed === undefined) return
    const { failure } = failed
    if (dispatch.signal?.aborted === true || !(ACCOUNT_FAILURES.has(failure.code) || CONNECTION_FAILURES.has(failure.code))) {
      yield* deliver(failed)
      return
    }
    const current: ResolvedProviderAccount = account
    const next = remaining.findIndex(candidate => avoids(failure, current, candidate))
    // A connection failure that no remaining account avoids is the route's, so the account does not rest for it.
    const until = next < 0 && CONNECTION_FAILURES.has(failure.code)
      ? Date.now()
      : pool.rest(provider, account, failure, accounts.restMs)
    if (reported === undefined || until < reported.until) reported = { until, attempt: failed }
    account = next < 0 ? undefined : remaining.splice(next, 1)[0]
  }
  if (reported !== undefined) yield* deliver(reported.attempt)
}

/** Stream one attempt, or return its failure when it fails before any content. */
async function* firstContent(
  dispatch: AccountDispatch,
  account: ResolvedProviderAccount,
): AsyncGenerator<StreamChunk, FailedAttempt | undefined> {
  const held: StreamChunk[] = []
  let started = false
  const iterator = dispatch.attempt(account)[Symbol.asyncIterator]()
  let open = true
  try {
    while (true) {
      let result: IteratorResult<StreamChunk>
      try {
        result = await iterator.next()
      } catch (error) {
        open = false
        if (started) throw error
        return { failure: normalizeLlmFailure(error), deliver: { thrown: error } }
      }
      if (result.done === true) {
        open = false
        // A stream that ends without a finish chunk is reported by the consumer.
        if (!started) yield* held
        return undefined
      }
      const chunk = result.value
      if (!started) {
        held.push(chunk)
        if (chunk.type === 'usage') continue
        if (chunk.type === 'finish' && chunk.reason.kind === 'error') {
          return { failure: chunk.reason.failure, deliver: { chunks: held } }
        }
        started = true
        if (chunk.type !== 'finish' || chunk.reason.kind !== 'aborted') {
          dispatch.pool.answered(dispatch.provider, account, dispatch.accounts.stickyMs, dispatch.conversation)
        }
        yield* held
        continue
      }
      yield chunk
    }
  } finally {
    if (open) await iterator.return?.()
  }
}

/** Raise or replay a recorded failure exactly as the adapter produced it. */
async function* deliver(failed: FailedAttempt): AsyncGenerator<StreamChunk> {
  if ('thrown' in failed.deliver) throw failed.deliver.thrown
  yield* failed.deliver.chunks
}
