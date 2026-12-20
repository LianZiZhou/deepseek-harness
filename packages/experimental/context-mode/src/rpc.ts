/** One-shot MessagePorts carry context-mode Worker requests and their results. */
import { MessageChannel, MessagePort } from 'node:worker_threads'
import type { Worker } from 'node:worker_threads'
import { z } from 'zod'
import { HarnessError } from '@deepseek-ai/dsh-error'

/** The Worker failed, exited, or answered in a form the Host does not read. */
export const WORKER_FAILED = 'CONTEXT_MODE_WORKER_FAILED'

const responseSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), value: z.unknown() }).strict(),
  z.object({ ok: z.literal(false), error: z.string(), code: z.string().optional() }).strict(),
])

/** A request as the Worker receives it. */
export const requestSchema = z.object({ method: z.string(), args: z.unknown(), reply: z.instanceof(MessagePort) }).strict()

/**
 * Send one request and release its reply port after the response or the peer's shutdown.
 * @param target - the Worker.
 * @param method - a Worker method.
 * @param args - structured-cloneable arguments.
 * @param signal - the caller's cancellation; it stops waiting, not the Worker's work.
 * @returns the Worker's value.
 * @throws {HarnessError} `CONTEXT_MODE_WORKER_FAILED` for a malformed answer or a closed channel, or the code the
 *   Worker's failure carried.
 */
export async function request(target: Worker, method: string, args: unknown, signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted()
  const { port1, port2 } = new MessageChannel()
  const result = Promise.withResolvers<unknown>()
  const abort = (): void => { result.reject(signal.reason) }
  try {
    signal.addEventListener('abort', abort, { once: true })
    port1.once('message', (raw: unknown) => {
      const response = responseSchema.safeParse(raw)
      if (!response.success) result.reject(new HarnessError('context-mode Worker returned a malformed response', WORKER_FAILED))
      else if (response.data.ok) result.resolve(response.data.value)
      else result.reject(new HarnessError(response.data.error, response.data.code ?? WORKER_FAILED))
    })
    port1.once('close', () => { result.reject(new HarnessError('context-mode Worker reply channel closed', WORKER_FAILED)) })
    target.postMessage({ method, args, reply: port2 }, [port2])
    return await result.promise
  } finally {
    signal.removeEventListener('abort', abort)
    port1.close()
  }
}

/**
 * Answer one request; a failure is sent with its message and, for a {@link HarnessError}, its code.
 * @param raw - the message the Worker received.
 * @param execute - the method's handler.
 * @returns after the answer is posted and the reply port closed.
 */
export async function answer(raw: unknown, execute: (method: string, args: unknown) => Promise<unknown>): Promise<void> {
  const { method, args, reply } = requestSchema.parse(raw)
  try {
    reply.postMessage({ ok: true, value: await execute(method, args) })
  } catch (error) {
    reply.postMessage(error instanceof HarnessError
      ? { ok: false, error: error.message, code: error.code }
      : { ok: false, error: error instanceof Error ? error.message : String(error) })
  } finally {
    reply.close()
  }
}
