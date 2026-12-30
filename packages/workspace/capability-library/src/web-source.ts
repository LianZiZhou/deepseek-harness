/**
 * Bounded HTTPS reads of the public catalogs the library lists: a deadline, a size limit, and one retry when the
 * service is briefly unavailable.
 * @module @deepseek-ai/dsh-capability-library/src/web-source
 */

/** Limits and cancellation of one read. */
export interface WebReadOptions {
  readonly timeoutMs: number
  readonly maxBytes: number
  readonly signal: AbortSignal
}

/** A catalog that did not answer with usable content. */
export class WebReadError extends /* plain-error: contained in the library, which reports a coded error or a reason. */ Error {}

/** The catalogs answer browsers; the name carries nothing about the user. */
const USER_AGENT = 'Mozilla/5.0 (compatible; dsh-capability-library)'
/** Statuses of a service that is overloaded or restarting, which a second try often passes. */
const RETRIED: ReadonlySet<number> = new Set([429, 502, 503, 504])
const RETRY_DELAY_MS = 600

/**
 * Read one page or JSON document as text.
 * @param url - an absolute URL.
 * @param accept - the media type to ask for.
 * @param options - deadline, size limit, and cancellation.
 * @returns the decoded body.
 * @throws {WebReadError} for a refused connection, an error status, a timeout, or a body over the limit.
 */
export async function readWeb(url: string, accept: string, options: WebReadOptions): Promise<string> {
  const host = new URL(url).host
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs)])
  try {
    let response = await request(url, accept, signal)
    if (RETRIED.has(response.status)) {
      await response.body?.cancel()
      await new Promise((resolve) => { setTimeout(resolve, RETRY_DELAY_MS) })
      response = await request(url, accept, signal)
    }
    if (!response.ok) {
      await response.body?.cancel()
      throw new WebReadError(`${host} answered with status ${String(response.status)}`)
    }
    return await boundedText(response, options.maxBytes, host)
  } catch (error) {
    if (error instanceof WebReadError) throw error
    if (options.signal.aborted) throw new WebReadError(`reading ${host} was cancelled`)
    if (signal.aborted) throw new WebReadError(`${host} did not answer within ${String(options.timeoutMs)}ms`)
    throw new WebReadError(`${host} could not be reached: ${reasonOf(error)}`, { cause: error })
  }
}

function request(url: string, accept: string, signal: AbortSignal): Promise<Response> {
  return fetch(url, { headers: { accept, 'user-agent': USER_AGENT }, signal })
}

async function boundedText(response: Response, maxBytes: number, host: string): Promise<string> {
  if (response.body === null) return ''
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.byteLength
    if (bytes > maxBytes) throw new WebReadError(`${host} answered with more than ${String(maxBytes)} bytes`)
    text += decoder.decode(chunk, { stream: true })
  }
  return text + decoder.decode()
}

/** `fetch` reports the network failure as the cause of a generic error. */
function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  return error.cause instanceof Error ? error.cause.message : error.message
}
