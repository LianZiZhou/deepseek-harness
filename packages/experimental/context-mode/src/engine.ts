/** 每个工作目录独占 Worker 的环境变量；主存储的 Worker 提供工具定义和状态。 */
import { Worker } from 'node:worker_threads'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { projectRoot, type WorkerArgs, type WorkerBoot, type WorkerMethod, type WorkerResults } from './protocol.ts'
import { request, WORKER_FAILED } from './rpc.ts'
import type { WorkspaceTotals } from './types.ts'

/** Claude Code's variables would make upstream resolve a project, host, or session other than the one this plugin names. */
const HOST_ENV: ReadonlySet<string> = new Set(['CLAUDE_PROJECT_DIR', 'CLAUDE_PID', 'CLAUDE_CODE_SESSION_ID'])

/** What the Worker is started with. */
export interface EngineSpec {
  /** Absolute directory holding the stores. */
  readonly storageDir: string
  /** 启用替换的最小 UTF-8 字节数。 */
  readonly replaceTriggerBytes: number
  /** Longest wait for one Worker request, in milliseconds. */
  readonly timeoutMs: number
}

/**
 * Build the Worker's process environment.
 * @param spec - the store location and the replacement threshold.
 * @returns the Worker's environment: the Host's own, without Claude Code's variables, plus upstream's settings.
 */
export function workerEnv(spec: Pick<EngineSpec, 'storageDir'>): NodeJS.ProcessEnv {
  const inherited = Object.entries(process.env).filter(([name]) => !HOST_ENV.has(name))
  return {
    ...Object.fromEntries(inherited), CONTEXT_MODE_DATA_DIR: spec.storageDir,
  }
}

function spawn(spec: EngineSpec, directory: string): Worker {
  const env = workerEnv(spec)
  if (directory !== '') env.CONTEXT_MODE_DATA_DIR = projectRoot(spec.storageDir, directory)
  return startWorker('worker', { ...spec } satisfies WorkerBoot, env)
}

/**
 * Start one of this package's Worker entries.
 * @param entry - entry module name without its extension.
 * @param workerData - structured-cloneable boot data the entry validates.
 * @param env - the Worker's whole environment.
 * @returns the started Worker.
 */
export function startWorker(entry: 'worker' | 'sync-worker', workerData: unknown, env: NodeJS.ProcessEnv): Worker {
  const options = { workerData, execArgv: [], env }
  /* v8 ignore next -- built packages start the bundled Worker; tests run from source. */
  if (!import.meta.url.endsWith('.ts')) return new Worker(new URL(`./${entry}.js`, import.meta.url), options)
  const source = new URL(`./${entry}.ts`, import.meta.url)
  const bootstrap = `import { register } from ${JSON.stringify(import.meta.resolve('tsx/esm/api'))}; register(); await import(${JSON.stringify(source.href)})`
  return new Worker(new URL(`data:text/javascript,${encodeURIComponent(bootstrap)}`), options)
}

interface ActiveWorker {
  readonly worker: Worker
  readonly sessions: Set<string>
  pending: number
}

/** 管理页请求结束或最后一个会话释放后，关闭对应的项目 Worker。 */
export class ContextModeEngine {
  /** 保留本次运行的失败摘要，即使项目尚无可用的统计库。 */
  readonly failures = new Map<string, NonNullable<WorkspaceTotals['health']>>()
  private readonly workers = new Map<string, ActiveWorker>()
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
      if (method === 'release' && args && 'session' in args) {
        const releases = [...this.workers].map(async ([directory, active]) => {
          if (active.sessions.delete(args.session)) await this.send(directory, active, method, args, combined)
        })
        await Promise.all(releases)
        return undefined as WorkerResults[M]
      }
      const directory = args && 'directory' in args ? args.directory : ''
      const active = this.start(directory)
      if (args && 'session' in args) active.sessions.add(args.session)
      const result = await this.send(directory, active, method, args, combined) as WorkerResults[M]
      if (method === 'purge' || (args && 'name' in args && args.name === 'ctx_purge' && 'project' in args.args)) {
        this.failures.delete(directory)
      }
      return result
    } catch (error) {
      if (args && 'directory' in args && 'session' in args && !signal?.aborted) {
        const code = error instanceof HarnessError ? error.code : undefined
        if (code !== 'CONTEXT_MODE_INVALID_SCOPE' && code !== 'CONTEXT_MODE_BUSY') {
          this.failures.set(args.directory, {
            failures: (this.failures.get(args.directory)?.failures ?? 0) + 1,
            lastFailureAt: Date.now(),
            reason: code === 'CONTEXT_MODE_UNVERIFIED_STORE' ? 'index' : 'processing',
          })
        }
      }
      if (timeout.aborted && !(signal?.aborted ?? false)) {
        throw new HarnessError(`context-mode ${method} did not finish within ${this.spec.timeoutMs} ms`, WORKER_FAILED, { cause: error })
      }
      throw error
    }
  }

  /** Close every upstream instance, then stop the Worker. */
  async close(): Promise<void> {
    this.closed = true
    const closing = [...this.workers.values()]
    this.workers.clear()
    await Promise.all(closing.map(active => this.stop(active.worker)))
  }

  private async send(
    directory: string, active: ActiveWorker, method: WorkerMethod, args: WorkerArgs<WorkerMethod>, signal: AbortSignal,
  ): Promise<unknown> {
    active.pending++
    try {
      return await request(active.worker, method, args, signal)
    } finally {
      active.pending--
      if (directory !== '' && !active.pending && !active.sessions.size && this.workers.get(directory) === active) {
        this.workers.delete(directory)
        await this.stop(active.worker)
      }
    }
  }

  private async stop(worker: Worker): Promise<void> {
    try {
      await request(worker, 'close', undefined, AbortSignal.timeout(this.spec.timeoutMs))
    } finally {
      await worker.terminate()
    }
  }

  private start(directory: string): ActiveWorker {
    const existing = this.workers.get(directory)
    if (existing) return existing
    const worker = spawn(this.spec, directory)
    const active = { worker, sessions: new Set<string>(), pending: 0 }
    const remove = () => { if (this.workers.get(directory) === active) this.workers.delete(directory) }
    worker.once('exit', remove)
    worker.once('error', remove)
    worker.unref()
    this.workers.set(directory, active)
    return active
  }
}
