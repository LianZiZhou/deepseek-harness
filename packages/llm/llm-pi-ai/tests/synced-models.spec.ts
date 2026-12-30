import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Api, Model } from '@earendil-works/pi-ai'
import { Context } from '@deepseek-ai/cordis'
import LocalCredentialProvider from '@deepseek-ai/dsh-credentials-local'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import ModelCatalog from '@deepseek-ai/dsh-model-catalog-models-dev'
import type { ModelCatalogListing } from '@deepseek-ai/dsh-model-catalog-models-dev'
import { catalogModels, resolveRouteModels } from '../src/catalog.ts'
import { resolveProfiles } from '../src/config.ts'
import type { Options } from '../src/config.ts'
import * as LlmPiAi from '../src/index.ts'
import { modelsDevParameters, reasoningOf, syncedModels } from '../src/synced-models.ts'
import type { ModelsDevSource } from '../src/synced-models.ts'

const contexts: Context[] = []
const dirs: string[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.unstubAllGlobals()
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

const model = (id: string, extra: Partial<Model<Api>> = {}): [string, Model<Api>] => [id, {
  id, name: id, api: 'openai-responses', provider: 'maker', baseUrl: 'https://maker.example/v1', reasoning: true, input: ['text'],
  cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000, maxTokens: 100, ...extra,
}]
const listing = (id: string, releaseDate: string, extra: Partial<ModelCatalogListing> = {}): ModelCatalogListing => ({
  id, name: id.toUpperCase(), family: 'swift', releaseDate, contextWindow: 5000, maxTokens: 500, image: false, reasoning: true, ...extra,
})
const source = (listings: readonly ModelCatalogListing[]): ModelsDevSource => ({ listings: () => listings, lookup: () => null })

describe('syncedModels', () => {
  const installed = new Map([
    model('swift-1', { api: 'openai-completions' }),
    model('swift-2', { thinkingLevelMap: { off: null, xhigh: 'xhigh' }, compat: { supportsStrictMode: false } }),
  ])

  it('builds a later model from the newest installed model of its family', () => {
    const { known, added } = syncedModels('maker', installed, source([
      listing('swift-1', '2026-01-01'), listing('swift-2', '2026-05-01'), listing('swift-3', '2026-09-01', { image: true }),
    ]))
    expect(added).toEqual(['swift-3'])
    expect(known.get('swift-3')).toEqual({
      ...installed.get('swift-2'), id: 'swift-3', name: 'SWIFT-3', contextWindow: 5000, maxTokens: 500, input: ['text', 'image'],
    })
  })

  it('never lists an installed model, and serves an older or unrelated one only as knowledge or not at all', () => {
    const { known, added } = syncedModels('maker', installed, source([
      listing('swift-2', '2026-05-01', { contextWindow: 9 }), listing('swift-1', '2026-01-01'),
      listing('swift-1-mini', '2026-02-01'), listing('heavy-1', '2026-09-01', { family: 'heavy' }), listing('swift-0', '2025-01-01'),
    ]))
    expect(added).toEqual([])
    // swift-1-mini takes the protocol of swift-1, which is not newer than it; swift-0 predates every installed model.
    expect([...known.values()].map(({ id, api }) => [id, api])).toEqual([['swift-1-mini', 'openai-completions']])
  })

  it('takes thinking levels from effort values only where they match the installed models', () => {
    const efforts = ['none', 'low', 'max']
    const matching = source([
      listing('swift-1', '2026-01-01', { efforts: ['low', 'medium', 'high'] }),
      listing('swift-2', '2026-05-01', { efforts: ['low', 'medium', 'high', 'xhigh'] }),
      listing('swift-3', '2026-09-01', { efforts }),
    ])
    expect(syncedModels('maker', installed, matching).known.get('swift-3')?.thinkingLevelMap).toEqual({
      off: null, medium: null, high: null, xhigh: null, max: 'max',
    })
    const disagreeing = source([
      listing('swift-1', '2026-01-01', { efforts: ['high'] }), listing('swift-2', '2026-05-01'), listing('swift-3', '2026-09-01', { efforts }),
    ])
    expect(syncedModels('maker', installed, disagreeing).known.get('swift-3')?.thinkingLevelMap).toEqual({ off: null, xhigh: 'xhigh' })
  })

  it('adds nothing without a catalog, a listing, or an installed route', () => {
    for (const [route, models, catalog] of [
      ['maker', installed, undefined], ['maker', installed, source([])], ['gateway', new Map(), source([listing('swift-3', '2026-09-01')])],
    ] as const) expect(syncedModels(route, models, catalog)).toEqual({ known: new Map(), added: [] })
  })

  it('asks for a route by its models.dev id', () => {
    const listings = vi.fn(() => [])
    syncedModels('together', installed, { listings, lookup: () => null })
    expect(listings).toHaveBeenCalledWith('togetherai')
  })
})

describe('reasoningOf', () => {
  const parameters = { contextWindow: 1, maxTokens: 1, image: false, reasoning: true }

  it('spells the listed levels and refuses the others', () => {
    expect(reasoningOf({ ...parameters, efforts: ['none', 'low', 'high'] })).toEqual({
      thinkingLevelMap: { off: 'none', minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null },
    })
  })

  it('states nothing without levels', () => {
    expect(reasoningOf(undefined)).toBeUndefined()
    expect(reasoningOf(parameters)).toBeUndefined()
    expect(reasoningOf({ ...parameters, efforts: ['none'] })).toBeUndefined()
    expect(modelsDevParameters('maker', 'swift-3', undefined)).toBeUndefined()
  })
})

/** A models.dev that knows one model by any provider's spelling. */
const knows = (id: string, extra: Partial<ModelCatalogListing>): ModelsDevSource => {
  const { contextWindow, maxTokens, image, reasoning, efforts } = listing(id, '2026-09-01', extra)
  const parameters = { contextWindow, maxTokens, image, reasoning, ...efforts === undefined ? {} : { efforts } }
  return {
    listings: () => [],
    lookup: route => route.model === id ? { matchedBy: 'normalized-id', entry: { id, name: id, familyPath: [], parameters } } : null,
  }
}

describe('a declared route', () => {
  const route = { api: 'openai-completions', baseURL: 'https://gateway.example/v1', syncModels: true }
  const resolved = (extra: object, catalog?: ModelsDevSource): Model<Api> | undefined =>
    resolveProfiles({ gateway: { ...route, models: [{ id: 'swift-3' }], ...extra } }, 'strict', catalog).get('gateway')?.piProvider?.getModels()[0]
  const catalog = knows('swift-3', { image: true, efforts: ['low', 'high'] })

  it('sizes a model that only models.dev describes', () => {
    expect(resolved({}, catalog)).toMatchObject({
      contextWindow: 5000, maxTokens: 500, input: ['text', 'image'], reasoning: true, thinkingLevelMap: { low: 'low', high: 'high', medium: null },
    })
    expect(resolved({})).toMatchObject({ contextWindow: 1_000_000, maxTokens: 128_000, input: ['text'], reasoning: false })
    expect(resolved({ syncModels: false }, catalog)).toMatchObject({ contextWindow: 1_000_000, input: ['text'] })
  })

  it('keeps the entry first and the route defaults as upper bounds', () => {
    expect(resolved({ models: [{ id: 'swift-3', contextWindow: 7000, input: ['text'], reasoningEfforts: false }] }, catalog)).toMatchObject({
      contextWindow: 7000, maxTokens: 500, input: ['text'], reasoning: false,
    })
    expect(resolved({ defaultContextWindow: 2000, defaultMaxTokens: 50 }, catalog)).toMatchObject({ contextWindow: 2000, maxTokens: 50 })
  })
})

describe('an installed route', () => {
  const [newest] = [...catalogModels('openai').values()].filter(({ id }) => id === 'gpt-5.4')
  const catalog = source([listing('gpt-5.4', '2026-07-01', { family: 'gpt' }), listing('gpt-99', '2099-01-01', { family: 'gpt' })])
  const request = { provider: 'openai', defaultContextWindow: 1_000_000, defaultMaxTokens: 128_000, defaultInput: ['text' as const] }

  it('appends later models and takes an override of one', () => {
    expect(newest).toBeDefined()
    const plain = resolveRouteModels(request)
    const synced = resolveRouteModels({ ...request, modelsDev: catalog, modelOverrides: { 'gpt-99': { name: 'Ninety-nine' } } })
    expect(plain.syncedModels.size).toBe(0)
    expect(synced.models.slice(0, -1)).toEqual(plain.models)
    expect(synced.models.at(-1)).toMatchObject({ id: 'gpt-99', name: 'Ninety-nine', api: newest?.api, baseUrl: newest?.baseUrl, contextWindow: 5000 })
    expect([...synced.syncedModels]).toEqual(['gpt-99'])
    expect(() => resolveRouteModels({ ...request, modelOverrides: { 'gpt-99': {} } })).toThrow(/does not describe/)
  })

  it('describes a listed model from models.dev without adding the others', () => {
    const { models } = resolveRouteModels({ ...request, modelsDev: catalog, models: [{ id: 'gpt-99' }] })
    expect(models).toMatchObject([{ id: 'gpt-99', contextWindow: 5000, compat: newest?.compat }])
  })
})

const LISTED = [{ id: 'gpt-5.4', released: '2026-07-01' }, { id: 'gpt-99', released: '2099-01-01' }]

/** models.dev `api.json` with one OpenAI model that pi-ai ships and one it does not. */
const DOCUMENT = {
  openai: { models: Object.fromEntries(LISTED.map(({ id, released }) => [id, {
    id, name: `Listed ${id}`, family: 'gpt', release_date: released, canonical_model_id: `openai/${id}`, tool_call: true, reasoning: true,
    modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 300_000, output: 30_000 },
  }])) },
}

