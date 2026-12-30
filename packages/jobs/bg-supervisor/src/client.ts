/**
 * IPC client for talking to {@link BgSupervisorDaemon}, including automatic
 * daemon startup, read-only disk fallback when the daemon is idle, and the
 * recursive self-attach guard (`DSH_BG_SESSION_ID`).
 *
 * @module @deepseek-ai/dsh-bg-supervisor/client
 */

import { spawn } from 'node:child_process'
import { createConnection, type Socket } from 'node:net'
import { BgSessionStore } from './store.ts'
import {
  DSH_BG_SESSION_ID_ENV,
  type BgRemoveOptions,
  type BgRpcRequest,
  type BgRpcResponse,
  type BgSessionState,
  type BgSpawnRequest,
  type BgStreamFrame,
} from './types.ts'

/** Thrown when a process inside a background session attempts to attach to itself. */
export class SelfAttachError extends Error {
  /** 供调用方识别会话连接自身的固定错误码。 */
  readonly code = 'SELF_ATTACH_FORBIDDEN'
  /** 当前进程所属且尝试连接的后台会话 ID。 */
  readonly sessionId: string

  constructor(sessionId: string) {
    super(`Refusing to attach to background session "${sessionId}" from inside itself (${DSH_BG_SESSION_ID_ENV}=${sessionId})`)
    this.name = 'SelfAttachError'
    this.sessionId = sessionId
  }
}

/** Error returned by the supervisor daemon with an optional machine-readable code. */
export class BgSupervisorRpcError extends Error {
  /** 守护进程提供的错误码；只有错误消息时此字段缺省。 */
  readonly code?: string

  constructor(message: string, code?: string) {
    super(message)
    this.name = 'BgSupervisorRpcError'
    if (code !== undefined) this.code = code
  }
}

/**
 * 防止后台进程递归连接自身。
 * @param targetSessionId - 已解析的完整目标会话 ID。
 * @param env - 提供 `DSH_BG_SESSION_ID` 的环境，默认使用当前进程环境。
 * @throws {SelfAttachError} 目标 ID 与环境中非空的当前会话 ID 相同时抛出。
 */
export function assertNotSelfAttach(
  targetSessionId: string,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const current = env[DSH_BG_SESSION_ID_ENV]?.trim()
  if (current !== undefined && current.length > 0 && current === targetSessionId) {
    throw new SelfAttachError(targetSessionId)
  }
}

/** 客户端的状态目录、守护进程启动命令及环境配置。 */
export interface BgSupervisorClientOptions {
  /** Override `$DSH_HOME` directory. */
  dshHome?: string
  /** Optional custom daemon launch command `[command, ...args]` for `ensureDaemon()`. */
  daemonLauncher?: { command: string; args: string[] }
  /** Environment mapping inspected for `DSH_BG_SESSION_ID` (defaults to `process.env`). */
  env?: NodeJS.ProcessEnv
}

/** 已建立的输出流连接。调用方可断开连接而不停止后台会话，并通过 `done` 等待连接结束。 */
export interface AttachStreamHandle {
  /** Session snapshot received when the stream connected. */
  readonly session: BgSessionState
  /** Send raw stdin data to the attached child process. */
  sendStdin(data: string): void
  /** Detach cleanly without stopping the background session. */
  detach(): void
  /** Resolves when the stream ends (either detached or child exited). */
  readonly done: Promise<BgSessionState | undefined>
}

/** 通过本地 IPC 管理后台会话，守护进程不可达时可从磁盘查询状态和日志。 */
export class BgSupervisorClient {
  /** 用于定位守护进程、解析会话 ID 和读取离线状态的本地存储。 */
  readonly store: BgSessionStore
  private readonly daemonLauncher: { command: string; args: string[] }
  private readonly env: NodeJS.ProcessEnv

  constructor(options: BgSupervisorClientOptions = {}) {
    this.store = new BgSessionStore(options.dshHome)
    this.env = options.env ?? process.env
    this.daemonLauncher = options.daemonLauncher ?? {
      command: process.execPath,
      args: process.argv[1] !== undefined ? [process.argv[1], '_bg-daemon'] : ['_bg-daemon'],
    }
  }

