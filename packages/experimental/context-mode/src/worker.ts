/**
 * Worker entry: context-mode runs here so its synchronous SQLite work never blocks the Host's event loop and its
 * store location comes from this Worker's own environment.
 * @module @deepseek-ai/dsh-context-mode/worker
 */
import { parentPort, workerData } from 'node:worker_threads'
import { workerBootSchema, workerMethods, type WorkerMethod } from './protocol.ts'
import { answer } from './rpc.ts'
import { WorkerEngine } from './worker-engine.ts'

const port = parentPort
if (port === null) throw new Error('context-mode Worker requires a parent')
const boot = workerBootSchema.parse(workerData)
const engine = new WorkerEngine(boot.storageDir, boot.timeoutMs, boot.replaceTriggerBytes)
const isMethod = (method: string): method is WorkerMethod => Object.hasOwn(workerMethods, method)

port.on('message', (raw: unknown) => {
  void answer(raw, async (method, args) => {
    if (!isMethod(method)) throw new Error(`context-mode Worker has no method ${method}`)
    return engine.handle(method, args)
  }).catch((error: unknown) => {
    console.error('context-mode Worker protocol failed:', error)
    process.exit(1)
  })
})
