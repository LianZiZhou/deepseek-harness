/** Electron Node 模式或独立 Node 下 Desktop Host 的启动、认证和退出。 */

import { spawn, type ChildProcess, type Serializable } from 'node:child_process'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { DesktopParentAuthentication } from './parent-authentication.ts'
import { join } from 'node:path'
import { z } from 'zod'
import type {
  DesktopHostActivity, DesktopHostShutdownComplete, DesktopHostShutdownRequest, DesktopUpdateTaskAction, DesktopUpdateTaskReply,
} from '@deepseek-ai/dsh-desktop-host/types'
import type { PlatformSession } from '@deepseek-ai/dsh-deepseek-account'
import { desktopNodeEnvironment } from './node-environment.ts'
import { compatibleDesktopHandoff, desktopHandoffFormats, type DesktopHandoffFormats } from './host-handoff.ts'
import { parsePluginOperationRecord, type PluginOperationRecord, type PluginOperationRunId } from '@deepseek-ai/dsh-plugin-manager/diagnostic'
import { invalidCredentialsDocument, parseCredentialsDocumentFailure } from '@deepseek-ai/dsh-credentials-local/document-recovery'

/** The parts of a spawned Host process a {@link DesktopHostChannel} uses; a `ChildProcess` satisfies it. */
export interface DesktopHostChild {
  readonly pid?: number | undefined
  readonly connected: boolean
  send(message: Serializable, callback?: (error: Error | null) => void): boolean
  kill(signal?: NodeJS.Signals): boolean
}

/**
 * An additional message exchange over one Host process's IPC channel, owned by a Main feature.
 * 启动时接入常规通道；传送待接管工作的通道延迟到启动公告通过校验。
 */
export interface DesktopHostChannel {
  /**
   * @param child - The spawned Host process; the channel sends on it only while it is connected.
   * @param host - `fail` reports an unexpected Host failure; `stopping` is true once Main requested teardown.
   * @returns Receiver offered every Host message first; true claims the message, false leaves it to the shell events.
   */
  attach(child: DesktopHostChild, host: { fail(error: Error): void; stopping(): boolean }): (message: unknown) => boolean
}

interface ReadyEvent {
  readonly type: 'ready'
  readonly url: string
  readonly injections?: readonly unknown[] | undefined
}

interface FatalEvent {
  readonly type: 'fatal'
  readonly message: string
  /** The Host's complete inspected error: stack, enumerable properties, cause chain. */
  readonly diagnostic?: string
  /** The rejected credentials document behind the failure; a malformed value is ignored, never a reason to drop the event. */
  readonly credentialsDocument?: unknown
}

interface PlatformSessionEvent {
  readonly type: 'platform-session'
  readonly session: PlatformSession | null
}

type DesktopHostEvent = ReadyEvent | FatalEvent | PlatformSessionEvent | {
  readonly type: 'starting'
  readonly formats?: unknown
  readonly runId: PluginOperationRunId
} | DesktopHostShutdownComplete | {
  readonly type: 'file-drag-resource'
  readonly requestId: number
  readonly resource: { readonly path: string; readonly sha256: string; readonly size: number } | null
  readonly error?: string
} | DesktopUpdateTaskReply | {
  readonly type: 'quit-inspection'
  readonly requestId: number
  readonly activeTasks: boolean
  readonly scheduledTasks: boolean
  readonly error?: string
}

/** Correlated answer to one shell control request. */
type DesktopHostControlResponse = Extract<DesktopHostEvent, { readonly requestId: number }>

/** What quitting now would affect, as reported by the Host. */
export interface DesktopQuitInspection {
  readonly activeTasks: boolean
  readonly scheduledTasks: boolean
}

/** Quit inspection deadline; a slower Host counts as unknown work and the shell asks before quitting. */
export const QUIT_INSPECTION_DEADLINE_MS = 2_000

/**
 * Milliseconds Main waits for each update control action. `park` flushes every parked Session and `resume` restores
 * them from storage; the other actions do no more than drain admitted requests.
 */
