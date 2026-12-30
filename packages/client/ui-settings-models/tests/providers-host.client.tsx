/** A scripted Host for the providers page: settings, credentials, sign-ins, connection tests, and the models.dev catalog. */
import { act, render, screen } from '@testing-library/react'
import { vi } from 'vitest'
import Schema from '@deepseek-ai/schemastery'
import { Context } from '@deepseek-ai/cordis'
import { bindSnapshotSelector, RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {
  CredentialInfo, LlmAccountStatus, LlmConfigurableProvider, LlmConnectionTestResult, LlmEndpointDraft,
  LlmModelDefaultsRequest, ModelCatalogEntry, ModelCatalogHierarchy, ModelCatalogStatus, SettingsNamespaceView,
} from '@deepseek-ai/dsh-api-remotes/client'
import type { AuthorizationEntryView } from '@deepseek-ai/dsh-api-settings-controller/types'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { SettingsDescribeMirror } from '@deepseek-ai/dsh-client-ui-settings/src/client/settings-mirror.ts'
import { en } from '../src/client/locales.ts'
import type { ModelsKey } from '../src/client/locales.ts'
import { createModelsOperations } from '../src/client/operations.ts'
import type { ModelsOperations } from '../src/client/operations.ts'
import { ProviderStatusStore } from '../src/client/provider-status-store.ts'
import { ProvidersPanel } from '../src/client/ProvidersPanel.tsx'
import type { ProvidersPanelProps, ProvidersView } from '../src/client/ProvidersPanel.tsx'
import { SignInStore } from '../src/client/sign-in-store.ts'
import { ModelsSettingsStore } from '../src/client/store.ts'
import { settingsSchema } from './settings-schema.client.ts'

/** English section copy. */
export const t = (key: ModelsKey): string => en[key]

const PROXY_FIELDS = { proxy: Schema.string(), proxyPasswordEnv: Schema.string() }

const PiAiConfig = Schema.object({
  providers: Schema.dict(Schema.object({
    ...PROXY_FIELDS,
    accounts: Schema.array(Schema.object({
      id: Schema.string().required(), name: Schema.string(), apiKeyEnv: Schema.string(), ...PROXY_FIELDS, disabled: Schema.boolean(),
    })),
    accountRouting: Schema.union([Schema.const('in-order'), Schema.const('rotate')]),
    syncModels: Schema.boolean(),
    headers: Schema.dict(Schema.string()),
    apiKeyEnv: Schema.string(),
    displayName: Schema.string(),
    api: Schema.union(['openai-completions', 'anthropic-messages']),
    baseURL: Schema.string(),
    models: Schema.array(Schema.object({ id: Schema.string().required(), name: Schema.string() })),
    cacheRetention: Schema.union([
      Schema.const('none'), Schema.const('short'), Schema.const('long'), Schema.string().pattern(/^[1-9]\d*[smhd]$/),
    ]),
    maxRequestImages: Schema.number().step(1).min(1).default(50),
    retryPolicy: Schema.union([
      Schema.object({ mode: Schema.const('normal').default('normal'), maxRetries: Schema.number().step(1).min(0).default(5) }),
    ]),
  })),
})
const DeepSeekConfig = Schema.object({
  apiKeyEnv: Schema.string(),
  baseURL: Schema.string(),
  models: Schema.array(Schema.object({ id: Schema.string().required() })),
})

const CLAUDE_CACHE = [{
  family: 'claude' as const, models: 12, custom: true, optional: true,
  standard: { duration: '5m', writeCost: 1.25 }, extended: { duration: '1h', writeCost: 2 },
}]

/** A catalog model without parameters, as the bundled copy lists it. */
function catalogEntry(id: string, releaseDate?: string): ModelCatalogEntry {
  return { id, name: id, vendor: 'acme', familyPath: [], ...releaseDate === undefined ? {} : { releaseDate } }
}

const CATALOG: ModelCatalogStatus = {
  source: 'downloaded', url: 'https://models.dev/api.json', retrievedAt: new Date().toISOString(), checkedAt: new Date().toISOString(),
  modelCount: 9, networkEnabled: true, refreshing: false,
}

/** One model in each position of the catalog tree. */
const HIERARCHY: ModelCatalogHierarchy = {
  retrievedAt: CATALOG.retrievedAt,
  vendors: [{
    vendor: 'acme',
    families: [{
      family: 'rocket', versions: [{ version: '2', models: [catalogEntry('rocket-2', '2026-02-01')] }],
      families: [{ family: 'rocket-mini', families: [], versions: [{ models: [catalogEntry('rocket-mini', '2026-03-01')] }] }],
    }],
    models: [catalogEntry('anvil', '2026-01-01'), catalogEntry('undated')],
  }],
}

const REACHED: LlmConnectionTestResult = { reachable: true, latencyMs: 87.4, status: 200 }

/** The adapter's directory: three shipped routes, one of them dormant, and the DeepSeek route. */
function directory(providers: Record<string, JsonValue>): LlmConfigurableProvider[] {
  const shipped = (provider: string, catalogName: string, extra: Partial<LlmConfigurableProvider> = {}): LlmConfigurableProvider => ({
    provider, catalogName, displayName: provider, settingsNs: 'llm-pi-ai', settingsPath: ['providers', provider], declared: false, ...extra,
  })
  return [
    { provider: 'deepseek-official', displayName: 'DeepSeek', settingsNs: 'llm-deepseek', settingsPath: [] },
    shipped('anthropic', 'Anthropic', {
      defaultBaseURL: 'https://api.anthropic.com', promptCache: CLAUDE_CACHE, compatSwitches: [], nativeAuth: { env: ['ANTHROPIC_API_KEY'], oauth: true },
    }),
    shipped('google', 'Google', {
      defaultBaseURL: 'https://generativelanguage.googleapis.com/v1beta',
      promptCache: [{ family: 'other', models: 25, custom: false, optional: false }], nativeAuth: { env: ['GEMINI_API_KEY'], oauth: false },
    }),
    shipped('openrouter', 'OpenRouter', { defaultBaseURL: 'https://openrouter.ai/api/v1', nativeAuth: { env: ['OPENROUTER_API_KEY'], oauth: true } }),
    shipped('amazon-bedrock', 'Amazon Bedrock', { nativeAuth: { env: ['AWS_PROFILE'], oauth: false } }),
    ...'relay' in providers
      ? [{
        provider: 'relay', displayName: 'My relay', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'relay'], declared: true, error: 'no model answers',
        promptCache: [{ ...CLAUDE_CACHE[0]!, models: 1 }],
      }]
      : [],
  ]
}

