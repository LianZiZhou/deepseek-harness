// @vitest-environment jsdom
/** The providers page: rows, one provider's page with its staged save, the add gallery, and navigation between them. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Schema from '@deepseek-ai/schemastery'
import { Context } from '@deepseek-ai/cordis'
import { bindSnapshotSelector, RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { CredentialInfo, LlmConfigurableProvider, SettingsNamespaceView } from '@deepseek-ai/dsh-api-remotes/client'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { SettingsDescribeMirror } from '@deepseek-ai/dsh-client-ui-settings/src/client/settings-mirror.ts'
import { en } from '../src/client/locales.ts'
import type { ModelsKey } from '../src/client/locales.ts'
import { createModelsOperations } from '../src/client/operations.ts'
import { ProviderMark } from '../src/client/ProviderMark.tsx'
import { providerCategory } from '../src/client/provider-groups.ts'
import { ProvidersPanel } from '../src/client/ProvidersPanel.tsx'
import type { ProvidersView } from '../src/client/ProvidersPanel.tsx'
import { SignInStore } from '../src/client/sign-in-store.ts'
import { ModelsSettingsStore } from '../src/client/store.ts'
import { settingsSchema } from './settings-schema.client.ts'

afterEach(cleanup)

const t = (key: ModelsKey): string => en[key]

const PiAiConfig = Schema.object({
  providers: Schema.dict(Schema.object({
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

/** A Host that keeps the settings it is sent, so the page reads back what it wrote. */
function scriptedHost(options: { writable?: boolean; failRead?: () => boolean } = {}) {
  const providers = structuredClone(PROVIDERS)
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
  const remote = {
    llm: {
      listProviders: () => Promise.resolve(options.failRead?.() === true
        ? { ok: false as const, error: new RemoteError('gateway/internal', 'host is gone', {}) }
        : { ok: true as const, value: Object.keys(providers).map(id => ({ id, name: id })) }),
      listConfigurableProviders: () => Promise.resolve({ ok: true as const, value: directory(providers) }),
      discoverModels: () => Promise.resolve({ ok: true as const, value: [] }),
    },
    settings: {
      describe: () => Promise.resolve({ ok: true as const, value: { writable: options.writable ?? true, namespaces: view() } }),
      mutate,
    },
    credentials: {
      describe: (refs: string[]) => Promise.resolve({
        ok: true as const, value: Object.fromEntries(refs.map(ref => [ref, CREDENTIALS[ref] ?? { configured: false, writable: true }])),
      }),
      set: vi.fn(() => Promise.resolve({ ok: true as const, value: undefined })),
      unset: vi.fn(() => Promise.resolve({ ok: true as const, value: undefined })),
    },
    models: {},
  }
  return { remote, mutate, write, providers }
}

async function mount(options: Parameters<typeof scriptedHost>[0] & { view?: ProvidersView; load?: boolean } = {}) {
  const host = scriptedHost(options)
  const ctx = Object.assign(new Context(), { remote: host.remote }) as ConstructorParameters<typeof ModelsSettingsStore>[0]
  const mirror = new SettingsDescribeMirror(ctx)
  const controller = new ModelsSettingsStore(ctx, settingsSchema, mirror)
  if (options.load !== false) await controller.load()
  const view = createSnapshotStore<ProvidersView>(options.view ?? { page: 'list' })
  const flow = {
    key: 'llm-pi-ai/anthropic', label: 'Anthropic', inFlight: false,
    methods: [{ id: 'oauth', label: 'Sign in with Claude' }, { id: 'api-key', label: 'API key' }],
  }
  const signIn = new SignInStore({ list: () => Promise.resolve({ ok: true, value: [flow] }) } as never)
  render(
    <ProvidersPanel
      controller={controller} signIn={signIn} operations={createModelsOperations(ctx)} schema={settingsSchema} t={t}
      useSnapshot={bindSnapshotSelector(controller.store)} useView={bindSnapshotSelector(view)} openView={(next) => { view.set(next) }}
    />,
  )
  /** Re-read the settings, as the pushed invalidation of a change elsewhere does. */
  const refresh = async (): Promise<void> => {
    await act(async () => {
      await mirror.load()
      await controller.load()
    })
  }
  return { ...host, controller, view, refresh }
}

