import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { familyPath, ModelCatalogIndex, MODELS_DEV_DOCUMENT, modelVersion, normalizedModelId, trimApiDocument, type ModelsDevDocument } from '../src/catalog.ts'
import { ModelCatalogError } from '../src/error.ts'
import { BUNDLED_DOCUMENT } from '../src/snapshot.generated.ts'

/** The providers whose listings the tests keep; `missing` is one models.dev does not know. */
const LISTINGS = new Set(['anthropic', 'amazon-bedrock', 'acme-gateway', 'venice', 'missing'])
const API: unknown = JSON.parse(readFileSync(new URL('fixtures/api-small.json', import.meta.url), 'utf8'))

function documentOf(complete: boolean): ModelsDevDocument {
  const trimmed = trimApiDocument(API, { complete, listings: LISTINGS })
  return {
    format: 2, source: 'https://models.dev/api.json', retrievedAt: '2026-12-20T00:00:00.000Z', checkedAt: '2026-12-20T00:00:00.000Z',
    models: trimmed.models, providers: trimmed.providers, parameters: trimmed.parameters, listings: trimmed.listings,
  }
}

describe('trimApiDocument', () => {
  it('keeps canonical models and only the provider spellings their canonical ids cannot recover', () => {
    const trimmed = trimApiDocument(API, { complete: true, listings: LISTINGS })
    expect(Object.keys(trimmed.models)).toEqual([
      'acme/mystery', 'acme/mystery-v2',
      'anthropic/claude-haiku-4-5-20251001', 'anthropic/claude-haiku-5-5', 'anthropic/claude-opus-5', 'anthropic/claude-sonnet-5', 'anthropic/claude-sonnet-5-5',
      'openai/gpt-5', 'openai/gpt-oss-120b',
    ])
    expect(trimmed.providers).toEqual({
      'amazon-bedrock': { 'us.anthropic.claude-sonnet-5-5': 'anthropic/claude-sonnet-5-5' },
      venice: { 'grok-4-20': ['Grok 4.20', 'grok', '2026-02-01'] },
    })
    expect(trimmed.skipped).toBe(1)
  })

  it("takes the vendor's own record, otherwise the shared name without reseller qualifiers", () => {
    const { models } = trimApiDocument(API, { complete: true, listings: LISTINGS })
    expect(models['anthropic/claude-sonnet-5-5']).toEqual(['Claude Sonnet 5.5', 'claude-sonnet', '2026-09-28'])
    expect(models['acme/mystery']).toEqual(['Mystery', null, '2026-01-01'])
    expect(models['acme/mystery-v2']).toEqual(['Mystery V2', 'mystery', '2026-03-01'])
  })

  it('leaves provider-only models out of the bundled form', () => {
    expect(trimApiDocument(API, { complete: false, listings: new Set() }).providers).toEqual({
      'amazon-bedrock': { 'us.anthropic.claude-sonnet-5-5': 'anthropic/claude-sonnet-5-5' },
    })
  })

  it('keeps the parameters of models an agent can use, taking a canonical model\'s from its vendor', () => {
    const { parameters, listings } = trimApiDocument(API, { complete: true, listings: LISTINGS })
    expect(parameters).toEqual({
      'acme/mystery': [64_000, 8_000, false, false],
      'anthropic/claude-haiku-5-5': [400_000, 64_000, true, true],
      'anthropic/claude-sonnet-5-5': [1_000_000, 128_000, true, ['low', 'medium', 'high', 'xhigh', 'max']],
    })
    expect(Object.keys(listings.anthropic ?? {})).toEqual(['claude-sonnet-5-5', 'claude-haiku-5-5'])
    expect(listings['amazon-bedrock']).toEqual({
      'us.anthropic.claude-sonnet-5-5': ['Claude Sonnet 5.5 (US)', 'claude-sonnet', '2026-09-28', 1_000_000, 64_000, true, ['low', 'medium', 'high']],
    })
    // A deprecated model, one without an output limit, and one without limits supply nothing.
    expect(listings['acme-gateway']).toEqual({ mystery: ['Mystery (Acme)', null, '2026-01-01', 64_000, 8_000, false, false] })
    expect(listings.missing).toEqual({})
    // openrouter lists models but nobody keeps its listing.
    expect(listings.openrouter).toBeUndefined()
    expect(trimApiDocument(API, { complete: false, listings: new Set() })).toMatchObject({ parameters: {}, listings: {} })
  })

  it('rejects a value that is not a provider map, naming the offending path', () => {
    expect(() => trimApiDocument([], { complete: true, listings: LISTINGS })).toThrow(ModelCatalogError)
    try {
      trimApiDocument({ anthropic: { models: 3 } }, { complete: true, listings: LISTINGS })
      expect.unreachable()
    } catch (error) {
      expect(error).toMatchObject({ code: 'MODEL_CATALOG_INVALID_DOCUMENT', path: '$.anthropic.models' })
    }
  })
})