const PROVIDERS: Record<string, JsonValue> = {
  anthropic: { apiKeyEnv: 'ANTHROPIC_API_KEY' },
  google: { apiKeyEnv: 'GEMINI_API_KEY' },
  relay: { displayName: 'My relay', api: 'anthropic-messages', baseURL: 'https://relay.example/v1', models: [{ id: 'claude-x' }], cacheRetention: '45m' },
}

const CREDENTIALS: Record<string, CredentialInfo> = {
  ANTHROPIC_API_KEY: { configured: true, writable: true, source: 'file', masked: 'sk-a…4f2a' },
  DEEPSEEK_API_KEY: { configured: true, writable: true, source: 'environment' },
}

/** What a test changes about {@link scriptedHost}. */
export interface ScriptedHostOptions {
  writable?: boolean
  failRead?: () => boolean
  /** Profiles that replace or join the default ones. */
  providers?: Record<string, JsonValue>
  /** Credential states that replace or join the default ones. */
  credentials?: Record<string, CredentialInfo>
  /** Directory facts the Host adds to one route. */
  entries?: Record<string, Partial<LlmConfigurableProvider>>
  /** Runtime states of the accounts. */
  statuses?: LlmAccountStatus[]
  /** Sign-ins that are stored, by flow key. */
  signedIn?: string[]
  /** Whether the composition has the models.dev catalog. */
  catalog?: boolean
}

/** Sign-in flow of one account of the Anthropic route. */
function anthropicFlow(key: string, signedIn: ReadonlySet<string>): AuthorizationEntryView {
  return {
    key, label: 'Anthropic', inFlight: false, signedIn: signedIn.has(key),
    methods: [{ id: 'oauth', label: 'Sign in with Claude' }, { id: 'api-key', label: 'API key' }],
  }
}

/**
 * A Host that keeps the settings and credentials it is sent, so the page reads back what it wrote.
 * @param options - what differs from the default Host.
 * @returns its Remote namespaces and recorded calls.
 */
