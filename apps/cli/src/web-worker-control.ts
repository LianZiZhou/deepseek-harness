/** 受监管 Web 进程的换代状态机：校验、等待激活、服务、排空、释放写权。 */

import { Socket } from 'node:net'
import type { WebConnectionLease, WebConnectionSource } from '@deepseek-ai/dsh-host-webserver'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { z } from 'zod'
import { HANDOFF_FORMATS } from './host-handoff/formats.ts'
import { WEB_HANDOFF_PROTOCOL, type WebWorkerMessage } from './web-supervisor-protocol.ts'

/** 受监管 Web 进程的失败类别。 */
export type WebWorkerErrorCode =
  /** 父进程要求停止或已断开；停止等待，不重试。 */
  | 'WEB_WORKER_STOPPED'
  /** 父进程撤销了本次换代；本代继续服务。 */
  | 'WEB_WORKER_DRAIN_CANCELLED'
  /** 父进程未能绑定监听地址；换用其他地址或释放端口。 */
  | 'WEB_WORKER_BIND_FAILED'
  /** 换代模式不支持当前配置或参数；修改后完整重启 `dsh web`。 */
  | 'WEB_WORKER_UNSUPPORTED_CONFIGURATION'
  /** profile 没有启动 WebServer。 */
  | 'WEB_WORKER_SERVER_UNAVAILABLE'

/** 受监管 Web 进程的校验、监听或换代失败。 */
export class WebWorkerError extends HarnessError {
  declare readonly code: WebWorkerErrorCode

  /**
   * @param message - 写入日志并报告父进程的诊断。
   * @param code - 失败类别。
   * @param options - 底层原因。
   */
  constructor(message: string, code: WebWorkerErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'WebWorkerError'
  }
}

/** 与父进程的 IPC 连接；`process` 满足此接口。 */
export interface WebWorkerChannel {
  readonly connected: boolean
  send?(message: WebWorkerMessage, callback: (error: Error | null) => void): boolean
  on(event: 'message', listener: (message: unknown, handle?: unknown) => void): unknown
  on(event: 'disconnect', listener: () => void): unknown
}

/** 旧代停止后仍由本进程持有的命令和终端。 */
export interface WebKeptWork {
  /** 供下一代读取的工作清单。 */
  readonly units: unknown
  /** 最后一项工作结束后完成。 */
  readonly finished: Promise<void>
  /** 结束全部保留的工作。 */
  end(): Promise<void>
}

/** 已恢复工作、可以接收连接的 Host。 */
export interface ActiveWebHost {
  /**
   * 让运行中的工作停在安全点并保存进度。
   * @param signal - 中止等待；已经保存完毕时可以照常完成。
   * @param holdSockets - 暂停父进程转交连接；到达安全点后、拒绝请求前调用。
   * @returns 全部进度保存后完成；拒绝时 Host 已恢复服务。
   */
  drain(signal: AbortSignal, holdSockets: () => Promise<void>): Promise<void>
  /** 撤销一次成功的 {@link drain}，继续已停止的工作。 */
  resume(): Promise<void>
  /** 移交后台工作并停止 Host；完成后本进程不再写入应用状态，没有保留的工作时返回 undefined。时限由父进程控制。 */
  release(): Promise<WebKeptWork | undefined>
  /**
   * 在正常退出时限内停止 Host，并结束其全部工作；可以在 {@link release} 期间调用。
   * @param code - 进程退出码。
   */
  stop(code: number): Promise<void>
}

/** 状态机在各阶段调用的操作。 */
export interface WebWorkerSteps {
  /** 检查配置能否组合；不得写入，因为上一代可能仍在运行。 */
  validate(): Promise<void>
  /** 激活后启动并恢复 Host；只打印帮助等无需监听的命令结束时返回 undefined。 */
  start(connections: WebConnectionSource): Promise<ActiveWebHost | undefined>
}

const parentMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('web-activate') }),
  z.object({ type: z.literal('web-bound'), port: z.int().min(1).max(65535).exactOptional(), error: z.string().exactOptional() }),
  z.object({ type: z.literal('web-socket') }),
  z.object({ type: z.literal('web-drain') }),
  z.object({ type: z.literal('web-sockets-held') }),
  z.object({ type: z.literal('web-drain-cancel') }),
  z.object({ type: z.literal('shutdown') }),
])

