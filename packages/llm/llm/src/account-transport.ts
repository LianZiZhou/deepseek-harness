/**
 * Connections of provider accounts that name a proxy, and the request that tests one.
 * @module @deepseek-ai/dsh-llm/account-transport
 */

import type { ProxyAddressCheck, ResolvedProviderAccount, ResolvedProxy } from './accounts.ts'
import { errorChain, HarnessError } from './error.ts'
import type { BuiltinLlmFailureCode } from './error.ts'
import type { LlmConnectionTestResult, LlmEndpointDraft } from './types.ts'

/** One proxy address with the password of its user. */
interface ProxyChoice {
  readonly address: string
  readonly password?: string
}

/** What opens proxies for {@link AccountTransports}, which closes it; `ProxyTransports` of `dsh-http-proxy` is one. */
export interface ProxyConnections {
  /** {@inheritDoc ProxyAddressCheck} */
  readonly addressIssue: ProxyAddressCheck
  /**
   * The proxy URL with its login.
   * @param choice - an address without an issue.
   * @returns the URL, or `undefined` for a direct connection.
   */
  urlOf(choice: ProxyChoice): string | undefined
  /**
   * A `fetch` that sends every request through one proxy.
   * @param choice - an address without an issue.
   * @returns the bound function.
   */
  fetchFor(choice: ProxyChoice): typeof globalThis.fetch
  /** Close every connection once its running request finishes. */
  close(): Promise<void>
}

/** The connection of one account that names a proxy. */
export interface AccountTransport {
  /** Sends each request through the account's proxy, or without any proxy when the account says `direct`. */
  readonly fetch: typeof globalThis.fetch
  /** The proxy URL with its login, for clients that build their own connection; absent for a direct connection. */
  readonly url: string | undefined
}

/** Opens the proxies of one adapter's accounts and keeps their connections until the adapter closes. */
export class AccountTransports {
  /**
   * @param resolveSecret - reads the value of a credential reference; `undefined` when nothing is stored.
   * @param proxies - opens the proxies.
   */
  constructor(
    private readonly resolveSecret: (reference: string) => Promise<string | undefined>,
    private readonly proxies: ProxyConnections,
  ) {}

  /**
   * The connection of one account.
   * @param account - the account and its effective proxy.
   * @returns the connection, or `undefined` when the account follows the process-wide proxy settings.
   * @throws HarnessError `MISSING_CREDENTIAL` when the proxy's password is not stored.
   */
  async open(account: Pick<ResolvedProviderAccount, 'id' | 'proxy'>): Promise<AccountTransport | undefined> {
    if (account.proxy === undefined) return undefined
    const { address, passwordEnv } = account.proxy
    if (passwordEnv === undefined) return this.connect({ address })
    const password = await this.resolveSecret(passwordEnv)
    if (password !== undefined && password !== '') return this.connect({ address, password })
    throw new HarnessError(
      `the proxy password of account "${account.id}" is not stored; store ${passwordEnv} or remove proxyPasswordEnv`,
      'MISSING_CREDENTIAL' satisfies BuiltinLlmFailureCode,
    )
  }

  /**
   * The `fetch` that a provider draft describes. The stored password is used only with the address it was stored for,
   * so a changed address never receives it.
   * @param draft - the proxy fields of the draft.
   * @param stored - the proxy in effect for the account the draft edits.
   * @returns a `fetch` through the draft's proxy, else the stored one, else the process-wide `fetch`.
   * @throws HarnessError `INVALID_CONFIG` for an unusable address and `MISSING_CREDENTIAL` for a password that is not stored.
   */
  async fetchForDraft(draft: Pick<LlmEndpointDraft, 'proxy' | 'proxyPassword'>, stored?: ResolvedProxy): Promise<typeof globalThis.fetch> {
    const address = draft.proxy ?? stored?.address
    if (address === undefined || address === '') return globalThis.fetch
    if (this.proxies.addressIssue(address) !== undefined) {
      throw new HarnessError('the proxy address is not usable', 'INVALID_CONFIG' satisfies BuiltinLlmFailureCode)
    }
    if (draft.proxyPassword !== undefined) return this.connect({ address, password: draft.proxyPassword }).fetch
    const proxy = stored?.address === address ? stored : { address }
    return (await this.open({ id: 'draft', proxy }))?.fetch ?? globalThis.fetch
  }

  /** Close every connection once its running request finishes. */
  close(): Promise<void> {
    return this.proxies.close()
  }

  private connect(choice: ProxyChoice): AccountTransport {
    return { fetch: this.proxies.fetchFor(choice), url: this.proxies.urlOf(choice) }
  }
}

/** Statuses with which an endpoint refuses a credential. */
const REFUSED: ReadonlySet<number> = new Set([401, 403])

/** One connection test, ready to send. */
export interface EndpointProbe {
  readonly url: string
  readonly headers: Headers | Readonly<Record<string, string>>
  /** Whether the headers carry a credential, so a refusal says something about it. */
  readonly authenticated: boolean
  readonly fetch: typeof globalThis.fetch
  /** Longest wait for an answer. */
  readonly timeoutMs: number
  /** Caller cancellation. */
  readonly signal?: AbortSignal
}

/**
 * Reach an endpoint once and discard its answer. Redirects are not followed, so a credential stays on the endpoint.
 * @param probe - the request.
 * @returns whether the endpoint answered, whatever its answer was, and whether it refused the credential.
 * @throws HarnessError `ABORTED` when the caller cancelled.
 */
export async function probeEndpoint(probe: EndpointProbe): Promise<LlmConnectionTestResult> {
  const { url, headers, authenticated, fetch, timeoutMs, signal } = probe
  const deadline = AbortSignal.timeout(timeoutMs)
  const started = performance.now()
  try {
    const response = await fetch(url, {
      headers, redirect: 'manual', signal: signal === undefined ? deadline : AbortSignal.any([signal, deadline]),
    })
    const latencyMs = Math.round(performance.now() - started)
    await response.body?.cancel()
    return {
      reachable: true, latencyMs, status: response.status,
      ...authenticated && REFUSED.has(response.status) ? { credentialRejected: true } : {},
    }
  } catch (error) {
    if (signal?.aborted) {
      throw new HarnessError('the connection test was cancelled', 'ABORTED' satisfies BuiltinLlmFailureCode, { cause: error })
    }
    return {
      reachable: false,
      message: deadline.aborted ? `no answer within ${String(Math.round(timeoutMs / 1000))} s` : errorChain(error),
    }
  }
}
