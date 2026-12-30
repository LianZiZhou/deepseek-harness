import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import ModelCatalog, { type Config, type ModelCatalogStatus } from '../src/index.ts'
import { BUNDLED_DOCUMENT } from '../src/snapshot.generated.ts'

const API_TEXT = await readFile(new URL('fixtures/api-small.json', import.meta.url), 'utf8')
const URL_DEFAULT = 'https://models.dev/api.json'

const homes: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })))
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function home(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-model-catalog-'))
  homes.push(dir)
  return dir
}

function config(dshHome: string, overrides: Partial<Config> = {}): Config {
  return { enabled: true, url: URL_DEFAULT, refreshIntervalMs: 0, fetchTimeoutMs: 1000, maxBytes: 1024 * 1024, dshHome, ...overrides }
}

/** Stub the global fetch the service uses; each answer is consumed in order. */
function stubFetch(...answers: (() => Response | Promise<Response>)[]) {
  const fetch = vi.fn((_url: string, _init: RequestInit) => {
    const answer = answers.shift()
    if (answer === undefined) throw new Error('unexpected fetch')
    return Promise.resolve(answer())
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}

async function start(cfg: Config): Promise<{ ctx: Context; catalog: ModelCatalog; updates: ModelCatalogStatus[] }> {
  const ctx = new Context()
  contexts.push(ctx)
  const updates: ModelCatalogStatus[] = []
  ctx.on('model-catalog/updated', (status) => { updates.push(status) })
  await ctx.plugin(ModelCatalog, cfg)
  await vi.waitFor(() => { expect(ctx.get('modelCatalog')).toBeDefined() })
  return { ctx, catalog: ctx.get('modelCatalog')!, updates }
}

const ok = () => new Response(API_TEXT, { status: 200, headers: { etag: 'W/"v1"' } })

describe('ModelCatalog service', () => {
  it('publishes its Remote methods under the modelCatalog namespace', async () => {
    stubFetch()
    const { catalog } = await start(config(await home()))
    expect(catalog.typertRemote.namespace).toBe('modelCatalog')
    expect(remoteMethods(catalog).map(method => method.method)).toEqual(['status', 'hierarchy', 'lookup', 'refresh'])
  })

  it('serves the bundled copy before any download', async () => {
    const fetch = stubFetch()
    const { catalog } = await start(config(await home()))
    expect(catalog.status()).toMatchObject({ source: 'bundled', retrievedAt: BUNDLED_DOCUMENT.retrievedAt, networkEnabled: true, refreshing: false })
    expect(catalog.status()).not.toHaveProperty('nextRefreshAt')
    expect(catalog.lookup({ provider: 'anthropic', model: 'claude-sonnet-5-5' })?.entry.name).toBe('Claude Sonnet 5.5')
    expect(catalog.listings('anthropic')).toEqual([])
    expect(fetch).not.toHaveBeenCalled()
  })

  it('stores a download with its entity tag and revalidates it with If-None-Match after a restart', async () => {
    const dshHome = await home()
    stubFetch(ok)
    const first = await start(config(dshHome))
    const result = await first.catalog.refresh()
    expect(result.outcome).toBe('updated')
    expect(result.status).toMatchObject({ source: 'downloaded', modelCount: 9 })
    expect(first.updates).toHaveLength(1)
    expect(first.catalog.lookup({ provider: 'venice', model: 'grok-4-20' })).toMatchObject({ matchedBy: 'provider-model' })
    const stored = JSON.parse(await readFile(first.catalog.file, 'utf8')) as { etag: string; source: string }
    expect(stored).toMatchObject({ format: 2, etag: 'W/"v1"', source: URL_DEFAULT })
    expect(first.catalog.file).toBe(join(dshHome, 'cache', 'model-catalog-models-dev', 'index.json'))
    await first.ctx.fiber.dispose()

    const fetch = stubFetch(() => new Response(null, { status: 304 }))
    const second = await start(config(dshHome))
    expect(second.catalog.status()).toMatchObject({ source: 'downloaded', retrievedAt: result.status.retrievedAt })
    const revalidated = await second.catalog.refresh()
    expect(revalidated.outcome).toBe('not-modified')
    expect(new Headers(fetch.mock.calls[0]![1].headers).get('if-none-match')).toBe('W/"v1"')
    expect(revalidated.status.retrievedAt).toBe(result.status.retrievedAt)
    expect(revalidated.status.checkedAt >= result.status.checkedAt).toBe(true)
    expect(second.updates).toHaveLength(0)
    const restored = JSON.parse(await readFile(second.catalog.file, 'utf8')) as { checkedAt: string }
    expect(restored.checkedAt).toBe(revalidated.status.checkedAt)
  })

  it('stores only the listings a plugin keeps, downloading one that is not stored yet', async () => {
    const dshHome = await home()
    const fetch = stubFetch(ok, () => new Response(null, { status: 304 }), ok)
    const first = await start(config(dshHome))
    first.catalog.keepListings(['anthropic', 'unknown'])
    await vi.waitFor(() => { expect(first.updates).toHaveLength(1) })
    expect(first.catalog.listings('anthropic').map(listing => listing.id)).toEqual(['claude-sonnet-5-5', 'claude-haiku-5-5'])
    expect(first.catalog.listings('unknown')).toEqual([])
    expect(first.catalog.listings('venice')).toEqual([])
    // Both kept listings are stored, so the next refresh asks conditionally.
    await expect(first.catalog.refresh()).resolves.toMatchObject({ outcome: 'not-modified' })
    expect(new Headers(fetch.mock.calls[1]![1].headers).get('if-none-match')).toBe('W/"v1"')

    const withdraw = first.catalog.keepListings(['venice'])
    await vi.waitFor(() => { expect(first.updates).toHaveLength(2) })
    expect(new Headers(fetch.mock.calls[2]![1].headers).get('if-none-match')).toBeNull()
    expect(first.catalog.listings('venice').map(listing => listing.id)).toEqual(['grok-4-20'])
    withdraw()
    await first.ctx.fiber.dispose()
    expect(Object.keys((JSON.parse(await readFile(first.catalog.file, 'utf8')) as { listings: object }).listings)).toEqual(['anthropic', 'unknown', 'venice'])

    const second = await start(config(dshHome))
    second.catalog.keepListings(['anthropic'])
    expect(second.catalog.listings('anthropic')).toHaveLength(2)
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('downloads a listing requested while a conditional refresh runs', async () => {
    const dshHome = await home()
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const fetch = stubFetch(ok, async () => {
      await gate
      return new Response(null, { status: 304 })
    }, ok)
    const { catalog } = await start(config(dshHome))
    await catalog.refresh()
    const refreshing = catalog.refresh()
    catalog.keepListings(['venice'])
    release()
    await expect(refreshing).resolves.toMatchObject({ outcome: 'updated' })
    expect(catalog.listings('venice')).toHaveLength(1)
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('serves no listing while network refresh is off', async () => {
    const fetch = stubFetch()
    const { catalog } = await start(config(await home(), { enabled: false }))
    catalog.keepListings(['anthropic'])
    expect(catalog.listings('anthropic')).toEqual([])
    expect(fetch).not.toHaveBeenCalled()
  })

  it('joins a refresh already in progress', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const fetch = stubFetch(async () => {
      await gate
      return ok()
    })
    const { catalog } = await start(config(await home()))
    const a = catalog.refresh()
    const b = catalog.refresh()
    expect(catalog.status().refreshing).toBe(true)
    release()
    expect(await a).toEqual(await b)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('keeps the served content and records the failure when a download fails', async () => {
    stubFetch(() => new Response('busy', { status: 503 }), ok)
    const { catalog } = await start(config(await home()))
    await expect(catalog.refresh()).rejects.toMatchObject({
      name: 'RemoteError', code: 'model-catalog/fetch-failed', details: { url: URL_DEFAULT, reason: 'HTTP 503' },
    })
    expect(catalog.status().source).toBe('bundled')
    expect(catalog.status().lastFailure?.message).toContain('HTTP 503')
    await catalog.refresh()
    expect(catalog.status()).not.toHaveProperty('lastFailure')
  })

  it('rejects a document without canonical models instead of emptying the catalog', async () => {
    stubFetch(() => new Response('{"empty":{"models":{}}}'))
    const { catalog } = await start(config(await home()))
    await expect(catalog.refresh()).rejects.toMatchObject({ code: 'model-catalog/invalid-document', details: { path: '$' } })
    expect(catalog.status().source).toBe('bundled')
  })

  it('never downloads when disabled', async () => {
    const fetch = stubFetch()
    const { catalog } = await start(config(await home(), { enabled: false, refreshIntervalMs: 1000 }))
    await expect(catalog.refresh()).rejects.toMatchObject({ code: 'model-catalog/refresh-disabled' })
    expect(catalog.status()).toMatchObject({ networkEnabled: false })
    expect(catalog.status()).not.toHaveProperty('nextRefreshAt')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('ignores a stored copy that is invalid or downloaded from another URL', async () => {
    const dshHome = await home()
    stubFetch(ok)
    const first = await start(config(dshHome))
    await first.catalog.refresh()
    await first.ctx.fiber.dispose()
    const other = await start(config(dshHome, { url: 'https://mirror.example/api.json' }))
    expect(other.catalog.status().source).toBe('bundled')
    await mkdir(dirname(other.catalog.file), { recursive: true })
    await writeFile(other.catalog.file, '{"format":1}')
    const invalid = await start(config(dshHome))
    expect(invalid.catalog.status().source).toBe('bundled')
  })

  it('refreshes when due and waits one interval after a failed attempt', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const day = 86_400_000
    vi.setSystemTime(Date.parse(BUNDLED_DOCUMENT.checkedAt) + 2 * day)
    const fetch = stubFetch(() => new Response('busy', { status: 503 }), ok)
    const { catalog } = await start(config(await home(), { refreshIntervalMs: day }))
    await vi.advanceTimersByTimeAsync(0)
    await vi.waitFor(() => { expect(catalog.status().lastFailure).toBeDefined() })
    expect(fetch).toHaveBeenCalledTimes(1)
    const failedAt = Date.parse(catalog.status().lastFailure!.at)
    expect(Date.parse(catalog.status().nextRefreshAt!) - failedAt).toBeGreaterThan(day - 1000)
    await vi.advanceTimersByTimeAsync(day)
    await vi.waitFor(() => { expect(catalog.status().source).toBe('downloaded') })
    // The next refresh is scheduled after the downloaded copy reaches the disk.
    await vi.waitFor(() => { expect(Date.parse(catalog.status().nextRefreshAt!)).toBe(Date.parse(catalog.status().checkedAt) + day) })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('adopts a newer copy another process stored instead of downloading', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const day = 86_400_000
    vi.setSystemTime(Date.parse(BUNDLED_DOCUMENT.checkedAt) + day / 2)
    const dshHome = await home()
    const fetch = stubFetch(ok)
    const waiting = await start(config(dshHome, { refreshIntervalMs: day }))
    const writer = await start(config(dshHome))
    await writer.catalog.refresh()
    expect(fetch).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(day / 2)
    await vi.waitFor(() => { expect(waiting.catalog.status().source).toBe('downloaded') })
    expect(waiting.updates).toHaveLength(1)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('stops scheduling and aborts a download on disposal', async () => {
    const fetch = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => { reject(init.signal?.reason instanceof Error ? init.signal.reason : new Error('aborted')) })
    }))
    vi.stubGlobal('fetch', fetch)
    const { ctx, catalog } = await start(config(await home()))
    const pending = catalog.refresh()
    await ctx.fiber.dispose()
    await expect(pending).rejects.toThrow('model catalog disposed')
  })
})
