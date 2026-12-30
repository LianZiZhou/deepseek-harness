/**
 * Transports for callers whose user named a proxy of their own, such as one model provider or one of its accounts.
 * Such a choice replaces the process-wide policy for that caller, including its bypass list.
 * @module @deepseek-ai/dsh-http-proxy/choice
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import type { Dispatcher } from 'undici'

/** The address that connects without any proxy, also where the launch environment names one. */
export const DIRECT_PROXY = 'direct'

/** Accepted address schemes with the scheme the transport is given; undici resolves names at a SOCKS proxy either way. */
const ADDRESS_PROTOCOLS: ReadonlyMap<string, string> = new Map([
  ['http:', 'http:'], ['https:', 'https:'], ['socks5:', 'socks5:'], ['socks5h:', 'socks5:'], ['socks:', 'socks5:'],
])

/**
 * Why a proxy address cannot be used: `invalid` for text that names no host, `scheme` for a scheme other than
 * `http`, `https`, and `socks5`, and `password` for an address that carries a password.
 */
export type ProxyAddressIssue = 'invalid' | 'scheme' | 'password'

/** One caller's proxy. */
export interface ProxyChoice {
  /** {@link DIRECT_PROXY}, or an address that {@link proxyAddressIssue} accepts. */
  readonly address: string
  /** Password that accompanies the address's user name. */
  readonly password?: string
}

/** Read an address, taking `host:port` as an HTTP proxy. */
function addressUrl(address: string): URL | null {
  return URL.parse(address.includes('://') ? address : `http://${address}`)
}

/**
 * Check a proxy address. A password is refused because an address is stored in readable settings.
 * @param address - `direct`, `host:port`, or a URL such as `socks5://user@127.0.0.1:1080`.
 * @returns the reason it cannot be used, or `undefined` for a usable address.
 */
export function proxyAddressIssue(address: string): ProxyAddressIssue | undefined {
  if (address === DIRECT_PROXY) return undefined
  const url = addressUrl(address)
  if (url === null || url.hostname === '' || !['', '/'].includes(url.pathname) || url.search !== '' || url.hash !== '') return 'invalid'
  if (!ADDRESS_PROTOCOLS.has(url.protocol)) return 'scheme'
  return url.password === '' ? undefined : 'password'
}

/**
 * The proxy URL a transport connects to.
 * @param choice - an accepted address and its password.
 * @returns the URL with the password filled in, or `undefined` for a direct connection.
 * @throws TypeError when the address is not usable.
 */
export function proxyChoiceUrl(choice: ProxyChoice): string | undefined {
  if (choice.address === DIRECT_PROXY) return undefined
  const issue = proxyAddressIssue(choice.address)
  const url = addressUrl(choice.address)
  if (issue !== undefined || url === null) {
    throw /* plain-error: a caller that skips proxyAddressIssue is a programming error. */ new TypeError(`the proxy address is not usable (${issue ?? 'invalid'})`)
  }
  if (choice.password !== undefined) url.password = choice.password
  // `URL.protocol` cannot change between `http:` and a scheme like `socks5:`, so the scheme is replaced in the text.
  return `${ADDRESS_PROTOCOLS.get(url.protocol) ?? url.protocol}${url.href.slice(url.protocol.length)}`
}

/**
 * Connections of the proxies that one owner's requests name. The owner closes them with its own lifetime; choices that
 * are no longer used hold no socket beyond undici's keep-alive.
 */
export class ProxyTransports {
  private readonly dispatchers = new Map<string, Promise<Dispatcher>>()
  private closed = false

  /**
   * A `fetch` that sends every request through one proxy. It calls the current `globalThis.fetch`, so request and
   * response classes stay the runtime's own.
   * @param choice - the proxy to use.
   * @returns the bound function, which rejects after {@link close}.
   */
  fetchFor(choice: ProxyChoice): typeof globalThis.fetch {
    const uri = proxyChoiceUrl(choice)
    return async (input, init) => {
      const dispatcher = await this.dispatcher(uri)
      return await globalThis.fetch(input, { ...init, dispatcher } as RequestInit)
    }
  }

  /**
   * Check a proxy address; see {@link proxyAddressIssue}.
   * @param address - the address to check.
   * @returns the reason it cannot be used, or `undefined` for a usable address.
   */
  addressIssue(address: string): ProxyAddressIssue | undefined {
    return proxyAddressIssue(address)
  }

  /**
   * The proxy URL a request connects to; see {@link proxyChoiceUrl}.
   * @param choice - an accepted address and its password.
   * @returns the URL with the password filled in, or `undefined` for a direct connection.
   */
  urlOf(choice: ProxyChoice): string | undefined {
    return proxyChoiceUrl(choice)
  }

  /** Close every connection once its running request finishes. */
  async close(): Promise<void> {
    this.closed = true
    const open = [...this.dispatchers.values()]
    this.dispatchers.clear()
    await Promise.all(open.map(async dispatcher => (await dispatcher).close()))
  }

  private dispatcher(uri: string | undefined): Promise<Dispatcher> {
    if (this.closed) {
      return Promise.reject(/* plain-error: a request after the owner's teardown is a programming error. */ new TypeError('proxy connections are closed'))
    }
    const key = uri ?? DIRECT_PROXY
    const existing = this.dispatchers.get(key)
    if (existing !== undefined) return existing
    const created = createChoiceDispatcher(uri)
    this.dispatchers.set(key, created)
    return created
  }
}

/** The dispatcher for one proxy, in the form Node's built-in `fetch` calls. */
async function createChoiceDispatcher(uri: string | undefined): Promise<Dispatcher> {
  const { Agent, Dispatcher1Wrapper, ProxyAgent } = await import('undici')
  // `proxyTunnel` sends `http:` targets through CONNECT too, so a provider key is never readable in a rewritten request.
  return new Dispatcher1Wrapper(uri === undefined ? new Agent() : new ProxyAgent({ uri, proxyTunnel: true }))
}

/** The `fetch` that library code uses inside {@link runWithFetch}; empty outside it. */
const scopedFetch = new AsyncLocalStorage<typeof globalThis.fetch | undefined>()
let scopes = 0
let unscopedFetch: typeof globalThis.fetch | undefined

const routedFetch: typeof globalThis.fetch = (input, init) => {
  const scoped = scopedFetch.getStore()
  const base = unscopedFetch ?? globalThis.fetch
  // The scoped fetch reads `globalThis.fetch` itself, so it runs without the scope to reach the runtime's own.
  return scoped === undefined ? base(input, init) : scopedFetch.run(undefined, () => scoped(input, init))
}

/**
 * Run library code that calls the global `fetch` and accepts no transport option, such as an OAuth token refresh.
 * While at least one call runs, `globalThis.fetch` selects by asynchronous context, so concurrent work outside `run`
 * keeps the original.
 * @param fetch - the `fetch` for every request that `run` starts.
 * @param run - the library call.
 * @returns the library call's result.
 */
export async function runWithFetch<T>(fetch: typeof globalThis.fetch, run: () => Promise<T>): Promise<T> {
  if (scopes === 0) {
    unscopedFetch = globalThis.fetch
    globalThis.fetch = routedFetch
  }
  scopes += 1
  try {
    return await scopedFetch.run(fetch, run)
  } finally {
    scopes -= 1
    if (scopes === 0 && unscopedFetch !== undefined) {
      if (globalThis.fetch === routedFetch) globalThis.fetch = unscopedFetch
      unscopedFetch = undefined
    }
  }
}
