/**
 * How a provider account that names a proxy reaches its endpoint. pi-ai sends most protocols with the `fetch` a
 * request supplies; the exceptions each take the proxy their own way.
 * @module dsh-llm-pi-ai/proxy
 */

import type { Api, ProviderEnv, SimpleStreamOptions } from '@earendil-works/pi-ai'
import { LlmError } from '@deepseek-ai/dsh-llm'
import type { AccountTransport } from '@deepseek-ai/dsh-llm'

/** A bypass list that names no reachable host, so an inherited `NO_PROXY` cannot bypass the account's proxy. */
const NO_BYPASS = 'none.invalid'

/** The proxy environment that pi-ai's Bedrock client reads instead of a `fetch`. */
function bedrockEnvironment(url: string | undefined): ProviderEnv {
  if (url === undefined) return { no_proxy: '*' }
  if (!/^https?:/.test(url)) {
    throw new LlmError('Amazon Bedrock connects through HTTP and HTTPS proxies only; choose another proxy for this account', 'INVALID_CONFIG')
  }
  return { http_proxy: url, https_proxy: url, no_proxy: NO_BYPASS }
}

/**
 * The request options that send one protocol through an account's proxy.
 * @param transport - the account's connection.
 * @param api - protocol of the requested model.
 * @returns options to merge over the profile's; Codex loses its WebSocket transport, which ignores a supplied `fetch`.
 * @throws LlmError `INVALID_CONFIG` for a SOCKS proxy on Amazon Bedrock.
 */
export function proxyOptions(transport: AccountTransport, api: Api): Pick<SimpleStreamOptions, 'env' | 'fetch' | 'transport'> {
  if (api === 'bedrock-converse-stream') return { env: bedrockEnvironment(transport.url) }
  return { fetch: transport.fetch, ...api === 'openai-codex-responses' ? { transport: 'sse' } : {} }
}