/** The adapter beside the real models.dev catalog, whose downloads answer with `DOCUMENT`. */
async function harness(providers: NonNullable<Options['providers']>): Promise<{ ctx: Context; updated: string[]; file: string }> {
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(Response.json(DOCUMENT))))
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-pi-sync-'))
  dirs.push(dshHome)
  const ctx = new Context()
  contexts.push(ctx)
  const updated: string[] = []
  ctx.on('llm/models-updated', (provider) => { updated.push(provider) })
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(LocalCredentialProvider, { path: join(dshHome, '.credentials.yaml'), watch: false })
  await ctx.credentials.set(credentialRef('KEY'), 'sk-test')
  await ctx.plugin(LlmPiAi, { providers })
  await ctx.plugin(ModelCatalog, { url: 'https://models.dev/api.json', enabled: true, refreshIntervalMs: 0, fetchTimeoutMs: 1000, maxBytes: 1_000_000, dshHome })
  return { ctx, updated, file: ctx.get('modelCatalog')?.file ?? '' }
}

describe('syncing with the models.dev catalog', () => {
  it('downloads the listing of a route that syncs, then serves and marks its added models', async () => {
    const { ctx, updated, file } = await harness({ openai: { apiKeyEnv: 'KEY', syncModels: true }, anthropic: { apiKeyEnv: 'KEY' } })
    await vi.waitFor(() => { expect(updated).toEqual(['openai']) })
    const models = await ctx.llm.listModels('openai')
    expect(models.at(-1)).toEqual({ provider: 'openai', id: 'gpt-99', name: 'Listed gpt-99', inputModalities: ['text', 'image'], badge: { text: 'models.dev', tone: 'neutral' } })
    expect(models.filter(({ badge }) => badge !== undefined)).toHaveLength(1)
    expect(ctx.llm.listConfigurableProviders().find(({ provider }) => provider === 'openai')?.syncedModels).toEqual(['gpt-99'])
    // A model known only from models.dev is described for a route that syncs, and for no other.
    expect(ctx.llm.describeModelDefaults('llm-pi-ai', { provider: 'openai', models: ['gpt-99'] }))
      .toEqual([{ id: 'gpt-99', inputModalities: ['text', 'image'], reasoning: true }])
    expect(ctx.llm.describeModelDefaults('llm-pi-ai', { provider: 'anthropic', models: ['gpt-99'] })).toEqual([{ id: 'gpt-99', reasoning: false }])
    // Only the listing of the route that syncs is stored.
    await vi.waitFor(async () => {
      expect(Object.keys((JSON.parse(await readFile(file, 'utf8')) as { listings: object }).listings)).toEqual(['openai'])
    })
  })

  it('downloads nothing while no route syncs', async () => {
    const { ctx, updated } = await harness({ openai: { apiKeyEnv: 'KEY' } })
    expect((await ctx.llm.listModels('openai')).some(({ id }) => id === 'gpt-99')).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
    expect(updated).toEqual([])
  })
})
