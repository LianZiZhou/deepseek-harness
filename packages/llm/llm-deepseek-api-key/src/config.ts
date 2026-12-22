/** API-key configuration resolved together with one Messages endpoint generation and its model listing. */
import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { credentialRef, type CredentialRef } from '@deepseek-ai/dsh-credentials'
import { proxyAddressIssue } from '@deepseek-ai/dsh-http-proxy'
import { MAIN_ACCOUNT, PROVIDER_ACCOUNT_FIELDS, resolveProviderAccounts } from '@deepseek-ai/dsh-llm'
import type { AccountRouting, ProviderAccountConfig, ProviderAccountsConfig, ResolvedProviderAccounts } from '@deepseek-ai/dsh-llm'
import type { LaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import {
  deepSeekConfigFields, isBuiltInCatalog, modelListingConfigFields, modelListingURL, plainOptions as protocolOptions, PUBLIC_BASE_URL,
  resolveAdapterOptions as resolveProtocolOptions, resolveListingTiming,
} from '@deepseek-ai/dsh-llm-deepseek'
import type {
  Config as ProtocolConfig, DeepSeekConnectionOptions, ListingSettings, ModelListingConfig, ModelListingOptions, Options as ProtocolOptions,
} from '@deepseek-ai/dsh-llm-deepseek'

/** Origin of the official API, the only endpoint whose `/models` listing this route follows. */
const OFFICIAL_ORIGIN = new URL(PUBLIC_BASE_URL).origin

/** Messages configuration with a per-request API-key reference, further keys, and their proxies. */
export interface Config extends ProtocolConfig, ModelListingConfig {
  /** Credential reference resolved per request; defaults to DEEPSEEK_API_KEY. */
  apiKeyEnv: Volatile<string>
  /** `direct`, `host:port`, or an `http`, `https`, or `socks5` URL; omission follows the process-wide proxy settings. */
  proxy: Volatile<string | undefined>
  /** Credential reference of the password that accompanies the user name in `proxy`. */
  proxyPasswordEnv: Volatile<string | undefined>
  /** API keys in the order requests try them; the route's own key comes first unless `main` is listed. */
  accounts: Volatile<ProviderAccountConfig[] | undefined>
  /** How a request picks a key (default `in-order`). */
  accountRouting: Volatile<AccountRouting>
  /** How long a key is passed over after a failure that names no retry delay, in milliseconds (default 300000). */
  accountRestMs: Volatile<number>
  /** How long a conversation stays with the key that last answered it, in milliseconds (default 300000). */
  accountStickyMs: Volatile<number>
}
export const Config = z.object({
  ...deepSeekConfigFields,
  ...modelListingConfigFields,
  apiKeyEnv: z.string().role('credential-ref').default('DEEPSEEK_API_KEY').volatile(),
  proxy: PROVIDER_ACCOUNT_FIELDS.proxy.volatile(),
  proxyPasswordEnv: PROVIDER_ACCOUNT_FIELDS.proxyPasswordEnv.volatile(),
  accounts: PROVIDER_ACCOUNT_FIELDS.accounts.volatile(),
  accountRouting: PROVIDER_ACCOUNT_FIELDS.accountRouting.volatile(),
  accountRestMs: PROVIDER_ACCOUNT_FIELDS.accountRestMs.volatile(),
  accountStickyMs: PROVIDER_ACCOUNT_FIELDS.accountStickyMs.volatile(),
})
/** Plain deployment inputs for the API-key provider. */
export type Options = ProtocolOptions & ModelListingOptions & ProviderAccountsConfig & { apiKeyEnv?: string }
/** Endpoint and credential reference captured from the same configuration generation. */
export interface ResolvedDeepSeekOptions extends DeepSeekConnectionOptions {
  /** Credential reference used only for this connection snapshot. */
  apiKeyEnv: CredentialRef
  /** The route's API keys with their proxies, in the order requests try them. */
  accounts: ResolvedProviderAccounts
  /**
   * The official `/models` listing this generation follows; absent when `models`
   * differs from the built-in catalog or the endpoint is not the official API.
   */
  listing?: ListingSettings
}
/** Read one validated provider configuration.
 * @param config - live plugin configuration.
 * @returns detached resolver inputs.
 */
export function plainOptions(config: Config): Options {
  const accounts = Object.fromEntries((Object.keys(PROVIDER_ACCOUNT_FIELDS) as (keyof ProviderAccountsConfig)[])
    .map(field => [field, config[field].get()]))
  return { ...protocolOptions(config), ...accounts, apiKeyEnv: config.apiKeyEnv.get() }
}
/** Resolve API-key, listing, and protocol settings together.
 * @param config - raw deployment settings.
 * @param environment - application launch environment.
 * @returns validated endpoint facts, the matching credential reference, and the listing the catalog follows.
 */
export function resolveAdapterOptions(config: Options, environment?: LaunchEnvironmentSnapshot): ResolvedDeepSeekOptions {
  const {
    modelsTimeoutMs: _timeout, modelsMaxAgeMs: _maxAge, apiKeyEnv = 'DEEPSEEK_API_KEY',
    accounts, accountRouting: _routing, accountRestMs: _restMs, accountStickyMs: _stickyMs, proxy: _proxy, proxyPasswordEnv: _password,
    ...messages
  } = config
  const keyless = accounts?.find(account => account.id !== MAIN_ACCOUNT && account.apiKeyEnv === undefined)
  if (keyless !== undefined) {
    throw /* plain-error: plugin load-time config validation fails loud without a machine code. */ new Error(
      `llm-deepseek-api-key: accounts "${keyless.id}" needs apiKeyEnv; this route has no sign-in`,
    )
  }
  const timing = resolveListingTiming(config, 'llm-deepseek-api-key')
  const connection = resolveProtocolOptions(messages, environment)
  const listed = new URL(connection.baseURL).origin === OFFICIAL_ORIGIN && isBuiltInCatalog(connection.models)
  return {
    ...connection,
    apiKeyEnv: credentialRef(apiKeyEnv),
    accounts: resolveProviderAccounts({ ...config, apiKeyEnv }, 'llm-deepseek-api-key', proxyAddressIssue),
    ...listed ? { listing: { url: modelListingURL(connection.baseURL), ...timing } } : {},
  }
}