export function scriptedHost(options: ScriptedHostOptions = {}) {
  const providers = structuredClone({ ...PROVIDERS, ...options.providers })
  const credentials: Record<string, CredentialInfo> = structuredClone({ ...CREDENTIALS, ...options.credentials })
  let revision = 3
  const view = (): SettingsNamespaceView[] => [{
    ns: 'llm-deepseek', schema: JSON.parse(JSON.stringify(DeepSeekConfig.toJSON())) as JsonValue,
    value: { apiKeyEnv: 'DEEPSEEK_API_KEY', baseURL: 'https://api.deepseek.com', models: [{ id: 'a' }, { id: 'b' }] },
    base: {}, user: {}, autoGenerate: true, applies: 'live', secrets: [], revision: 1,
  }, {
    ns: 'llm-pi-ai', schema: JSON.parse(JSON.stringify(PiAiConfig.toJSON())) as JsonValue,
    value: { providers: structuredClone(providers) }, base: { providers: {} }, user: { providers: structuredClone(providers) },
    autoGenerate: true, applies: 'live', secrets: [], revision,
  }]
  /** Apply one write as another client or this page would. */
  const write = (ops: readonly { op: string; path: string[]; value?: JsonValue }[]): void => {
    let next: Record<string, unknown> = { providers }
    for (const op of ops) next = op.op === 'unset' ? settingsSchema.deletePath(next, op.path) : settingsSchema.setPath(next, op.path, op.value)
    for (const key of Object.keys(providers)) Reflect.deleteProperty(providers, key)
    Object.assign(providers, structuredClone(next['providers']))
    revision += 1
  }
  const mutate = vi.fn((_ns: string, ops: { op: string; path: string[]; value?: JsonValue }[], expected?: number) => {
    if (expected !== undefined && expected !== revision) {
      return Promise.resolve({ ok: false as const, error: new RemoteError('settings/conflict', 'moved', { ns: 'llm-pi-ai', expected, actual: revision }) })
    }
    write(ops)
    return Promise.resolve({ ok: true as const, value: view()[1]! })
  })
  const testConnection = vi.fn((_ns: string, _draft: LlmEndpointDraft) => Promise.resolve({
    ok: true as const, value: REACHED,
  }))
  const refresh = vi.fn(() => Promise.resolve({ ok: true as const, value: { outcome: 'updated' as const, status: CATALOG } }))
  const remote = {
    llm: {
      listProviders: () => Promise.resolve(options.failRead?.() === true
        ? { ok: false as const, error: new RemoteError('gateway/internal', 'host is gone', {}) }
        : { ok: true as const, value: Object.keys(providers).map(id => ({ id, name: id })) }),
      listConfigurableProviders: () => Promise.resolve({ ok: true as const,
        value: directory(providers).map(entry => ({ ...entry, ...options.entries?.[entry.provider] })),
      }),
      discoverModels: () => Promise.resolve({ ok: true as const, value: [] }),
      describeModelDefaults: (_ns: string, { models }: LlmModelDefaultsRequest) => Promise.resolve({
        ok: true as const, value: models.map(id => ({ id, reasoning: false })),
      }),
      listAccountStatuses: () => Promise.resolve({ ok: true as const, value: options.statuses ?? [] }),
      testConnection,
    },
    settings: {
      describe: () => Promise.resolve({ ok: true as const, value: { writable: options.writable ?? true, namespaces: view() } }),
      mutate,
    },
    credentials: {
      describe: (refs: string[]) => Promise.resolve({
        ok: true as const, value: Object.fromEntries(refs.map(ref => [ref, credentials[ref] ?? { configured: false, writable: true }])),
      }),
      set: vi.fn((ref: string, value: string) => {
        credentials[ref] = { configured: true, writable: true, source: 'file', masked: `…${value.slice(-4)}` }
        return Promise.resolve({ ok: true as const, value: undefined })
      }),
      unset: vi.fn((ref: string) => {
        Reflect.deleteProperty(credentials, ref)
        return Promise.resolve({ ok: true as const, value: undefined })
      }),
    },
    models: {},
    modelCatalog: {
      status: () => Promise.resolve(options.catalog === true
        ? { ok: true as const, value: CATALOG }
        : { ok: false as const, error: new RemoteError('gateway/internal', 'no catalog', {}) }),
      hierarchy: () => Promise.resolve(options.catalog === true
        ? { ok: true as const, value: HIERARCHY }
        : { ok: false as const, error: new RemoteError('gateway/internal', 'no catalog', {}) }),
      refresh,
    },
  }
  const signedIn = new Set(options.signedIn)
  const authorization = {
    list: () => {
      const accounts = (providers['anthropic'] as { accounts?: { id: string; apiKeyEnv?: string }[] } | undefined)?.accounts ?? []
      const extra = accounts.filter(account => account.id !== 'main' && account.apiKeyEnv === undefined)
      return Promise.resolve({
        ok: true as const,
        value: ['llm-pi-ai/anthropic', ...extra.map(account => `llm-pi-ai/anthropic--${account.id}`)].map(key => anthropicFlow(key, signedIn)),
      })
    },
    begin: vi.fn((key: string) => {
      signedIn.add(key)
      return Promise.resolve({ ok: true as const, value: { status: 'authorized' as const } })
    }),
    signOut: vi.fn((key: string) => {
      signedIn.delete(key)
      return Promise.resolve({ ok: true as const, value: undefined })
    }),
  }
  return { remote, authorization, mutate, write, providers, credentials, testConnection, refresh }
}