  /** Send one single-shot JSON RPC request and await the single-line JSON reply. */
  private sendRequest(request: BgRpcRequest, timeoutMs = 10_000): Promise<BgRpcResponse> {
    return new Promise((resolve, reject) => {
      const socket = createConnection(this.store.socketPath)
      let buffer = ''
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        socket.destroy()
        reject(new Error(`bg-supervisor request "${request.op}" timed out after ${timeoutMs}ms`))
      }, timeoutMs)

      const finish = (err?: Error, response?: BgRpcResponse): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        socket.removeAllListeners()
        socket.destroy()
        if (err !== undefined) reject(err)
        else if (response !== undefined) resolve(response)
        else reject(new Error('bg-supervisor closed connection without responding'))
      }

      socket.once('error', (error: Error) => {
        finish(error)
      })
      socket.once('connect', () => {
        socket.write(`${JSON.stringify(request)}\n`)
      })
      socket.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8')
        const idx = buffer.indexOf('\n')
        if (idx === -1) return
        const line = buffer.slice(0, idx).trim()
        try {
          const parsed = JSON.parse(line) as BgRpcResponse
          finish(undefined, parsed)
        } catch (error: unknown) {
          finish(error instanceof Error ? error : new Error(String(error)))
        }
      })
      socket.once('end', () => {
        if (!settled) finish(new Error('bg-supervisor closed connection without responding'))
      })
    })
  }

  /**
   * 探测已有守护进程，不尝试启动它。
   * @returns 进程 ID 和活跃会话数；超时、连接失败或未收到有效响应时返回 `undefined`。
   */
  async ping(): Promise<{ pid: number; activeCount: number } | undefined> {
    try {
      const res = await this.sendRequest({ op: 'ping' }, 1_000)
      if (res.ok && res.op === 'ping') return { pid: res.pid, activeCount: res.activeCount }
      return undefined
    } catch {
      return undefined
    }
  }

  /**
   * 在探测失败时启动独立的守护进程并等待其响应。
   * @param startupTimeoutMs - 启动后允许轮询的毫秒数。
   * @throws 超时仍未收到有效响应时拒绝。
   */
  async ensureDaemon(startupTimeoutMs = 5_000): Promise<void> {
    if ((await this.ping()) !== undefined) return
    const child = spawn(this.daemonLauncher.command, this.daemonLauncher.args, {
      detached: true,
      stdio: 'ignore',
      env: { ...this.env },
    })
    child.unref()

    const deadline = Date.now() + startupTimeoutMs
    while (Date.now() < deadline) {
      if ((await this.ping()) !== undefined) return
      await new Promise(resolve => setTimeout(resolve, 60))
    }
    throw new Error(`failed to start background supervisor daemon within ${startupTimeoutMs}ms`)
  }

  private unwrap<Op extends Extract<BgRpcResponse, { ok: true }>['op']>(
    response: BgRpcResponse,
    expectedOp: Op,
  ): Extract<BgRpcResponse, { ok: true; op: Op }> {
    if (!response.ok) {
      throw new BgSupervisorRpcError(response.error, response.code)
    }
    if (response.op !== expectedOp) {
      throw new Error(`unexpected bg-supervisor response op "${response.op}" (expected "${expectedOp}")`)
    }
    return response as Extract<BgRpcResponse, { ok: true; op: Op }>
  }

  /**
   * 新建后台会话，必要时先启动守护进程。
   * @param request - 启动配置、参数、工作目录和可选环境。
   * @returns 新会话的启动状态，不等待子进程退出。
   */
  async spawn(request: BgSpawnRequest): Promise<BgSessionState> {
    await this.ensureDaemon()
    const res = await this.sendRequest({ op: 'spawn', request })
    return this.unwrap(res, 'spawn').session
  }

  /**
   * 列出后台会话。探测守护进程失败时，根据进程存活情况更新磁盘记录。
   * @returns 守护进程返回的会话列表，或本地可读取的会话状态。
   */
  async list(): Promise<BgSessionState[]> {
    if ((await this.ping()) === undefined) {
      return this.store.listStates(true)
    }
    const res = await this.sendRequest({ op: 'list' })
    return this.unwrap(res, 'list').sessions
  }

  /**
   * 一次性读取日志末尾，探测守护进程失败时改读本地文件。
   * @param idOrPrefix - 完整的后台会话 ID 或能唯一确定会话的前缀。
   * @param lines - 保留的末尾行数，非正数表示读取全部。
   * @returns 会话状态和日志文本。
   */
  async logs(idOrPrefix: string, lines = 200): Promise<{ session: BgSessionState; content: string }> {
    if ((await this.ping()) === undefined) {
      const session = this.store.reconcileState(this.store.resolveId(idOrPrefix))
      return { session, content: this.store.readLogTail(session.id, lines) }
    }
    const res = await this.sendRequest({ op: 'logs', id: idOrPrefix, lines, follow: false })
    const unwrapped = this.unwrap(res, 'logs')
    return { session: unwrapped.session, content: unwrapped.content }
  }

  /**
   * 请求后台会话正常退出。守护进程不可达且会话已停止时直接返回磁盘状态。
   * @param idOrPrefix - 完整的后台会话 ID 或能唯一确定会话的前缀。
   * @param timeoutMs - 发送 `SIGTERM` 后等待退出的毫秒数，超时不自动强制终止。
   * @returns 退出或等候超时时的状态，可能仍在运行。
   */
  async stop(idOrPrefix: string, timeoutMs = 3_000): Promise<BgSessionState> {
    if ((await this.ping()) === undefined) {
      const state = this.store.reconcileState(this.store.resolveId(idOrPrefix))
      if (state.status !== 'running' && state.status !== 'starting') return state
      await this.ensureDaemon()
    }
    const res = await this.sendRequest({ op: 'stop', id: idOrPrefix, timeoutMs }, timeoutMs + 5_000)
    return this.unwrap(res, 'stop').session
  }

  /**
   * 请求守护进程用 `SIGKILL` 强制终止会话。
   * @param idOrPrefix - 完整的后台会话 ID 或能唯一确定会话的前缀。
   * @returns 守护进程报告的会话状态。
   */
  async kill(idOrPrefix: string): Promise<BgSessionState> {
    await this.ensureDaemon()
    const res = await this.sendRequest({ op: 'kill', id: idOrPrefix })
    return this.unwrap(res, 'kill').session
  }

  /**
   * 使用已保存的启动参数重新启动停止的会话。
   * @param idOrPrefix - 完整的后台会话 ID 或能唯一确定会话的前缀。
   * @returns 沿用原 ID 的新进程状态。
   * @throws 会话仍在启动或运行时拒绝。
   */
  async respawn(idOrPrefix: string): Promise<BgSessionState> {
    await this.ensureDaemon()
    const res = await this.sendRequest({ op: 'respawn', id: idOrPrefix })
    return this.unwrap(res, 'respawn').session
  }

  /**
   * 检查关联工作树后删除会话记录和日志。守护进程不可达时仅允许在本地删除已停止的会话。
   * @param idOrPrefix - 完整的后台会话 ID 或能唯一确定会话的前缀。
   * @param options - 强制停止选项，以及对未提交修改和未推送提交的独立确认。
   * @returns 已删除会话的完整 ID。
   * @throws 会话仍在运行且无法强制停止，或缺少工作树确认时拒绝。
   */
  async remove(idOrPrefix: string, options: BgRemoveOptions = {}): Promise<string> {
    if ((await this.ping()) !== undefined) {
      const res = await this.sendRequest({ op: 'rm', id: idOrPrefix, options })
      return this.unwrap(res, 'rm').removedId
    }
    // No daemon running: run the exact same guard & removal locally.
    const { checkWorktreeRemovalGuard, inspectWorktree } = await import('./worktree-guard.ts')
    const { existsSync } = await import('node:fs')
    const state = this.store.reconcileState(this.store.resolveId(idOrPrefix))
    if (state.status === 'running' || state.status === 'starting') {
      throw new BgSupervisorRpcError(`background session "${state.id}" is still running; stop it first or pass --force`)
    }
    if (state.worktreePath !== undefined && existsSync(state.worktreePath)) {
      const status = await inspectWorktree(state.worktreePath)
      const guard = checkWorktreeRemovalGuard(status, options)
      if (!guard.allowed) {
        throw new BgSupervisorRpcError(guard.reason ?? 'worktree removal refused', guard.code)
      }
    }
    this.store.deleteSessionDir(state.id)
    return state.id
  }

  /**
   * 连接现有守护进程，接收会话的历史输出和实时输出。
   * @param idOrPrefix - 完整的后台会话 ID 或能唯一确定会话的前缀。
   * @param onOutput - 依次接收非空的历史输出及后续输出片段。
   * @param options - `lines` 指定历史行数，`followOnly` 表示只跟踪日志而不接管输入。
   * @returns 可发送输入、断开连接和等待流结束的句柄。
   * @throws {SelfAttachError} 非只读连接的目标是当前进程所属会话时拒绝。
   */
  async attach(
    idOrPrefix: string,
    onOutput: (chunk: string) => void,
    options: { lines?: number; followOnly?: boolean } = {},
  ): Promise<AttachStreamHandle> {
    const resolved = this.store.resolveId(idOrPrefix)
    if (options.followOnly !== true) {
      assertNotSelfAttach(resolved.id, this.env)
    }

    const lines = options.lines ?? 200
    const request: BgRpcRequest = options.followOnly === true
      ? { op: 'logs', id: resolved.id, lines, follow: true }
      : { op: 'attach', id: resolved.id, lines }

    return new Promise((resolve, reject) => {
      const socket: Socket = createConnection(this.store.socketPath)
      let buffer = ''
      let connected = false
      let exitSession: BgSessionState | undefined
      let resolveDone!: (finalSession: BgSessionState | undefined) => void
      const done = new Promise<BgSessionState | undefined>((res) => {
        resolveDone = res
      })

      const processLine = (line: string): void => {
        let frame: BgStreamFrame | BgRpcResponse
        try {
          frame = JSON.parse(line) as BgStreamFrame | BgRpcResponse
        } catch {
          return
        }
        if ('ok' in frame && !frame.ok) {
          const err = new BgSupervisorRpcError(frame.error, frame.code)
          socket.destroy()
          if (!connected) reject(err)
          resolveDone(undefined)
          return
        }
        if (!('frame' in frame)) return
        if (frame.frame === 'attached') {
          connected = true
          if (frame.backlog.length > 0) onOutput(frame.backlog)
          resolve({
            session: frame.session,
            sendStdin(data: string) {
              if (!socket.destroyed && socket.writable) {
                socket.write(`${JSON.stringify({ op: 'stdin', data })}\n`)
              }
            },
            detach() {
              if (!socket.destroyed && socket.writable) {
                socket.write(`${JSON.stringify({ op: 'detach' })}\n`)
                socket.end()
              }
            },
            done,
          })
          return
        }
        if (frame.frame === 'output') {
          onOutput(frame.data)
          return
        }
        if (frame.frame === 'exit') {
          exitSession = frame.session
        }
      }

      socket.once('error', (error: Error) => {
        if (!connected) reject(error)
        resolveDone(exitSession)
      })
      socket.once('connect', () => {
        socket.write(`${JSON.stringify(request)}\n`)
      })
      socket.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8')
        let idx = buffer.indexOf('\n')
        while (idx !== -1) {
          const line = buffer.slice(0, idx).trim()
          buffer = buffer.slice(idx + 1)
          idx = buffer.indexOf('\n')
          if (line.length > 0) processLine(line)
        }
      })
      socket.once('close', () => {
        resolveDone(exitSession)
      })
    })
  }
}