describe('model id helpers', () => {
  it('normalizes case, a vendor prefix, and dots', () => {
    expect(normalizedModelId('Anthropic/Claude-Haiku-5.5')).toBe('claude-haiku-5-5')
  })

  it('reads versions from names, then ids, skipping sizes and dates', () => {
    expect(modelVersion('Claude Sonnet 5.5', 'claude-sonnet-5-5')).toBe('5.5')
    expect(modelVersion('GPT-5', 'gpt-5')).toBe('5')
    expect(modelVersion('Claude Haiku 4.5 (latest)', 'claude-haiku-4-5')).toBe('4.5')
    expect(modelVersion('Qwen3.5 0.8B', 'qwen3.5-0.8b')).toBe('3.5')
    expect(modelVersion('Muse Image 1.0', 'muse-image-1.0')).toBe('1')
    expect(modelVersion('Grok 4.20', 'grok-4-20')).toBe('4.20')
    expect(modelVersion('Daybreak Blue', 'gpt-5.6-sol')).toBe('5.6')
    expect(modelVersion('Haiku', 'claude-3-5-haiku-20241022')).toBe('3.5')
    expect(modelVersion('gpt-oss-120b', 'gpt-oss-120b')).toBeUndefined()
    expect(modelVersion('Mistral Large', 'mistral-large-2512')).toBeUndefined()
  })

  it('lists family prefixes outermost first', () => {
    expect(familyPath('gemini-flash-lite')).toEqual(['gemini', 'gemini-flash', 'gemini-flash-lite'])
    expect(familyPath('grok')).toEqual(['grok'])
  })
})