function click(name: string | RegExp): void {
  fireEvent.click(screen.getByRole('button', { name }))
}

/** The text of each configured provider's row, cell by cell. */
function rowTexts(): string[] {
  return screen.getAllByRole('listitem').map(row => row.textContent ?? '')
}

describe('provider rows', () => {
  it('states endpoint, models, cache lifetime, and credential for every configured provider', async () => {
    await mount()
    expect(rowTexts()).toEqual([
      'DeepSeekapi.deepseek.com2 modelsAutomatic cacheEnvironment variable',
      'Anthropicapi.anthropic.com12 modelsCache 5 minutessk-a…4f2a',
      'Googlegenerativelanguage.googleapis.com25 modelsAutomatic cacheAPI key missing',
      'My relayCustomrelay.example1 modelno model answersCache 45 minutesNo key',
    ].map(text => expect.stringContaining(text) as string))
  })

  it('returns the keyboard to the row whose page was left', async () => {
    await mount()
    click(/^Anthropic/)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Anthropic')
    click(en.providers)
    expect(document.activeElement?.textContent).toContain('Anthropic')
  })

  it('reports a failed first read and reads again on request', async () => {
    let failing = true
    await mount({ failRead: () => failing })
    expect(screen.getByText('host is gone')).toBeTruthy()
    failing = false
    click(en.retry)
    await waitFor(() => { expect(screen.getByRole('button', { name: /^Anthropic/ })).toBeTruthy() })
  })

  it('keeps the rows it has when a later read fails', async () => {
    let failing = false
    const { controller } = await mount({ failRead: () => failing })
    failing = true
    await act(() => controller.load())
    expect(screen.getByRole('alert').textContent).toContain('host is gone')
    expect(screen.getByRole('button', { name: /^Anthropic/ })).toBeTruthy()
  })

  it('reads the directory when it is first shown', async () => {
    await mount({ load: false })
    await waitFor(() => { expect(screen.getByRole('button', { name: /^Anthropic/ })).toBeTruthy() })
  })
})