const UPDATE_TASK_DEADLINE_MS: Readonly<Record<DesktopUpdateTaskAction, number>> = {
  inspect: 10_000, hold: 10_000, release: 10_000, lock: 10_000, unlock: 10_000, park: 30_000, resume: 60_000,
}

const MAX_HOST_DIAGNOSTIC_CHARS = 64 * 1024
/**
 * Limit of one V8 young-generation semi-space in the Host, in MiB. Without it the young generation grows to a limit
 * V8 derives from the machine's memory during startup and stays committed while the Host is busy.
 */
const HOST_MAX_SEMI_SPACE_MIB = 16
const runIdSchema = z.uuid()
const updateActivitySchema: z.ZodType<DesktopHostActivity> = z.strictObject({
  agents: z.int().nonnegative(),
  held: z.int().nonnegative(),
  tasks: z.int().nonnegative(),
  terminals: z.boolean(),
  ending: z.strictObject({ tasks: z.int().nonnegative(), terminals: z.boolean() }),
}).refine(({ agents, held, tasks, terminals, ending }) => held <= agents && ending.tasks <= tasks && (terminals || !ending.terminals))

function isOwnedHostUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:')
      && url.hostname === '127.0.0.1' && url.username === '' && url.password === ''
      && url.pathname === '/' && url.search === '' && url.hash === ''
  } catch (_invalidUrl) {
    return false
  }
}