/** 父进程持有的监听端口。同一代的 WebServer 重新加载时继续使用已绑定的地址。 */
class ParentConnections implements WebConnectionSource {
  private accept: ((socket: Socket) => void) | undefined
  private bound: { readonly host: string; readonly port: number } | undefined
  private pending: PromiseWithResolvers<number> | undefined
  private refused = false

  constructor(private readonly post: (message: WebWorkerMessage) => Promise<void>, private readonly ended: AbortSignal) {
    ended.addEventListener('abort', () => { this.pending?.reject(ended.reason) }, { once: true })
  }

  /** 父进程是否拒绝了绑定请求。 */
  get bindFailed(): boolean { return this.refused }

  async listen(
    { host, port }: { readonly host: string; readonly port: number }, accept: (socket: Socket) => void,
  ): Promise<WebConnectionLease> {
    this.ended.throwIfAborted()
    if (this.accept !== undefined) {
      throw new WebWorkerError('dsh web: hot upgrade supports one web server', 'WEB_WORKER_UNSUPPORTED_CONFIGURATION')
    }
    if (this.bound !== undefined && (this.bound.host !== host || (port !== 0 && this.bound.port !== port))) {
      throw new WebWorkerError(
        `dsh web: changing the listen address to ${host}:${String(port)} requires restarting dsh web`,
        'WEB_WORKER_UNSUPPORTED_CONFIGURATION',
      )
    }
    this.accept = accept
    try {
      this.bound ??= { host, port: await this.bind(host, port) }
    } catch (error) {
      this.accept = undefined
      throw error
    }
    return { port: this.bound.port, close: () => { this.accept = undefined } }
  }

  /** 处理父进程对绑定请求的答复。 */
  answer(port: number | undefined, error: string | undefined): void {
    if (port !== undefined) { this.pending?.resolve(port); return }
    this.refused = true
    this.pending?.reject(new WebWorkerError(error ?? 'dsh web: the listen address could not be bound', 'WEB_WORKER_BIND_FAILED'))
  }

  /** 交付一个未读连接；必须在收到它的事件内调用。 */
  deliver(socket: Socket): void {
    if (this.accept === undefined) socket.destroy()
    else this.accept(socket)
  }

  private bind(host: string, port: number): Promise<number> {
    const pending = this.pending = Promise.withResolvers<number>()
    void this.post({ type: 'web-listen', host, port })
    return pending.promise
  }
}

/**
 * 运行一代 Web 进程，直到它释放全部工作。父进程断开等同于要求停止。
 * @param channel - 与父进程的连接；调用方须在任何等待之前调用本函数，以免漏掉消息。
 * @param steps - 校验和启动 Host 的操作。
 * @returns 本进程可以退出时完成；校验、启动或交接失败时拒绝，此前已报告父进程。
 */