/** What {@link renderPanel} takes from a suite with a scripted Host of its own. */
export interface PanelParts {
  controller: ModelsSettingsStore
  operations: ModelsOperations
  /** The page shown first; the list by default. */
  view?: ProvidersView
  /** Whether the client may write settings. */
  mayWrite?: boolean
  /** By default a controller of a Host without sign-in flows. */
  signIn?: SignInStore
  /** By default a store of a Host without account states and without the models.dev catalog. */
  status?: ProviderStatusStore
  /** By default nothing is contributed to the page's extension areas. */
  renderSlot?: ProvidersPanelProps['renderSlot']
}

/**
 * Render the providers page over a scripted Host's stores.
 * @param parts - the stores and operations, the page shown first, and what plugins contribute.
 * @returns the page's view store, the rendered tree, and `reopen`, which leaves the page and comes back.
 */
export function renderPanel(parts: PanelParts) {
  const view = createSnapshotStore<ProvidersView>(parts.view ?? { page: 'list' })
  const page = (
    <ProvidersPanel
      controller={parts.controller}
      signIn={parts.signIn ?? new SignInStore({ list: () => Promise.resolve({ ok: true, value: [] }) } as never)}
      status={parts.status ?? new ProviderStatusStore({
        llm: { listAccountStatuses: () => Promise.resolve({ ok: true, value: [] }) },
        modelCatalog: { status: () => Promise.resolve({ ok: false, error: new RemoteError('gateway/internal', 'no catalog', {}) }) },
      } as never)}
      operations={parts.operations} schema={settingsSchema} t={t}
      renderSlot={parts.renderSlot ?? (() => null)}
      useSnapshot={bindSnapshotSelector(parts.controller.store)} useView={bindSnapshotSelector(view)}
      openView={(next) => { view.set(next) }}
      useRemoteAccess={() => parts.mayWrite ?? true}
    />
  )
  const rendered = render(page)
  let shown = rendered
  /** Show another panel of the client and come back, which mounts the page again over the same stores. */
  const reopen = (): void => {
    shown.unmount()
    shown = render(page)
  }
  return { view, rendered, reopen }
}

/** What the shown page's save bar says about a refused save, beside its count of staged changes. */
export function saveBarNotes(): (string | null)[] {
  const status = screen.getByRole('button', { name: en.apply }).parentElement!.querySelector('[role="status"]')
  return [...status!.parentElement!.children].slice(1).map(note => note.textContent)
}

/** What a test changes about {@link mountPanel}. */
export interface MountOptions extends ScriptedHostOptions {
  view?: ProvidersView
  /** Whether the directory is read before the page renders. */
  load?: boolean
  /** Whether the client may write settings. */
  mayWrite?: boolean
}

/**
 * Render the providers page over a scripted Host.
 * @param options - the Host, the view to open, and the client's access.
 * @returns the Host with the page's stores.
 */
export async function mountPanel(options: MountOptions = {}) {
  const host = scriptedHost(options)
  const ctx = Object.assign(new Context(), { remote: host.remote }) as ConstructorParameters<typeof ModelsSettingsStore>[0]
  const mirror = new SettingsDescribeMirror(ctx)
  const controller = new ModelsSettingsStore(ctx, settingsSchema, mirror)
  if (options.load !== false) await controller.load()
  const signIn = new SignInStore(host.authorization as never)
  const status = new ProviderStatusStore(ctx.remote)
  const { view, reopen } = renderPanel({
    controller, signIn, status, operations: createModelsOperations(ctx),
    ...options.view !== undefined && { view: options.view },
    ...options.mayWrite !== undefined && { mayWrite: options.mayWrite },
  })
  /** Re-read the settings, as the pushed invalidation of a change elsewhere does. */
  const refresh = async (): Promise<void> => {
    await act(async () => {
      await mirror.load()
      await controller.load()
    })
  }
  return { ...host, sync: host.refresh, controller, view, signIn, status, refresh, reopen }
}
