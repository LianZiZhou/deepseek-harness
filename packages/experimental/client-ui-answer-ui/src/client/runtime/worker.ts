/** Worker entry: answers page requests in order. */
import type { WorkerRequest } from './protocol.ts'
import { Sandbox } from './sandbox.ts'

const sandbox = new Sandbox({ memoryBytes: 32 * 1024 * 1024, runMs: 100, maxNodes: 4000 })
let last: Promise<unknown> = Promise.resolve()

self.onmessage = (event: MessageEvent<WorkerRequest>): void => {
  last = last.then(() => sandbox.handle(event.data)).then(
    (reply) => { self.postMessage(reply) },
    (error: unknown) => { self.postMessage({ id: event.data.id, error: error instanceof Error ? error.message : String(error) }) },
  )
}