export async function controlWebWorker(channel: WebWorkerChannel, steps: WebWorkerSteps): Promise<void> {
  const ended = new AbortController()
  /** 父进程要求停止或已断开。 */
  const hasEnded = (): boolean => ended.signal.aborted
  const activated = Promise.withResolvers<undefined>()
  let drainRequested = Promise.withResolvers<AbortController>()
  let socketsHeld: PromiseWithResolvers<undefined> | undefined
  /** 从收到排空请求起，到不可撤销为止。 */
  let draining: AbortController | undefined
  const post = (message: WebWorkerMessage): Promise<void> => new Promise((resolve) => {
    // 发送失败说明父进程已经离开，由 disconnect 事件处理。
    if (!channel.connected || channel.send === undefined) resolve()
    else channel.send(message, () => { resolve() })
  })
  const connections = new ParentConnections(post, ended.signal)
  const stopped = new Promise<undefined>((resolve) => {
    ended.signal.addEventListener('abort', () => { resolve(undefined) }, { once: true })
  })
  const end = (): void => { ended.abort(new WebWorkerError('dsh web: the worker was asked to stop', 'WEB_WORKER_STOPPED')) }
  channel.on('disconnect', end)
  channel.on('message', (value, handle) => {
    const parsed = parentMessageSchema.safeParse(value)
    // 保留工作的消息由 KeeperLinks 在同一通道上处理。
    if (!parsed.success) return
    const message = parsed.data
    switch (message.type) {
      case 'web-activate': activated.resolve(undefined); break
      case 'web-bound': connections.answer(message.port, message.error); break
      // 客户端在传送途中断开时没有句柄。
      case 'web-socket': if (handle instanceof Socket) connections.deliver(handle); break
      // 取消可能紧随其后到达，因此在同一事件内登记。
      case 'web-drain': drainRequested.resolve(draining ??= new AbortController()); break
      case 'web-sockets-held': socketsHeld?.resolve(undefined); break
      case 'web-drain-cancel':
        draining?.abort(new WebWorkerError('dsh web: the upgrade was cancelled', 'WEB_WORKER_DRAIN_CANCELLED'))
        break
      case 'shutdown': end(); break
      default: message satisfies never
    }
  })

  /** 停在安全点并保存进度；返回 false 表示已撤销，Host 恢复服务。 */
  const drain = async (host: ActiveWebHost, cancel: AbortController): Promise<boolean> => {
    const signal = AbortSignal.any([cancel.signal, ended.signal])
    const holdSockets = async (): Promise<void> => {
      signal.throwIfAborted()
      const held = socketsHeld = Promise.withResolvers<undefined>()
      const abort = (): void => { held.reject(signal.reason) }
      signal.addEventListener('abort', abort, { once: true })
      try {
        await Promise.all([post({ type: 'web-hold-sockets' }), held.promise])
      } finally {
        signal.removeEventListener('abort', abort)
      }
    }
    try {
      signal.throwIfAborted()
      await host.drain(signal, holdSockets)
    } catch (error) {
      draining = undefined
      if (!hasEnded()) console.error('dsh web: the running version keeps serving because its work could not be handed over', error)
      return false
    }
    draining = undefined
    if (!signal.aborted) return true
    if (!hasEnded()) await host.resume()
    return false
  }

  /** 移交工作并释放写权；期间收到停止请求时，改按正常退出时限停止。 */
  const release = async (host: ActiveWebHost): Promise<WebKeptWork | undefined> => {
    const stop = (): void => { void host.stop(0) }
    ended.signal.addEventListener('abort', stop, { once: true })
    try { return await host.release() }
    finally { ended.signal.removeEventListener('abort', stop) }
  }

  /** 服务到交接或停止为止。 */
  const serve = async (host: ActiveWebHost): Promise<WebKeptWork | undefined> => {
    await post({ type: 'web-ready' })
    for (;;) {
      const cancel = await Promise.race([drainRequested.promise, stopped])
      if (cancel === undefined || hasEnded()) { await host.stop(0); return undefined }
      drainRequested = Promise.withResolvers()
      if (await drain(host, cancel)) break
      if (!hasEnded()) await post({ type: 'web-resumed' })
    }
    const kept = await release(host)
    await post({ type: 'web-released', ...kept === undefined ? {} : { units: kept.units } })
    return kept
  }

  try {
    await steps.validate()
    await post({ type: 'web-validated', protocol: WEB_HANDOFF_PROTOCOL, formats: HANDOFF_FORMATS })
    await Promise.race([activated.promise, stopped])
    if (hasEnded()) return
    let host: ActiveWebHost
    try {
      const started = await steps.start(connections)
      if (started === undefined) return
      host = started
    } catch (error) {
      // 停止请求会中断启动；绑定失败后父进程也会要求停止，但那是需要报告的错误。
      if (hasEnded() && !connections.bindFailed) return
      throw error
    }
    let kept: WebKeptWork | undefined
    try {
      kept = await serve(host)
    } catch (error) {
      // 状态不明时不能继续服务；已保存的进度留给下一代。
      await host.stop(1)
      throw error
    }
    if (kept === undefined) return
    await Promise.race([kept.finished, stopped])
    if (hasEnded()) await kept.end()
  } catch (error) {
    await post({ type: 'web-fatal', message: error instanceof Error ? error.message : String(error) })
    throw error
  }
}