describe('one provider’s page', () => {
  it('saves a cache lifetime and stays on the page', async () => {
    const { mutate, providers } = await mount({ view: { page: 'provider', provider: 'anthropic' } })
    expect(screen.queryByRole('button', { name: en.apply })).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: '1 hour' }))
    expect(screen.getByText('Unsaved changes: 1')).toBeTruthy()
    click(en.apply)
    await waitFor(() => { expect(screen.queryByRole('button', { name: en.apply })).toBeNull() })
    expect(mutate).toHaveBeenCalledWith('llm-pi-ai', [{ op: 'set', path: ['providers', 'anthropic', 'cacheRetention'], value: 'long' }], 3)
    expect(providers['anthropic']).toEqual({ apiKeyEnv: 'ANTHROPIC_API_KEY', cacheRetention: 'long' })
    expect(screen.getByRole('alert').textContent).toBe(en.providerSaved)
    expect(screen.getByRole('radio', { name: '1 hour' }).getAttribute('aria-checked')).toBe('true')
    // The next save is written against the revision the last one produced.
    fireEvent.click(screen.getByRole('radio', { name: 'Off' }))
    click(en.apply)
    await waitFor(() => { expect(providers['anthropic']).toMatchObject({ cacheRetention: 'none' }) })
  })

  it('drops the staged changes on cancel', async () => {
    const { mutate } = await mount({ view: { page: 'provider', provider: 'anthropic' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Off' }))
    fireEvent.change(screen.getByRole('textbox', { name: en.baseUrl }), { target: { value: 'https://proxy.example' } })
    expect(screen.getByText('Unsaved changes: 2')).toBeTruthy()
    click(en.cancel)
    expect(screen.getByRole('radio', { name: /5 minutes/ }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: en.baseUrl }).value).toBe('')
    expect(screen.queryByRole('button', { name: en.apply })).toBeNull()
    expect(mutate).not.toHaveBeenCalled()
  })

  it('refuses an invalid lifetime or request option and shows the field at fault', async () => {
    const { mutate } = await mount({ view: { page: 'provider', provider: 'anthropic' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Custom' }))
    fireEvent.change(screen.getByRole('textbox', { name: en.cacheCustomAmount }), { target: { value: '0' } })
    click(en.apply)
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: en.cacheCustomAmount }))
    fireEvent.click(screen.getByRole('radio', { name: /5 minutes/ }))
    const images = screen.getByRole('region', { name: en.optionsImages })
    const toggle = within(images).getByRole('button', { name: en.optionsImages })
    fireEvent.click(toggle)
    fireEvent.change(within(images).getByRole('textbox', { name: en.optionMaxImages }), { target: { value: 'few' } })
    fireEvent.click(toggle)
    click(en.apply)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(within(images).getByRole('textbox', { name: en.optionMaxImages }))
    expect(mutate).not.toHaveBeenCalled()
  })

  it('follows a change made elsewhere until it holds one of its own', async () => {
    const { write, refresh, mutate } = await mount({ view: { page: 'provider', provider: 'anthropic' } })
    write([{ op: 'set', path: ['providers', 'anthropic', 'cacheRetention'], value: 'long' }])
    await refresh()
    expect(screen.getByRole('radio', { name: '1 hour' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('radio', { name: 'Off' }))
    write([{ op: 'set', path: ['providers', 'anthropic', 'cacheRetention'], value: '45m' }])
    await refresh()
    expect(screen.getByRole('radio', { name: 'Off' }).getAttribute('aria-checked')).toBe('true')
    click(en.apply)
    await waitFor(() => { expect(screen.getByText(en.conflict)).toBeTruthy() })
    expect(mutate).toHaveBeenCalledTimes(1)
    click(en.cancel)
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: en.cacheCustomAmount }).value).toBe('45')
  })

  it('asks before a staged change is lost to another page', async () => {
    const { view } = await mount({ view: { page: 'provider', provider: 'anthropic' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Off' }))
    click(en.providers)
    const dialog = screen.getByRole('dialog', { name: en.leaveTitle })
    fireEvent.click(within(dialog).getByRole('button', { name: en.leaveStay }))
    expect(screen.getByRole('radio', { name: 'Off' }).getAttribute('aria-checked')).toBe('true')
    click('Anthropic')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Google' }))
    click(en.leaveDiscard)
    expect(view.getSnapshot()).toEqual({ page: 'provider', provider: 'google' })
    expect(screen.getByText(en.cacheHintAutomatic)).toBeTruthy()
    expect(screen.queryByRole('radiogroup')).toBeNull()
  })

  it('offers the provider’s sign-in beside its key', async () => {
    await mount({ view: { page: 'provider', provider: 'anthropic' } })
    await waitFor(() => { expect(screen.getByRole('button', { name: 'Sign in with Claude' })).toBeTruthy() })
    expect(screen.queryByRole('button', { name: 'API key' })).toBeNull()
  })

  it('deletes the provider after a confirmation and returns to the list', async () => {
    const { providers, view } = await mount({ view: { page: 'provider', provider: 'relay' } })
    expect(screen.getByRole('alert').textContent).toBe('no model answers')
    click(en.providerActions)
    fireEvent.click(screen.getByRole('menuitem', { name: en.providerDelete }))
    click('Delete My relay (relay)')
    await waitFor(() => { expect(view.getSnapshot()).toEqual({ page: 'list' }) })
    expect(providers['relay']).toBeUndefined()
    expect(rowTexts()).toHaveLength(3)
  })

  it('opens the configuration guide from its actions', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    await mount({ view: { page: 'provider', provider: 'google' } })
    click(en.providerActions)
    fireEvent.click(screen.getByRole('menuitem', { name: en.modelsGuide }))
    expect(open).toHaveBeenCalledWith(en.modelsGuideUrl, '_blank', 'noopener,noreferrer')
    open.mockRestore()
  })

  it('shows the list in place of a provider that is gone', async () => {
    await mount({ view: { page: 'provider', provider: 'removed' } })
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain(en.providers)
  })

  it('locks every field while settings are read-only', async () => {
    await mount({ writable: false, view: { page: 'provider', provider: 'anthropic' } })
    expect(screen.getByText(en.readOnly)).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('radio', { name: 'Off' }).disabled).toBe(true)
  })
})

