import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { RemoteError, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import type { CanonicalModelId, ModelCatalogEntry, ModelCatalogHierarchy } from '@deepseek-ai/dsh-api-remotes/client'
import { PromptPresetModelsDevController } from '../src/client/models-dev-store.ts'
import {
  catalogSearchIndex, chipParts, familyName, familySelector, filterHierarchy, matchBlocker, modelSelector, nodePick,
  selectorBlocker, selectorCovers, selectorFromFields, sharedScopes, toggleSelector, vendorSelector, versionSelector,
  withScopes,
} from '../src/client/match-model.ts'

const entry = (id: string, name: string, family: string, version: string): ModelCatalogEntry => ({
  canonicalId: `anthropic/${id}` as CanonicalModelId,
  vendor: 'anthropic',
  id,
  name,
  family,
  familyPath: family.split('-').map((_, i, parts) => parts.slice(0, i + 1).join('-')),
  version,
})
const HAIKU = entry('claude-haiku-4-5', 'Claude Haiku 4.5', 'claude-haiku', '4.5')
const SONNET = entry('claude-sonnet-5-5', 'Claude Sonnet 5.5', 'claude-sonnet', '5.5')
const HIERARCHY: ModelCatalogHierarchy = {
  retrievedAt: '2026-12-01T00:00:00.000Z',
  vendors: [{
    vendor: 'anthropic',
    models: [],
    families: [{
      family: 'claude',
      versions: [],
      families: [
        { family: 'claude-haiku', families: [], versions: [{ version: '4.5', models: [HAIKU] }] },
        { family: 'claude-sonnet', families: [], versions: [{ version: '5.5', models: [SONNET] }] },
      ],
    }],
  }],
}

describe('selectors of the models.dev tree', () => {
  it('reads a node as picked, covered by a broader pick, or free', () => {
    const haikuFacts = { vendor: 'anthropic', familyPath: ['claude', 'claude-haiku'] }
    expect(nodePick(familySelector('claude-haiku'), haikuFacts, [familySelector('claude-haiku')])).toBe('picked')
    expect(nodePick(familySelector('claude-haiku'), haikuFacts, [vendorSelector('Anthropic')])).toBe('covered')
    expect(nodePick(familySelector('claude-haiku'), haikuFacts, [familySelector('claude')])).toBe('covered')
    // A version pick does not cover the family, which also holds other versions.
    expect(nodePick(familySelector('claude-haiku'), haikuFacts, [versionSelector('claude', '4')])).toBe('free')
    expect(selectorCovers(versionSelector('claude', '4'), { ...haikuFacts, version: '4.5' })).toBe(true)
    expect(selectorCovers({ model: 'claude-haiku-*' }, { ...haikuFacts, version: '4.5', entry: HAIKU })).toBe(true)
    expect(selectorCovers({ model: 'anthropic/claude-haiku-4-5' }, { ...haikuFacts, version: '4.5', entry: HAIKU })).toBe(true)
    expect(selectorCovers({ model: 'gpt-*' }, { ...haikuFacts, version: '4.5', entry: HAIKU })).toBe(false)
    expect(selectorCovers({ model: 'claude-*' }, haikuFacts)).toBe(false)
    expect(selectorCovers(vendorSelector('openai'), haikuFacts)).toBe(false)
  })

  it('toggles a node\'s selector with the editor\'s scopes, keeping the others in order', () => {
    const picked = toggleSelector([vendorSelector('openai')], modelSelector(HAIKU), ['main'])
    expect(picked).toEqual([{ vendor: 'openai' }, { model: 'claude-haiku-4-5', scopes: ['main'] }])
    expect(toggleSelector(picked, { model: 'CLAUDE-HAIKU-4-5' }, ['main'])).toEqual([{ vendor: 'openai' }])
    expect(withScopes({ family: 'claude', scopes: ['main'] }, ['main', 'subagent'])).toEqual({ family: 'claude' })
  })

  it('shares the scopes of every selector, reading none as every agent', () => {
    expect(sharedScopes([])).toEqual(['main', 'subagent'])
    expect(sharedScopes([{ family: 'claude', scopes: ['subagent'] }])).toEqual(['subagent'])
    expect(sharedScopes([{ family: 'claude', scopes: ['subagent'] }, { vendor: 'openai' }])).toEqual(['main', 'subagent'])
  })

  it('names families as products and splits a selector into chip parts', () => {
    expect(familyName('claude-haiku')).toBe('Claude Haiku')
    expect(familyName('gpt-4o')).toBe('GPT 4o')
    expect(chipParts({ vendor: 'anthropic', family: 'claude', version: ' >=5 <6 ' })).toEqual([
      { kind: 'family', value: 'Claude' },
      { kind: 'version', value: '>=5 <6', range: true },
    ])
    expect(chipParts({ vendor: 'openai', model: 'gpt-*' })).toEqual([
      { kind: 'vendor', value: 'openai' },
      { kind: 'model', value: 'gpt-*' },
    ])
  })

  it('judges a typed selector before it joins the list, and a stored list before saving', () => {
    expect(selectorFromFields({ vendor: ' ', family: ' claude ', version: '', model: '' })).toEqual({ family: 'claude' })
    expect(selectorBlocker({})?.key).toBe('match.error.empty')
    expect(selectorBlocker({ version: 'next' })?.key).toBe('match.error.version')
    expect(selectorBlocker({ version: '5.5' })).toBeUndefined()
    expect(matchBlocker([{ family: 'claude' }, { version: 'x' }])?.key).toBe('match.error.version')
    expect(matchBlocker([{ family: 'claude', version: '>=5' }])).toBeUndefined()
  })

  it('narrows the tree to search hits and keeps the path to each', () => {
    const index = catalogSearchIndex(HIERARCHY)
    expect(filterHierarchy(HIERARCHY, index, ' ')).toBe(HIERARCHY.vendors)
    const [vendor] = filterHierarchy(HIERARCHY, index, 'sonnet 5.5')
    expect(vendor?.families[0]?.families.map(family => family.family)).toEqual(['claude-sonnet'])
    expect(filterHierarchy(HIERARCHY, index, 'gemini')).toEqual([])
  })
})

type Answer<T> = { ok: true; value: T } | { ok: false; error: RemoteError }

describe('the models.dev catalog controller', () => {
  const status = {
    source: 'downloaded' as const, url: 'https://models.dev/api.json', retrievedAt: '2026-12-01T00:00:00.000Z',
    checkedAt: '2026-12-02T00:00:00.000Z', modelCount: 2, networkEnabled: true, refreshing: false,
  }
  function bench(options: { missing?: boolean; failHierarchy?: boolean; refuseRefresh?: boolean } = {}) {
    const ctx = new Context()
    const calls: string[] = []
    const missing = new RemoteError('gateway/invocation-unavailable', 'no catalog', { endpoint: 'modelCatalog.status' })
    const modelCatalog = {
      status: (): Promise<Answer<typeof status>> => {
        calls.push('status')
        return Promise.resolve(options.missing === true ? { ok: false, error: missing } : { ok: true, value: status })
      },
      hierarchy: (): Promise<Answer<ModelCatalogHierarchy>> => {
        calls.push('hierarchy')
        return Promise.resolve(options.failHierarchy === true
          ? { ok: false, error: new RemoteError('gateway/internal', 'broken', {}) }
          : { ok: true, value: HIERARCHY })
      },
      refresh: () => {
        calls.push('refresh')
        return Promise.resolve(options.refuseRefresh === true
          ? { ok: false as const, error: new RemoteError('model-catalog/refresh-disabled', 'refresh is disabled', {}) }
          : { ok: true as const, value: { outcome: 'updated' as const, status } })
      },
    }
    const remote = new TestRemote(ctx, {})
    Object.assign(remote, { modelCatalog })
    return { controller: new PromptPresetModelsDevController(ctx), calls }
  }

  it('reads once on demand, re-reads only after it was shown, and forgets on reset', async () => {
    const { controller, calls } = bench()
    controller.invalidate()
    expect(calls).toEqual([])
    controller.ensure()
    controller.ensure()
    await Promise.resolve()
    await Promise.resolve()
    expect(controller.store.getSnapshot()).toMatchObject({ status: 'ready', hierarchy: HIERARCHY, catalog: status })
    expect(calls).toEqual(['status', 'hierarchy'])
    controller.reset()
    expect(controller.store.getSnapshot().status).toBe('idle')
  })

  it('answers unavailable without a mounted catalog, and reports any other failure', async () => {
    const missing = bench({ missing: true })
    await missing.controller.load()
    expect(missing.controller.store.getSnapshot()).toMatchObject({ status: 'unavailable', failure: null })
    const broken = bench({ failHierarchy: true })
    await broken.controller.load()
    expect(broken.controller.store.getSnapshot()).toMatchObject({ status: 'error', failure: 'broken' })
  })

  it('refreshes and re-reads, or keeps the served tree with the Host\'s refusal', async () => {
    const ok = bench()
    await ok.controller.refresh()
    expect(ok.calls).toEqual(['refresh', 'status', 'hierarchy'])
    expect(ok.controller.store.getSnapshot()).toMatchObject({ refreshing: false, refreshed: 'updated' })

    const refused = bench({ refuseRefresh: true })
    await refused.controller.load()
    await refused.controller.refresh()
    expect(refused.controller.store.getSnapshot()).toMatchObject({
      status: 'ready', hierarchy: HIERARCHY, refreshing: false, failure: 'refresh is disabled',
    })
  })

  it('settles nothing after disposal', async () => {
    const { controller, calls } = bench()
    controller.dispose()
    await controller.load()
    await controller.refresh()
    expect(calls).toEqual([])
  })
})
