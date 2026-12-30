import { describe, expect, it } from 'vitest'
import { downloadDocument, type FetchFunction } from '../src/download.ts'

const URL = 'https://models.example/api.json'

interface Overrides { etag?: string; maxBytes?: number; timeoutMs?: number; signal?: AbortSignal }

function request(fetch: FetchFunction, overrides: Overrides = {}) {
  return {
    url: URL,
    timeoutMs: overrides.timeoutMs ?? 1000,
    maxBytes: overrides.maxBytes ?? 1024,
    signal: overrides.signal ?? new AbortController().signal,
    fetch,
    ...overrides.etag === undefined ? {} : { etag: overrides.etag },
  }
}

/** A fetch that settles only when its signal aborts, rejecting with the abort reason. */
const hangingFetch: FetchFunction = (_url, init) => new Promise((_resolve, reject) => {
  init.signal?.addEventListener('abort', () => { reject(init.signal?.reason instanceof Error ? init.signal.reason : new Error('aborted')) })
})

describe('downloadDocument', () => {
  it('sends the held entity tag and reports 304 as not modified', async () => {
    const seen: Headers[] = []
    const result = await downloadDocument(request((_url, init) => {
      seen.push(new Headers(init.headers))
      return Promise.resolve(new Response(null, { status: 304 }))
    }, { etag: 'W/"abc"' }))
    expect(result).toEqual({ status: 'not-modified' })
    expect(seen[0]!.get('if-none-match')).toBe('W/"abc"')
  })

  it('returns the parsed body with its entity tag, without a condition when none is held', async () => {
    const seen: Headers[] = []
    const result = await downloadDocument(request((_url, init) => {
      seen.push(new Headers(init.headers))
      return Promise.resolve(new Response('{"a":{"models":{}}}', { status: 200, headers: { etag: '"v2"' } }))
    }))
    expect(result).toEqual({ status: 'downloaded', body: { a: { models: {} } }, etag: '"v2"' })
    expect(seen[0]!.has('if-none-match')).toBe(false)
  })

  it('accepts a body of exactly maxBytes and rejects one byte more', async () => {
    const body = '{"a":1}'
    const ok = await downloadDocument(request(() => Promise.resolve(new Response(body)), { maxBytes: body.length }))
    expect(ok.status).toBe('downloaded')
    await expect(downloadDocument(request(() => Promise.resolve(new Response(body)), { maxBytes: body.length - 1 })))
      .rejects.toMatchObject({ code: 'MODEL_CATALOG_FETCH_FAILED' })
  })

  it('counts decoded bytes of multibyte text', async () => {
    const body = '"模型"'
    await expect(downloadDocument(request(() => Promise.resolve(new Response(body)), { maxBytes: 7 })))
      .rejects.toMatchObject({ code: 'MODEL_CATALOG_FETCH_FAILED' })
    expect((await downloadDocument(request(() => Promise.resolve(new Response(body)), { maxBytes: 8 }))).status).toBe('downloaded')
  })

  it('classifies statuses, network failures, timeouts, and non-JSON bodies', async () => {
    await expect(downloadDocument(request(() => Promise.resolve(new Response('no', { status: 503 })))))
      .rejects.toMatchObject({ code: 'MODEL_CATALOG_FETCH_FAILED', reason: 'HTTP 503' })
    await expect(downloadDocument(request(() => Promise.reject(new TypeError('fetch failed', { cause: new Error('ENOTFOUND') })))))
      .rejects.toMatchObject({ code: 'MODEL_CATALOG_FETCH_FAILED', reason: 'fetch failed: ENOTFOUND' })
    await expect(downloadDocument(request(hangingFetch, { timeoutMs: 5 }))).rejects.toMatchObject({ code: 'MODEL_CATALOG_FETCH_FAILED', reason: 'no complete response within 5 ms' })
    await expect(downloadDocument(request(() => Promise.resolve(new Response('<html>')))))
      .rejects.toMatchObject({ code: 'MODEL_CATALOG_INVALID_DOCUMENT', path: '$' })
  })

  it("rethrows the owner's abort reason", async () => {
    const owner = new AbortController()
    const reason = new Error('disposed')
    const pending = downloadDocument(request(hangingFetch, { signal: owner.signal }))
    owner.abort(reason)
    await expect(pending).rejects.toBe(reason)
  })
})
