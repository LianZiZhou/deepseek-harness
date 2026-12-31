/** Correlated requests in both directions over one lossless, ordered message channel. */

import { randomUUID } from 'node:crypto'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { z } from 'zod'

const frameSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('request'), id: z.string(), method: z.string(), params: z.unknown() }),
  z.strictObject({ type: z.literal('result'), id: z.string(), value: z.unknown() }),
  z.strictObject({ type: z.literal('error'), id: z.string(), message: z.string() }),
])

/** One message of the channel; plain data. */
export type PeerFrame = z.input<typeof frameSchema>

/**
 * Answers one incoming request.
 * @param method - operation the other side asks for.
 * @param params - unvalidated request fields.
 * @returns the plain-data answer; a rejection reaches the other side as an error with the same message.
 */
export type PeerHandler = (method: string, params: unknown) => Promise<unknown>

/** Validated fields and answer of every operation one side accepts. */
export type RequestSet = Readonly<Record<string, { readonly params: z.ZodType; readonly result: z.ZodType }>>

/** Implementation of a {@link RequestSet}. */
export type RequestHandlers<Requests extends RequestSet> = {
  readonly [Method in keyof Requests]: (
    params: z.output<Requests[Method]['params']>,
  ) => z.input<Requests[Method]['result']> | Promise<z.input<Requests[Method]['result']>>
}

/**
 * Build the handler of a {@link RequestPeer} that validates the fields of every request.
 * @param requests - accepted operations.
 * @param handlers - their implementations.
 * @returns a handler that rejects unknown operations and invalid fields.
 */
export function answerRequests<Requests extends RequestSet>(requests: Requests, handlers: RequestHandlers<Requests>): PeerHandler {
  return (method, params) => new Promise((resolve) => {
    if (!Object.hasOwn(requests, method)) throw new HarnessError(`unknown request "${method}"`, 'KEPT_WORK_REQUEST_UNKNOWN')
    const request = requests[method] as Requests[string]
    const handler = handlers[method] as (value: unknown) => unknown
    resolve(handler(request.params.parse(params)))
  })
}

/** The other side stopped answering, or this side stopped asking; the outcome of a pending request is unknown. */
export class PeerGoneError extends HarnessError {
  constructor(message: string) {
    super(message, 'KEPT_WORK_PEER_GONE')
  }
}

/** One end of the channel. Requests are delivered in the order they were made; answers may arrive in any order. */
export class RequestPeer {
  private readonly pending = new Map<string, PromiseWithResolvers<unknown>>()
  private closed: Error | undefined

  /**
   * @param send - queue one frame for the other side; it must not throw.
   * @param handle - answers incoming requests; its synchronous part runs in arrival order.
   */
  constructor(private readonly send: (frame: PeerFrame) => void, private readonly handle: PeerHandler) {}

  /**
   * Accept one frame from the channel. A malformed frame and an answer nobody waits for are ignored.
   * @param value - received message.
   */
  receive(value: unknown): void {
    const parsed = frameSchema.safeParse(value)
    if (!parsed.success || this.closed !== undefined) return
    const frame = parsed.data
    if (frame.type === 'request') {
      this.handle(frame.method, frame.params).then(
        (answer) => { this.send({ type: 'result', id: frame.id, value: answer ?? null }) },
        (error: unknown) => { this.send({ type: 'error', id: frame.id, message: error instanceof Error ? error.message : String(error) }) },
      )
      return
    }
    const pending = this.pending.get(frame.id)
    if (pending === undefined) return
    this.pending.delete(frame.id)
    if (frame.type === 'result') pending.resolve(frame.value)
    else pending.reject(new HarnessError(frame.message, 'KEPT_WORK_REQUEST_REJECTED'))
  }

  /**
   * Ask the other side for one operation.
   * @param requests - operations the other side accepts.
   * @param method - operation name.
   * @param params - plain-data request fields.
   * @param timeoutMs - milliseconds to wait for the answer; unbounded when omitted.
   * @returns the validated answer.
   * @throws PeerGoneError when the channel closes, {@link abandon} runs, or the time passes first.
   */
  async request<Requests extends RequestSet, Method extends keyof Requests & string>(
    requests: Requests, method: Method, params: z.input<Requests[Method]['params']>, timeoutMs?: number,
  ): Promise<z.output<Requests[Method]['result']>> {
    if (this.closed !== undefined) throw this.closed
    const id = randomUUID()
    const answer = Promise.withResolvers<unknown>()
    this.pending.set(id, answer)
    const timer = timeoutMs === undefined ? undefined : setTimeout(() => {
      this.pending.delete(id)
      answer.reject(new PeerGoneError(`"${method}" was not answered within ${String(timeoutMs)} ms`))
    }, timeoutMs)
    this.send({ type: 'request', id, method, params })
    try { return (requests[method] as Requests[Method]).result.parse(await answer.promise) as z.output<Requests[Method]['result']> }
    finally { clearTimeout(timer) }
  }

  /**
   * Stop waiting for every pending answer, because another process now stands at the other end.
   * @param error - rejection of the pending requests.
   */
  abandon(error: Error): void {
    const pending = [...this.pending.values()]
    this.pending.clear()
    for (const answer of pending) answer.reject(error)
  }

  /**
   * End this side: pending and later requests reject, and incoming frames are ignored.
   * @param error - rejection of the requests.
   */
  close(error: Error): void {
    this.closed ??= error
    this.abandon(error)
  }
}
