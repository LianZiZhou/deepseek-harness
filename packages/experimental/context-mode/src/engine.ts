/** The Host's handle on the context-mode Worker: started on first use, started again after it exits. */
import { Worker } from 'node:worker_threads'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { WorkerArgs, WorkerBoot, WorkerMethod, WorkerResults } from './protocol.ts'
import { request, WORKER_FAILED } from './rpc.ts'

/** Claude Code's variables would make upstream resolve a project, host, or session other than the one this plugin names. */
const HOST_ENV: ReadonlySet<string> = new Set(['CLAUDE_PROJECT_DIR', 'CLAUDE_PID', 'CLAUDE_CODE_SESSION_ID'])

/** What the Worker is started with. */
export interface EngineSpec {
  /** Absolute directory holding the stores. */
  readonly storageDir: string
  /** Result size, in UTF-8 bytes, from which upstream stores a result and returns a pointer. */
  readonly replaceTriggerBytes: number
  /** Longest wait for one Worker request, in milliseconds. */
  readonly timeoutMs: number
}

/**
 * Build the Worker's process environment.
 * @param spec - the store location and the replacement threshold.
 * @returns the Worker's environment: the Host's own, without Claude Code's variables, plus upstream's settings.
 */
export function workerEnv(spec: EngineSpec): NodeJS.ProcessEnv {
  const inherited = Object.entries(process.env).filter(([name]) => !HOST_ENV.has(name))
  return {
    ...Object.fromEntries(inherited), CONTEXT_MODE_DATA_DIR: spec.storageDir, CTX_REPLACE_TRIGGER_BYTES: String(spec.replaceTriggerBytes),
  }
}

function spawn(spec: EngineSpec): Worker {
  const options = { workerData: { storageDir: spec.storageDir } satisfies WorkerBoot, execArgv: [], env: workerEnv(spec) }
  /* v8 ignore next -- built packages start the bundled Worker; tests run from source. */
  if (!import.meta.url.endsWith('.ts')) return new Worker(new URL('./worker.js', import.meta.url), options)
  const source = new URL('./worker.ts', import.meta.url)
  const bootstrap = `import { register } from ${JSON.stringify(import.meta.resolve('tsx/esm/api'))}; register(); await import(${JSON.stringify(source.href)})`
  return new Worker(new URL(`data:text/javascript,${encodeURIComponent(bootstrap)}`), options)
}

/** Sends requests to one Worker at a time; a Worker that exits is replaced on the next request. */
export class ContextModeEngine {
  private worker: Worker | undefined
  private closed = false

  /** @param spec - Worker settings, fixed for this engine's lifetime. */
  constructor(private readonly spec: EngineSpec) {}

  /**
   * Run one Worker method.
   * @param method - the method.
   * @param args - its arguments.
   * @param signal - the caller's cancellation, if any; the request also ends after the configured timeout.
   * @returns the method's result.
   * @throws {HarnessError} `CONTEXT_MODE_WORKER_FAILED` once the engine is closed, when the Worker fails, or on timeout.
   */
  async call<M extends WorkerMethod>(method: M, args: WorkerArgs<M>, signal?: AbortSignal): Promise<WorkerResults[M]> {
    if (this.closed) throw new HarnessError('context-mode engine is closed', WORKER_FAILED)
    const timeout = AbortSignal.timeout(this.spec.timeoutMs)
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    try {
      return await request(this.start(), method, args, combined) as WorkerResults[M]
    } catch (error) {
      if (timeout.aborted && !(signal?.aborted ?? false)) {
        throw new HarnessError(`context-mode ${method} did not finish within ${this.spec.timeoutMs} ms`, WORKER_FAILED, { cause: error })
      }
      throw error
    }
  }

  /** Close every upstream instance, then stop the Worker. */
  async close(): Promise<void> {
    this.closed = true
    const worker = this.worker
    this.worker = undefined
    if (worker === undefined) return
    try {
      await request(worker, 'close', undefined, AbortSignal.timeout(this.spec.timeoutMs))
    } finally {
      await worker.terminate()
    }
  }

  private start(): Worker {
    if (this.worker !== undefined) return this.worker
    const worker = spawn(this.spec)
    // A Worker that exits takes its instances with it; the next request starts a new one.
    worker.once('exit', () => { if (this.worker === worker) this.worker = undefined })
    worker.once('error', () => { if (this.worker === worker) this.worker = undefined })
    worker.unref()
    this.worker = worker
    return worker
  }
}
