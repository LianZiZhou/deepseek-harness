/** One conditional download of the models.dev document. */

import { ModelCatalogError } from './error.ts'

/** The `fetch` function a download uses. */
export type FetchFunction = (input: string, init: RequestInit) => Promise<Response>

/** One download request. */
export interface DownloadRequest {
  readonly url: string
  /** Entity tag of the content already held, sent as `If-None-Match`. */
  readonly etag?: string
  /** Deadline for the response and its whole body. */
  readonly timeoutMs: number
  /** Largest accepted decoded body. */
  readonly maxBytes: number
  /** Aborts the download when the owner is disposed. */
  readonly signal: AbortSignal
  readonly fetch: FetchFunction
}

/** A download outcome: `not-modified` for HTTP 304, otherwise the parsed body and its entity tag. */
export type DownloadResult =
  | { readonly status: 'not-modified' }
  | { readonly status: 'downloaded'; readonly body: unknown; readonly etag?: string }

function fetchFailed(url: string, reason: string, cause?: unknown): ModelCatalogError {
  return new ModelCatalogError(`Could not download ${url}: ${reason}`, 'MODEL_CATALOG_FETCH_FAILED', reason, '', { cause })
}

/** Read a body up to `maxBytes`, cancelling the stream once it exceeds the limit. */
async function readBounded(response: Response, url: string, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length') ?? Number.NaN)
  // Content-Length counts encoded bytes; only a decoded length can exceed the decoded limit early.
  if (Number.isFinite(declared) && response.headers.get('content-encoding') === null && declared > maxBytes) {
    await response.body?.cancel()
    throw fetchFailed(url, `the response is ${String(declared)} bytes, above maxBytes ${String(maxBytes)}`)
  }
  const chunks: Uint8Array[] = []
  let size = 0
  if (response.body === null) return new Uint8Array()
  const reader = response.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel()
      throw fetchFailed(url, `the response exceeds maxBytes ${String(maxBytes)}`)
    }
    chunks.push(value)
  }
  const body = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }
  return body
}

/**
 * Download the document, conditionally on `etag` when one is held. Redirects
 * are followed; any final status other than 200 and 304 fails.
 * @param request - URL, held entity tag, limits, and the `fetch` to use.
 * @returns `not-modified`, or the parsed JSON body with the response's entity tag.
 * @throws {ModelCatalogError} `MODEL_CATALOG_FETCH_FAILED` for a network failure, timeout, unexpected status, or
 *   oversized body; `MODEL_CATALOG_INVALID_DOCUMENT` for a body that is not JSON. A disposal abort rethrows the
 *   signal's reason.
 */
export async function downloadDocument(request: DownloadRequest): Promise<DownloadResult> {
  const { url } = request
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(request.timeoutMs)])
  try {
    const response = await request.fetch(url, {
      headers: { accept: 'application/json', ...request.etag === undefined ? {} : { 'if-none-match': request.etag } },
      redirect: 'follow',
      signal,
    })
    if (response.status === 304) {
      await response.body?.cancel()
      return { status: 'not-modified' }
    }
    if (response.status !== 200) {
      await response.body?.cancel()
      throw fetchFailed(url, `HTTP ${String(response.status)}`)
    }
    const body = await readBounded(response, url, request.maxBytes)
    let parsed: unknown
    try {
      parsed = JSON.parse(new TextDecoder().decode(body))
    } catch (error) {
      throw ModelCatalogError.invalidDocument('$', error instanceof Error ? error.message : String(error))
    }
    const etag = response.headers.get('etag') ?? undefined
    return { status: 'downloaded', body: parsed, ...etag === undefined ? {} : { etag } }
  } catch (error) {
    if (error instanceof ModelCatalogError) throw error
    if (request.signal.aborted) throw request.signal.reason
    if (signal.aborted) throw fetchFailed(url, `no complete response within ${String(request.timeoutMs)} ms`, error)
    throw fetchFailed(url, causeChain(error), error)
  }
}

/** A Node `fetch` failure is a bare `fetch failed` whose reason is its cause. */
function causeChain(error: unknown, depth = 0): string {
  const message = error instanceof Error ? error.message : String(error)
  return error instanceof Error && error.cause !== undefined && depth < 4 ? `${message}: ${causeChain(error.cause, depth + 1)}` : message
}
