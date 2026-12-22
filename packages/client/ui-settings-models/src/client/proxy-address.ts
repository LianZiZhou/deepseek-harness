/** The proxy field's address: what the Host accepts, and the password a pasted address carries. */

/** The stored value that connects without a proxy. */
export const DIRECT = 'direct'

/** A drafted proxy. */
export interface ProxyDraft {
  /** The stored address; `undefined` follows the level above and an empty string is an address still to type. */
  readonly address: string | undefined
  /** Password typed or pasted for {@link address}; `undefined` keeps the stored one. */
  readonly password?: string
}

/** Schemes the Host connects through. */
const SCHEMES = new Set(['http:', 'https:', 'socks5:', 'socks5h:', 'socks:'])

/** Reads an address; `host:port` is an HTTP proxy. */
function parse(address: string): URL | null {
  return URL.parse(address.includes('://') ? address : `http://${address}`)
}

/**
 * Whether the Host accepts an address.
 * @param address - the typed address without a password.
 * @returns whether it names a proxy.
 */
export function isProxyAddress(address: string): boolean {
  const url = parse(address.trim())
  return url !== null && url.hostname !== '' && SCHEMES.has(url.protocol) && ['', '/'].includes(url.pathname) && url.search === '' && url.hash === ''
}

/**
 * Move the password out of an address, because the address is stored in readable settings.
 * @param address - the typed or pasted address.
 * @returns the address without its password, and the password when it had one.
 */
export function splitProxyAddress(address: string): { readonly address: string; readonly password?: string } {
  const trimmed = address.trim()
  const [, scheme = '', user, password, rest] = /^([a-z][a-z0-9+.-]*:\/\/)?([^:@/]+):([^@/]*)@(.+)$/i.exec(trimmed) ?? []
  if (user === undefined || password === undefined || rest === undefined) return { address: trimmed }
  let decoded = password
  try {
    decoded = decodeURIComponent(password)
  } catch (error) {
    // A stray percent sign is part of the password rather than an escape.
    if (!(error instanceof URIError)) throw error
  }
  return { address: `${scheme}${user}@${rest}`, ...decoded === '' ? {} : { password: decoded } }
}

/**
 * Whether an address has a user name, which its password belongs to.
 * @param address - the address without a password.
 * @returns whether a password can accompany it.
 */
export function proxyTakesPassword(address: string): boolean {
  return (parse(address.trim())?.username ?? '') !== ''
}