describe('adding a provider', () => {
  it('groups the shipped providers, searches them, and marks the added ones', async () => {
    await mount({ view: { page: 'add' } })
    const vendor = screen.getByRole('region', { name: en.providerCategoryVendor })
    expect(within(vendor).getByRole('button', { name: /Anthropic/ }).querySelector(`[aria-label="${en.providerAlreadyAdded}"]`)).toBeTruthy()
    const platform = screen.getByRole('region', { name: en.providerCategoryPlatform })
    expect(within(platform).getAllByRole('listitem').map(card => card.textContent)).toEqual(['Amazon Bedrockamazon-bedrock', 'OpenRouteropenrouter.ai'])
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ROUTER' } })
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nothing like it' } })
    expect(screen.getByText(en.providerNoMatch)).toBeTruthy()
  })

  it('opens a card as a page that is not added until it is saved', async () => {
    const { providers, remote } = await mount({ view: { page: 'add' } })
    click(/^OpenRouter/)
    expect(screen.getByText(en.pageNotAdded)).toBeTruthy()
    fireEvent.change(screen.getByLabelText(en.keyInput), { target: { value: 'sk-or-1' } })
    click(en.pageAdd)
    await waitFor(() => { expect(screen.queryByText(en.pageNotAdded)).toBeNull() })
    expect(providers['openrouter']).toEqual({ apiKeyEnv: 'OPENROUTER_API_KEY' })
    expect(remote.credentials.set).toHaveBeenCalledWith('OPENROUTER_API_KEY', 'sk-or-1')
    expect(screen.getByRole('alert').textContent).toBe('Added OpenRouter')
  })

  it('returns to the gallery when a new provider is given up', async () => {
    const { view, mutate } = await mount({ view: { page: 'provider', provider: 'openrouter' } })
    click(en.cancel)
    expect(view.getSnapshot()).toEqual({ page: 'add' })
    expect(mutate).not.toHaveBeenCalled()
  })

  it('declares a custom endpoint and opens its page', async () => {
    const { view, providers } = await mount({ view: { page: 'add' } })
    click(new RegExp(`^${en.providerCustom}`))
    fireEvent.change(screen.getByRole('textbox', { name: en.customRoute }), { target: { value: 'acme' } })
    // Typed values are a draft like any other.
    click(en.providerAddTitle)
    click(en.leaveStay)
    fireEvent.change(screen.getByRole('textbox', { name: en.baseUrl }), { target: { value: 'https://acme.example/v1' } })
    click(en.addModel)
    fireEvent.change(screen.getByRole('textbox', { name: `${en.modelId} 1` }), { target: { value: 'acme-1' } })
    click(en.create)
    await waitFor(() => { expect(view.getSnapshot()).toEqual({ page: 'provider', provider: 'acme' }) })
    expect(providers['acme']).toMatchObject({ api: 'openai-completions', baseURL: 'https://acme.example/v1' })
  })

  it('returns to the gallery when the custom form is cancelled', async () => {
    const { view } = await mount({ view: { page: 'custom' } })
    click(en.cancel)
    expect(view.getSnapshot()).toEqual({ page: 'add' })
  })
})

describe('provider identity', () => {
  it('files subscriptions, platforms, and vendors apart, regional variants included', () => {
    expect(['openai-codex', 'qwen-token-plan-cn', 'zai-coding-cn'].map(providerCategory)).toEqual(['subscription', 'subscription', 'subscription'])
    expect(['google-vertex', 'cloudflare-workers-ai', 'opencode'].map(providerCategory)).toEqual(['platform', 'platform', 'platform'])
    expect(['google', 'moonshotai-cn', 'something-new'].map(providerCategory)).toEqual(['vendor', 'vendor', 'vendor'])
  })

  it('draws a shipped vendor’s logo and a letter for everyone else', () => {
    const tile = (provider: string, declared: boolean) => {
      const { container } = render(<ProviderMark entry={{ provider, displayName: provider, declared }} />)
      return container.textContent
    }
    expect(tile('google-vertex', false)).toBe('')
    expect(tile('openai-relay', true)).toBe('O')
    expect(tile('ant-ling', false)).toBe('A')
  })
})
