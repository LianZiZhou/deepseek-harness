/** Host 侧的同步 Worker：首次使用时启动，之后一直复用。 */
import { Worker } from 'node:worker_threads'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { startWorker, workerEnv } from './engine.ts'
import { request, WORKER_FAILED } from './rpc.ts'
import type { SyncArgs, SyncBoot, SyncMethod, SyncResults } from './sync-protocol.ts'

/** 向同步 Worker 发送请求。 */
export class SyncClient {
  private worker: Worker | undefined
  private closed = false

  /** @param boot - 存储位置和锁等待时间，在实例存续期间不变。 */
  constructor(private readonly boot: SyncBoot) {}

  /**
   * 执行一个方法。取消只停止等待，已开始的合并会继续完成。
   * @param method - 方法名。
   * @param args - 方法参数。
   * @param signal - 调用方的取消信号。
   * @returns 方法结果。
   */
  async call<M extends SyncMethod>(method: M, args: SyncArgs<M>, signal: AbortSignal): Promise<SyncResults[M]> {
    if (this.closed) throw new HarnessError('context-mode sync is closed', WORKER_FAILED)
    return await request(this.start(), method, args, signal) as SyncResults[M]
  }

  private start(): Worker {
    if (this.worker !== undefined) return this.worker
    // 上游按环境变量定位共享目录，因此建库时与其他程序使用同一位置。
    const env = { ...workerEnv(this.boot), CONTEXT_MODE_DATA_DIR: this.boot.sharedDir }
    const worker = startWorker('sync-worker', this.boot, env)
    const remove = () => { if (this.worker === worker) this.worker = undefined }
    worker.once('exit', remove)
    worker.once('error', remove)
    worker.unref()
    this.worker = worker
    return worker
  }

  /** 等待进行中的合并结束，再停止 Worker。 */
  async close(): Promise<void> {
    this.closed = true
    const worker = this.worker
    if (worker === undefined) return
    try {
      await request(worker, 'close', undefined, AbortSignal.timeout(this.boot.timeoutMs))
    } finally {
      await worker.terminate()
    }
  }
}
