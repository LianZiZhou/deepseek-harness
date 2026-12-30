/** What the providers page shows about a directory row beyond its name: endpoint, models, credential, and category. */

import type { SettingsNamespaceView } from '@deepseek-ai/dsh-api-remotes/client'
import type { ModelsKey } from './locales.ts'
import { providerName } from './ProviderMark.tsx'
import type { SettingsSchemaOperations } from './schema-operations.ts'
import type { ProviderRow } from './store.ts'

/** The kinds of provider the add page groups its cards by, in display order. */
export const PROVIDER_CATEGORIES = ['vendor', 'subscription', 'platform'] as const

/** One category of {@link PROVIDER_CATEGORIES}. */
export type ProviderCategory = typeof PROVIDER_CATEGORIES[number]

/** Shipped routes that a subscription or a personal account pays for. */
const SUBSCRIPTIONS = ['github-copilot', 'kimi-coding', 'openai-codex', 'opencode-go', 'qwen-token-plan', 'xiaomi-token-plan', 'zai']

/** Shipped routes that serve several vendors' models: clouds, gateways, and inference hosts. */
const PLATFORMS = [
  'amazon-bedrock', 'azure', 'baseten', 'cerebras', 'cloudflare', 'fireworks', 'google-vertex', 'groq', 'huggingface',
  'nvidia', 'opencode', 'openrouter', 'radius', 'together', 'vercel-ai-gateway',
]

/**
 * The add-page category of a shipped route.
 * @param provider - route key; regional variants extend their vendor's key.
 * @returns the category; a route this page does not know is its vendor's own endpoint.
 */
export function providerCategory(provider: string): ProviderCategory {
  const within = (keys: readonly string[]): boolean => keys.some(key => provider === key || provider.startsWith(`${key}-`))
  if (within(SUBSCRIPTIONS)) return 'subscription'
  return within(PLATFORMS) ? 'platform' : 'vendor'
}

/** The view of a row's settings namespace, absent while it is not mounted. */
type Namespace = SettingsNamespaceView | undefined

/** Reads one field of a row's resolved profile. */
function profileField(row: ProviderRow, namespace: Namespace, schema: SettingsSchemaOperations, key: string): unknown {
  return namespace === undefined ? undefined : schema.getPath(namespace.value, [...row.entry.settingsPath, key])
}

/**
 * The host requests of a row go to.
 * @param row - the joined provider row.
 * @param namespace - the namespace that holds its profile.
 * @param schema - settings schema operations.
 * @returns the host name, or `undefined` when the provider builds its endpoint from its environment.
 */
export function providerHost(row: ProviderRow, namespace: Namespace, schema: SettingsSchemaOperations): string | undefined {
  const configured = profileField(row, namespace, schema, 'baseURL')
  const address = typeof configured === 'string' ? configured : row.entry.defaultBaseURL
  return address === undefined || !URL.canParse(address) ? undefined : new URL(address).host
}

/**
 * How many models a row serves.
 * @param row - the joined provider row.
 * @param namespace - the namespace that holds its profile.
 * @param schema - settings schema operations.
 * @returns the count, or `undefined` when no list is known.
 */
export function providerModelCount(row: ProviderRow, namespace: Namespace, schema: SettingsSchemaOperations): number | undefined {
  if (row.entry.promptCache !== undefined) return row.entry.promptCache.reduce((total, group) => total + group.models, 0)
  const models = profileField(row, namespace, schema, 'models')
  return Array.isArray(models) ? models.length : undefined
}

/**
 * Count models in the interface language.
 * @param count - number of models.
 * @param t - section copy.
 * @returns text such as `15 models`.
 */
export function modelCountLabel(count: number, t: (key: ModelsKey) => string): string {
  return t(count === 1 ? 'providerModel' : 'providerModels').replace('{count}', () => String(count))
}

/**
 * The prompt-cache setting in effect for a row.
 * @param row - the joined provider row.
 * @param namespace - the namespace that holds its profile.
 * @param schema - settings schema operations.
 * @returns the stored `cacheRetention`, or `undefined` for the provider's default.
 */
export function providerCacheSetting(row: ProviderRow, namespace: Namespace, schema: SettingsSchemaOperations): unknown {
  return profileField(row, namespace, schema, 'cacheRetention')
}

/** How a row authenticates, as far as the page can tell. */
export type ProviderAuth =
  | { readonly kind: 'signed-in' }
  | { readonly kind: 'key'; readonly masked: string | undefined }
  | { readonly kind: 'environment' }
  | { readonly kind: 'missing' }
  /** A declared endpoint that names no key; its requests carry none. */
  | { readonly kind: 'none' }
  /** A sign-in or the provider's own credentials, whose state the page cannot read. */
  | { readonly kind: 'account' }
  /** Several keys or sign-ins; an account that is off or has no stored key is not usable. */
  | { readonly kind: 'accounts'; readonly total: number; readonly usable: number }
  | { readonly kind: 'unknown' }

/**
 * Summarize how a row authenticates.
 * @param row - the joined provider row.
 * @returns the credential in effect, or what is known without one.
 */
export function providerAuth(row: ProviderRow): ProviderAuth {
  if (row.entry.provider === 'deepseek-account') return { kind: 'signed-in' }
  if (row.accounts !== undefined && row.accounts.length > 1) {
    const usable = row.accounts.filter((account) => {
      const info = account.apiKeyEnv === undefined ? undefined : row.accountCredentials?.[account.apiKeyEnv] ?? row.credential
      return account.disabled !== true && info?.configured !== false
    })
    return { kind: 'accounts', total: row.accounts.length, usable: usable.length }
  }
  const native = Object.values(row.credentialChecks ?? {}).find(info => info.configured)
  const credential = row.credential?.configured === true ? row.credential : native
  if (credential !== undefined) return credential.source === 'file' ? { kind: 'key', masked: credential.masked } : { kind: 'environment' }
  if (row.apiKeyEnv !== undefined) return row.credential === undefined ? { kind: 'unknown' } : { kind: 'missing' }
  if (row.entry.declared === true) return { kind: 'none' }
  return row.entry.nativeAuth?.oauth === true ? { kind: 'account' } : { kind: 'unknown' }
}

/**
 * Match a row against the add page's search.
 * @param row - the joined provider row.
 * @param query - the typed text.
 * @returns whether the row's name, route key, or host contains it.
 */
export function providerMatches(row: ProviderRow, query: string): boolean {
  const needle = query.trim().toLowerCase()
  return [providerName(row.entry), row.entry.provider, row.entry.defaultBaseURL ?? ''].some(text => text.toLowerCase().includes(needle))
}