describe('ModelCatalogIndex', () => {
  const index = new ModelCatalogIndex(documentOf(true))

  it('groups canonical models vendor, family, version, model', () => {
    const anthropic = index.hierarchy.vendors.find(vendor => vendor.vendor === 'anthropic')!
    expect(anthropic.families.map(family => family.family)).toEqual(['claude'])
    const claude = anthropic.families[0]!
    expect(claude.versions).toEqual([])
    expect(claude.families.map(family => family.family)).toEqual(['claude-haiku', 'claude-opus', 'claude-sonnet'])
    const haiku = claude.families[0]!
    expect(haiku.versions.map(version => [version.version, version.models.map(model => model.canonicalId)])).toEqual([
      ['5.5', ['anthropic/claude-haiku-5-5']],
      ['4.5', ['anthropic/claude-haiku-4-5-20251001']],
    ])
    expect(index.hierarchy.vendors.map(vendor => vendor.vendor)).toEqual(['acme', 'anthropic', 'openai'])
  })

  it('places unversioned models last and family-less models on the vendor', () => {
    const openai = index.hierarchy.vendors.find(vendor => vendor.vendor === 'openai')!
    const gpt = openai.families[0]!
    expect(gpt.versions.map(version => version.version)).toEqual(['5'])
    expect(gpt.families[0]!.versions).toEqual([{ models: [expect.objectContaining({ id: 'gpt-oss-120b' })] }])
    const acme = index.hierarchy.vendors.find(vendor => vendor.vendor === 'acme')!
    expect(acme.models.map(model => model.id)).toEqual(['mystery'])
  })

  it('resolves a provider listing, a canonical id, and a normalized spelling', () => {
    expect(index.lookup({ provider: 'amazon-bedrock', model: 'us.anthropic.claude-sonnet-5-5' })).toMatchObject({
      matchedBy: 'provider-model', entry: { canonicalId: 'anthropic/claude-sonnet-5-5', vendor: 'anthropic', familyPath: ['claude', 'claude-sonnet'], version: '5.5' },
    })
    expect(index.lookup({ provider: 'my-gateway', model: 'anthropic/claude-opus-5' })).toMatchObject({ matchedBy: 'canonical-id', entry: { id: 'claude-opus-5' } })
    expect(index.lookup({ provider: 'anthropic', model: 'claude-opus-5' })).toMatchObject({ matchedBy: 'canonical-id' })
    expect(index.lookup({ provider: 'my-gateway', model: 'Claude-Haiku-5.5' })).toMatchObject({ matchedBy: 'normalized-id', entry: { id: 'claude-haiku-5-5' } })
    expect(index.lookup({ provider: 'venice', model: 'grok-4-20' })).toMatchObject({
      matchedBy: 'provider-model', entry: { provider: 'venice', id: 'grok-4-20', familyPath: ['grok'], version: '4.20' },
    })
    expect(index.lookup({ provider: 'my-gateway', model: 'grok-4.20' })).toMatchObject({ matchedBy: 'normalized-id', entry: { provider: 'venice' } })
    expect(index.lookup({ provider: 'my-gateway', model: 'unknown-model' })).toBeUndefined()
  })

  it('answers with parameters and lists the models of one provider', () => {
    expect(index.lookup({ provider: 'my-gateway', model: 'claude-sonnet-5.5' })?.entry.parameters).toEqual({
      contextWindow: 1_000_000, maxTokens: 128_000, image: true, reasoning: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    })
    expect(index.lookup({ provider: 'venice', model: 'grok-4-20' })?.entry.parameters).toEqual({
      contextWindow: 256_000, maxTokens: 32_000, image: false, reasoning: false,
    })
    expect(index.lookup({ provider: 'openai', model: 'gpt-5' })?.entry).not.toHaveProperty('parameters')
    expect(index.listings('anthropic')).toEqual([
      expect.objectContaining({ id: 'claude-sonnet-5-5', releaseDate: '2026-09-28', family: 'claude-sonnet', contextWindow: 1_000_000 }),
      { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', family: 'claude-haiku', releaseDate: '2026-10-07', contextWindow: 400_000, maxTokens: 64_000, image: true, reasoning: true },
    ])
    expect(index.listings('unknown')).toEqual([])
  })

  it("prefers the route provider's own canonical model among normalized candidates", () => {
    const document: ModelsDevDocument = {
      ...documentOf(true),
      models: { 'alpha/shared-1': ['Shared 1', null, null], 'beta/shared-1': ['Shared 1', null, null] },
      providers: {},
    }
    const ambiguous = new ModelCatalogIndex(document)
    expect(ambiguous.lookup({ provider: 'beta', model: 'SHARED-1' })?.entry.canonicalId).toBe('beta/shared-1')
    expect(ambiguous.lookup({ provider: 'gamma', model: 'SHARED-1' })?.entry.canonicalId).toBe('alpha/shared-1')
  })
})

describe('bundled document', () => {
  it('is a valid format-2 document with canonical models only in its provider rows', () => {
    expect(MODELS_DEV_DOCUMENT.safeParse(BUNDLED_DOCUMENT).success).toBe(true)
    const rows = Object.values(BUNDLED_DOCUMENT.providers).flatMap(provider => Object.values(provider))
    expect(rows.every(row => typeof row === 'string' && row in BUNDLED_DOCUMENT.models)).toBe(true)
    expect(new ModelCatalogIndex(BUNDLED_DOCUMENT).lookup({ provider: 'anthropic', model: 'claude-sonnet-5-5' })?.entry.name).toBe('Claude Sonnet 5.5')
  })
})
