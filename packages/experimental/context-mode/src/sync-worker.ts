/**
 * 同步专用的 Worker 入口。合并可能耗时较长，与项目 Worker 分开，避免阻塞工具调用和设置页。
 * @module @deepseek-ai/dsh-context-mode/sync-worker
 */
import { parentPort, workerData } from 'node:worker_threads'
import { answer } from './rpc.ts'
import { SyncEngine } from './sync-engine.ts'
import { syncBootSchema, syncMethods, type SyncArgs, type SyncMethod, type SyncResults } from './sync-protocol.ts'

const port = parentPort
if (port === null) throw new Error('context-mode sync Worker requires a parent')
const boot = syncBootSchema.parse(workerData)
const engine = new SyncEngine(boot.storageDir, boot.sharedDir, boot.timeoutMs)

const handlers: { [M in SyncMethod]: (args: SyncArgs<M>) => SyncResults[M] | Promise<SyncResults[M]> } = {
  directories: () => engine.directories(),
  states: ({ directories }) => directories.map(directory => engine.state(directory)),
  sync: ({ directory, force }) => engine.sync(directory, force),
  conflicts: ({ directory }) => engine.conflicts(directory),
  resolve: ({ directory, resolutions }) => engine.resolve(directory, resolutions),
  databases: () => engine.databases(),
  remove: ({ key }) => { engine.remove(key) },
  offer: ({ directory }) => engine.offer(directory),
  answerOffer: ({ directory }) => { engine.answerOffer(directory) },
  close: () => { engine.close() },
}
const isMethod = (method: string): method is SyncMethod => Object.hasOwn(syncMethods, method)

async function run<M extends SyncMethod>(method: M, raw: unknown): Promise<SyncResults[M]> {
  return handlers[method](syncMethods[method].parse(raw) as SyncArgs<M>)
}

// 建立共享数据库时会让出执行权，因此逐个处理请求，防止两次合并交错。
let last: Promise<unknown> = Promise.resolve()
port.on('message', (message: unknown) => {
  void answer(message, (method, args) => {
    if (!isMethod(method)) throw new Error(`context-mode sync Worker has no method ${method}`)
    const result = last.then(() => run(method, args))
    last = result.catch(() => undefined)
    return result
  }).catch((error: unknown) => {
    console.error('context-mode sync Worker protocol failed:', error)
    process.exit(1)
  })
})