function isDesktopHostEvent(message: unknown): message is DesktopHostEvent {
  if (typeof message !== 'object' || message === null || !('type' in message)) return false
  const candidate = message as Record<string, unknown>
  switch (candidate.type) {
    case 'starting':
      return runIdSchema.safeParse(candidate.runId).success
    case 'shutdown-complete':
      return true
    case 'ready':
      return isOwnedHostUrl(candidate.url)
    case 'platform-session': {
      const session = candidate.session
      if (session === null) return true
      if (typeof session !== 'object' || !('origin' in session) || !('token' in session)
        || typeof session.origin !== 'string' || typeof session.token !== 'string' || session.token.length === 0) return false
      if (!('userId' in session) || (session.userId !== null
        && (typeof session.userId !== 'string' || session.userId.length === 0))) return false
      if ('embeddedPageDist' in session && typeof session.embeddedPageDist !== 'string') return false
      if ('requestHeaders' in session && (typeof session.requestHeaders !== 'object' || session.requestHeaders === null
        || Array.isArray(session.requestHeaders)
        || Object.entries(session.requestHeaders).some(([name, value]) => typeof value !== 'string'
          || name !== name.toLowerCase() || /[\r\n]/.test(value)
          || ['authorization', 'x-dsh-auth-token', 'host', 'content-length', 'transfer-encoding', 'connection', 'content-type'].includes(name)))) return false
      try {
        const url = new URL(session.origin)
        return url.origin === session.origin && !url.username && !url.password
          && (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
      } catch { return false }
    }
    case 'fatal':
      return typeof candidate.message === 'string' && (candidate.diagnostic === undefined || typeof candidate.diagnostic === 'string')
    case 'update-tasks':
      return Number.isSafeInteger(candidate.requestId) && (candidate.error === undefined
        ? updateActivitySchema.safeParse(candidate.activity).success
        : typeof candidate.error === 'string' && candidate.activity === null)
    case 'file-drag-resource': {
      const resource = candidate.resource
      return Number.isSafeInteger(candidate.requestId) && (candidate.error === undefined || typeof candidate.error === 'string')
        && (resource === null || (typeof resource === 'object' && 'path' in resource && typeof resource.path === 'string'
          && 'sha256' in resource && typeof resource.sha256 === 'string' && /^[a-f0-9]{64}$/u.test(resource.sha256)
          && 'size' in resource && typeof resource.size === 'number' && Number.isSafeInteger(resource.size) && resource.size >= 0))
    }
    case 'quit-inspection':
      return Number.isSafeInteger(candidate.requestId) && typeof candidate.activeTasks === 'boolean'
        && typeof candidate.scheduledTasks === 'boolean' && (candidate.error === undefined || typeof candidate.error === 'string')
    default:
      return false
  }
}

/** A spawned Host process whose exit is observed. */
export interface DesktopOwnedChild {
  readonly child: DesktopHostChild
  /** Resolves when the process exited and its output ended. */
  readonly exited: Promise<unknown>
}

/**
 * Wait for a process that was asked to stop, and force it to when it takes too long.
 * @param owned - process that received its stop request.
 * @returns whether it exited without a signal from here; rejects when it survives SIGKILL.
 */
export async function awaitHostExit({ child, exited }: DesktopOwnedChild): Promise<boolean> {
  if (await exitsWithin(exited, 10_000)) return true
  child.kill('SIGTERM')
  if (!await exitsWithin(exited, 5_000)) {
    child.kill('SIGKILL')
    if (!await exitsWithin(exited, 5_000)) throw new Error('dsh desktop host did not exit after SIGKILL')
  }
  return false
}

async function exitsWithin(exit: Promise<unknown>, milliseconds: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => { resolve(false) }, milliseconds)
    timer.unref()
  })
  try {
    return await Promise.race([exit.then(() => true), timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/** Host readiness plus the parent-owned credential used only by the main process. */
export interface DesktopHostReady {
  readonly url: string
  readonly injections?: readonly unknown[] | undefined
  /** Cookie header for the owned Host; synthesized locally and never received from the renderer. */
  readonly authenticationCookie: string
}

/** The child has exited, but task teardown did not finish successfully. */
export class DesktopHostUncleanExitError extends Error {}

/**
 * A Host failure reported over IPC before the process exited. `message` is what
 * the Host chose to show; `diagnostic` is its complete inspected error, kept
 * separately so a crash report can print it verbatim instead of a string escaped
 * inside another error's properties.
 */
export class DesktopHostFatalError extends Error {
  readonly #diagnostic: string | undefined

  /**
   * @param message - The Host's failure message.
   * @param diagnostic - The Host's inspected error, when the Host supplied one.
   */
  constructor(message: string, diagnostic: string | undefined) {
    super(message)
    this.#diagnostic = diagnostic
  }

  /** The Host's inspected error; a getter so `util.inspect` of this error does not repeat it as an escaped property. */
  get diagnostic(): string | undefined { return this.#diagnostic }
}

function desktopHostEntry(runtimeDir: string): string {
  return join(runtimeDir, 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'index.js')
}

/**
 * AppImage 的启动脚本把挂载目录加入 PATH、LD_LIBRARY_PATH 等变量；应用退出后该目录可能消失，独立 Host 及其命令不能依赖它。
 * @param environment - 从主进程或登录 Shell 取得的环境。
 * @returns 去除挂载目录路径后的环境；不是从 AppImage 启动时原样返回。
 */
function withoutAppImageMount(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const mount = environment.APPDIR
  if (mount === undefined || !/^\/[^/]/u.test(mount)) return environment
  return Object.fromEntries(Object.entries(environment).flatMap<[string, string | undefined]>(([name, value]) => {
    if (value === undefined || !value.includes(mount)) return [[name, value]]
    const paths = value.split(':').filter(path => path !== mount && !path.startsWith(`${mount}/`))
    return paths.every(path => path === '') ? [] : [[name, paths.join(':')]]
  }))
}

/**
 * 只启动候选 Host 的认证握手，不提供密钥、项目目录或 keeper 通道。
 * @param node - 实际用于启动候选 Host 的可执行文件。
 * @param runtimeDir - 已校验的候选运行目录。
 * @returns 候选声明的工作格式；未声明时不保留工作，启动或退出失败则拒绝更新。
 */
export async function probeDesktopHost(node: string, runtimeDir: string): Promise<DesktopHandoffFormats | undefined> {
  const child = spawn(node, ['--expose-internals', desktopHostEntry(runtimeDir)], {
    env: desktopNodeEnvironment(node, undefined, process.env), stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    // 独立 Node 是控制台程序，由无控制台的 Electron 启动时会弹出窗口。
    windowsHide: true,
  })
  let started = false
  const result = { stopped: false }
  let formats: DesktopHandoffFormats | undefined
  let failure: Error | undefined
  child.on('error', (error) => { failure = error })
  child.on('message', (message: unknown) => {
    if (isDesktopHostEvent(message) && message.type === 'starting' && !started) {
      started = true
      formats = desktopHandoffFormats(message.formats)
      child.send({ type: 'shutdown' }, (error) => { if (error !== null) failure = error })
    } else if (isDesktopHostEvent(message) && message.type === 'shutdown-complete' && started) result.stopped = true
    else child.kill('SIGTERM')
  })
  const exited = new Promise<void>((resolve) => { child.once('close', () => { resolve() }) })
  const graceful = await awaitHostExit({ child, exited })
  if (failure !== undefined) throw failure
  if (!graceful || !result.stopped || child.exitCode !== 0) throw new HarnessError('desktop update: candidate Host did not complete preflight', 'DESKTOP_UPDATE_PROBE_FAILED')
  return formats
}

/** Launch configuration and Main-process listeners for one Desktop Host. */
export interface DesktopHostProcessOptions {
  /**
   * 独立运行时不能依赖主进程的进程组、日志管道或 AppImage 挂载目录。Windows 上只有 detached 子进程不加入
   * 主进程的 Job Object，否则主进程退出时系统会一并结束它。
   */
  readonly independent?: boolean
  /** 有待接管的工作时，校验通过后才能发送认证密钥。 */
  readonly expectedFormats?: DesktopHandoffFormats | undefined
  /** 授权启动应用前的持久化提交；拒绝时不向子进程发送密钥。 */
  readonly beforeActivate?: (() => Promise<void>) | undefined
  /** Loopback inspector port for workspace development. */
  readonly inspectPort?: number | undefined
  /** Environment inherited by the Host and its plugin subprocesses. Defaults to the current process environment. */
  readonly environment?: NodeJS.ProcessEnv
  /** Dependency payload exposed to the profile as `DSH_PRIMARY_RUNTIME`. */
  readonly primaryRuntime?: string
  /** Bundled pnpm entry and Node launcher directory, scoped to package operations. */
  readonly packageManager?: { readonly pnpm: string; readonly nodeBin: string }
  /** Absolute path of the receiver preinstalled by Desktop. */
  readonly frameReceiverPath?: string
  /** Receives the first unexpected child failure, including after readiness. */
  readonly onFailure?: ((error: Error) => void) | undefined
  /** Private credential updates for embedded Platform views. */
  readonly onPlatformSession?: (session: PlatformSession | null) => void
  /** Diagnostic sink; malformed records are ignored without failing the Host. */
  readonly onPluginOperation?: (record: PluginOperationRecord) => void
  /** 在启动公告校验通过后才把待接管工作告知候选。 */
  readonly keeperChannel?: DesktopHostChannel
  /** Feature exchanges attached before the spawned Host sends its first message. */
  readonly channels?: readonly DesktopHostChannel[]
}

/** 一个独立 Node 或 Electron Node 模式下的 Web 后端进程。 */
export class DesktopHostProcess {
  readonly #authentication = new DesktopParentAuthentication()
  private runId: PluginOperationRunId | undefined
  private child: ChildProcess | undefined
  private announced: DesktopHandoffFormats | undefined
  private authorizing: Promise<void> | undefined

  /** 当前 Host 实际声明的工作格式；旧版 Host 没有声明。 */
  get formats(): DesktopHandoffFormats | undefined { return this.announced }
  private readyResolve!: (ready: DesktopHostReady) => void
  private readyReject!: (error: Error) => void
  private readonly readyPromise = new Promise<DesktopHostReady>((resolve, reject) => {
    this.readyResolve = resolve
    this.readyReject = reject
  })
  private exitPromise: Promise<void> | undefined
  private stderr = ''
  private failureReported = false
  private stopping = false
  private shutdownCompleted = false
  /** Receives the process when it stays behind to keep work; set while a stop allows that. */
  private keep: ((owned: DesktopOwnedChild, units: unknown) => void) | undefined
  private readonly released = Promise.withResolvers<void>()
  private kept = false
  private nextControlId = 1
  private readonly controlRequests = new Map<number, {
    resolve: (response: DesktopHostControlResponse) => void
    reject: (error: Error) => void
  }>()

  /**
   * @param node - 独立 Node 或 Electron 可执行文件的绝对路径。
   * @param runtimeDir - Immutable packages carried by the current application.
   * @param projectDir - Desktop plugin profile and child working directory.
   * @param options - Launch configuration and listeners for this child.
   */
  constructor(
    private readonly node: string,
    private readonly runtimeDir: string,
    private readonly projectDir: string,
    private readonly options: DesktopHostProcessOptions = {},
  ) {}

  /**
   * Start this child once and await its Web application URL.
   * @returns Ready facts supplied by the child after application startup.
   */
  async start(): Promise<DesktopHostReady> {
    if (this.child !== undefined) return this.readyPromise
    const entry = desktopHostEntry(this.runtimeDir)
    const { inspectPort, primaryRuntime, packageManager, frameReceiverPath, environment = process.env, channels = [] } = this.options
    const independent = this.options.independent === true
    const child = spawn(this.node, [
      '--expose-internals',
      `--max-semi-space-size=${String(HOST_MAX_SEMI_SPACE_MIB)}`,
      ...(inspectPort === undefined ? [] : [`--inspect=127.0.0.1:${String(inspectPort)}`]),
      entry,
      this.runtimeDir,
      this.projectDir,
      // Empty asks the Host for the payload beside its runtime directory, so that layout has one owner.
      primaryRuntime ?? '',
      ...packageManager === undefined ? [] : [packageManager.pnpm, packageManager.nodeBin],
      ...(frameReceiverPath === undefined ? [] : ['--frame-receiver-path', frameReceiverPath]),
    ], {
      cwd: this.projectDir,
      env: {
        ...desktopNodeEnvironment(this.node, undefined, independent ? withoutAppImageMount(environment) : environment),
        DSH_DESKTOP_RESUME_SCHEDULE: '1',
      },
      detached: independent,
      stdio: independent ? ['ignore', 'ignore', 'ignore', 'ipc'] : ['ignore', 'pipe', 'pipe', 'ipc'],
    })
    this.child = child
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => { this.stderr = (this.stderr + chunk).slice(-MAX_HOST_DIAGNOSTIC_CHARS) })
    child.stdout?.pipe(process.stdout)
    const attach = (channel: DesktopHostChannel) => channel.attach(child, {
      fail: (error) => { this.fail(error) },
      stopping: () => this.stopping,
    })
    const receivers = channels.map(attach)
    child.on('message', (message: unknown) => {
      if (typeof message === 'object' && message !== null && 'type' in message && message.type === 'plugin-operation') {
        const record = 'record' in message ? parsePluginOperationRecord(message.record) : undefined
        if (record !== undefined && record.runId === this.runId) {
          try { this.options.onPluginOperation?.(record) }
          catch (_error) {
            // Diagnostic persistence cannot invalidate the Host's business IPC channel.
            console.error('desktop plugin operation diagnostic sink failed')
          }
        }
        return
      }
      if (receivers.some(receive => receive(message))) return
      if (!isDesktopHostEvent(message)) {
        this.fail(new Error('dsh desktop host sent an invalid IPC event'))
        child.kill('SIGTERM')
        return
      }
      if (message.type === 'starting') {
        if (this.runId === undefined && !this.failureReported && !this.stopping) {
          this.runId = message.runId
          this.announced = desktopHandoffFormats(message.formats)
          this.authorizing = this.authorize(child, () => {
            if (this.options.keeperChannel !== undefined) receivers.push(attach(this.options.keeperChannel))
          }).catch((error: unknown) => {
            this.fail(error instanceof Error ? error : new Error(String(error)))
            child.kill('SIGTERM')
          })
        }
      }
      else if (message.type === 'ready') {
        void this.#authentication.readyCookie().then((authenticationCookie) => {
          if (this.failureReported || this.stopping) return
          this.readyResolve({ url: message.url, injections: message.injections, authenticationCookie })
        }, (error: unknown) => {
          this.fail(error instanceof Error ? error : new Error(String(error)))
          child.kill('SIGTERM')
        })
      }
      else if (message.type === 'platform-session') this.options.onPlatformSession?.(message.session)
      else if (message.type === 'shutdown-complete') {
        if (!this.stopping) this.fail(new Error('dsh desktop host acknowledged an unrequested shutdown'))
        this.shutdownCompleted = this.stopping
        if (message.units !== undefined && this.keep !== undefined) {
          this.kept = true
          this.keep({ child, exited: this.exitPromise as Promise<void> }, message.units)
          this.released.resolve()
        }
      }
      else if (message.type === 'fatal') {
        const error = new DesktopHostFatalError(message.message, message.diagnostic)
        // The Host's typed rejection is rebuilt as the cause, so recovery routes on its name and code as it would in the Host.
        const rejected = parseCredentialsDocumentFailure(message.credentialsDocument)
        if (rejected !== undefined) {
          error.cause = invalidCredentialsDocument(rejected.path, rejected.issue, `credentials-local: the Host rejected the document at ${rejected.path}`)
        }
        this.fail(error)
      }
      else {
        const request = this.controlRequests.get(message.requestId)
        if (message.error === undefined) request?.resolve(message)
        else request?.reject(new Error(message.error))
      }
    })
    child.once('error', (error) => { this.fail(error) })
    this.exitPromise = new Promise<void>((resolve) => {
      child.once('close', (code) => {
        const suffix = this.stderr.trim() === '' ? '' : `: ${this.stderr.trim()}`
        if (code !== 0 && code !== null) this.fail(new Error(`dsh desktop host exited with ${String(code)}${suffix}`))
        else this.fail(new Error(`dsh desktop host stopped${suffix}`))
        resolve()
      })
    })
    return this.readyPromise
  }

  private async authorize(child: ChildProcess, attachKeepers: () => void): Promise<void> {
    const { expectedFormats, beforeActivate } = this.options
    if (expectedFormats !== undefined && !compatibleDesktopHandoff(expectedFormats, this.announced)) {
      throw new HarnessError('desktop update: Host cannot accept retained work', 'DESKTOP_UPDATE_INCOMPATIBLE')
    }
    await beforeActivate?.()
    if (this.stopping || this.failureReported) return
    attachKeepers()
    await this.#authentication.deliver(child)
  }

  /**
   * Run one update control action in the Host.
   * @param action - Inspection, step hold, admission lock, or transfer of held work across a Host restart.
   * @returns Activity after the action. Rejects when the Host refuses the action, is unavailable, or misses the
   * action's deadline; a timed-out `park` or `resume` may still complete in the Host, and both are safe to repeat.
   */
  async updateTasks(action: DesktopUpdateTaskAction): Promise<DesktopHostActivity> {
    const response = await this.control(
      { type: 'update-tasks', action }, UPDATE_TASK_DEADLINE_MS[action], `desktop update: task ${action} timed out`, 'desktop update',
    )
    if (response.type !== 'update-tasks' || response.activity === null) {
      throw new Error('desktop update: Host answered with a different control response')
    }
    return response.activity
  }

  /**
   * Ask the Host what quitting now would interrupt.
   * @returns Active tasks and armed scheduled reminders; rejects when the Host is unavailable or misses
   * {@link QUIT_INSPECTION_DEADLINE_MS}, and the shell then asks before quitting.
   */
  async inspectQuit(): Promise<DesktopQuitInspection> {
    const response = await this.control({ type: 'quit-inspection' }, QUIT_INSPECTION_DEADLINE_MS, 'desktop quit: inspection timed out', 'desktop quit')
    if (response.type !== 'quit-inspection') throw new Error('desktop quit: Host answered with a different control response')
    return { activeTasks: response.activeTasks, scheduledTasks: response.scheduledTasks }
  }

  /**
   * @param address - Session-scoped file reference.
   * @param signal - preparation cancellation.
   * @returns privately authorized local resource, or null when nonlocal.
   */
  async resolveDragResource(address: string, signal?: AbortSignal): Promise<
    { readonly path: string; readonly sha256: string; readonly size: number } | null
  > {
    const response = await this.control({ type: 'file-drag-resource', address }, 12_000, 'File drag authorization timed out', 'file drag', signal)
    if (response.type !== 'file-drag-resource') throw new Error('Host returned a different control response')
    return response.resource
  }

  private async control(
    request: { readonly type: 'update-tasks'; readonly action: DesktopUpdateTaskAction } | { readonly type: 'quit-inspection' }
      | { readonly type: 'file-drag-resource'; readonly address: string },
    deadlineMs: number, deadlineMessage: string, operation: string, signal?: AbortSignal,
  ): Promise<DesktopHostControlResponse> {
    const child = this.child
    if (child === undefined || !child.connected || this.failureReported || this.stopping) {
      throw new Error(`${operation}: Host is unavailable`)
    }
    signal?.throwIfAborted()
    const requestId = this.nextControlId++
    let timer: ReturnType<typeof setTimeout> | undefined
    const abort = (): void => {
      if (request.type === 'file-drag-resource' && child.connected) child.send({ type: 'file-drag-cancel', requestId }, (_error) => {
        // The request still rejects locally if the Host has disconnected.
      })
      const reason: unknown = signal?.reason
      this.controlRequests.get(requestId)?.reject(reason instanceof Error ? reason : new Error(deadlineMessage))
    }
    try {
      return await new Promise<DesktopHostControlResponse>((resolve, reject) => {
        this.controlRequests.set(requestId, { resolve, reject })
        timer = setTimeout(abort, deadlineMs)
        signal?.addEventListener('abort', abort, { once: true })
        child.send({ ...request, requestId }, (error) => { if (error !== null) reject(error) })
      })
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      this.controlRequests.delete(requestId)
    }
  }

  /**
   * Request teardown and await child exit, escalating termination when needed.
   * @param requireGraceful - Reject update handoff after forced termination or unsuccessful child exit.
   * @param keep - Allows the Host to leave its commands and terminals running for the next one. When it does, its
   * application is disposed but the process stays; `keep` receives that process and must end it eventually.
   * @returns Completion of owned process teardown. DesktopHostUncleanExitError confirms exit but refuses installation;
   * other failures do not confirm exit.
   */
  async stop(requireGraceful = false, keep?: (owned: DesktopOwnedChild, units: unknown) => void): Promise<void> {
    const child = this.child
    if (child === undefined) return
    this.stopping = true
    this.keep = keep
    this.options.onPlatformSession?.(null)
    const request: DesktopHostShutdownRequest = { type: 'shutdown', ...keep === undefined ? {} : { keepWork: true } }
    if (child.connected) child.send(request, (error) => { if (error !== null) this.fail(error) })
    const graceful = await awaitHostExit({ child, exited: Promise.race([this.exitPromise, this.released.promise]) })
    await this.authorizing
    this.child = undefined
    if (this.kept) return
    if (requireGraceful && (!graceful || child.exitCode !== 0 || !this.shutdownCompleted)) {
      // This diagnostic reaches expandable UI; arbitrary plugin stderr can contain credentials.
      throw new DesktopHostUncleanExitError(`desktop update: Host did not complete graceful task teardown (exit ${String(child.exitCode)}, signal ${String(child.signalCode)}, shutdown acknowledged ${String(this.shutdownCompleted)}, graceful deadline exceeded ${String(!graceful)})`)
    }
  }

  private fail(error: Error): void {
    // The session and every request belong to a later Host by now.
    if (this.kept) return
    if (this.runId !== undefined) Object.assign(error, { hostRunId: this.runId })
    this.options.onPlatformSession?.(null)
    this.readyReject(error)
    for (const request of this.controlRequests.values()) request.reject(error)
    this.controlRequests.clear()
    if (!this.failureReported && !this.stopping) {
      this.failureReported = true
      try { this.options.onFailure?.(error) } catch (listenerError) {
        console.error('desktop host failure listener failed', listenerError)
      }
    }
  }
}
