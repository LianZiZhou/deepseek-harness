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
  readonly code = 'SELF_ATTACH_FORBIDDEN'
  readonly sessionId: string

  constructor(sessionId: string) {
    super(`Refusing to attach to background session "${sessionId}" from inside itself (${DSH_BG_SESSION_ID_ENV}=${sessionId})`)
    this.name = 'SelfAttachError'
    this.sessionId = sessionId
  }
}

/** Error returned by the supervisor daemon with an optional machine-readable code. */
export class BgSupervisorRpcError extends Error {
  readonly code?: string

  constructor(message: string, code?: string) {
    super(message)
    this.name = 'BgSupervisorRpcError'
    if (code !== undefined) this.code = code
  }
}

/**
 * Guard against recursive self-attach loops inside supervised background sessions.
 * @throws {SelfAttachError} when `env.DSH_BG_SESSION_ID` matches `targetSessionId`.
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

export interface BgSupervisorClientOptions {
  /** Override `$DSH_HOME` directory. */
  dshHome?: string
  /** Optional custom daemon launch command `[command, ...args]` for `ensureDaemon()`. */
  daemonLauncher?: { command: string; args: string[] }
  /** Environment mapping inspected for `DSH_BG_SESSION_ID` (defaults to `process.env`). */
  env?: NodeJS.ProcessEnv
}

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

export class BgSupervisorClient {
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

  /** Check whether a supervisor daemon is currently listening. */
  async ping(): Promise<{ pid: number; activeCount: number } | undefined> {
    try {
      const res = await this.sendRequest({ op: 'ping' }, 1_000)
      if (res.ok && res.op === 'ping') return { pid: res.pid, activeCount: res.activeCount }
      return undefined
    } catch {
      return undefined
    }
  }

  /** Ensure the supervisor daemon is running, spawning it detached if needed. */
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

  /** Spawn a new background session (auto-starting the daemon if needed). */
  async spawn(request: BgSpawnRequest): Promise<BgSessionState> {
    await this.ensureDaemon()
    const res = await this.sendRequest({ op: 'spawn', request })
    return this.unwrap(res, 'spawn').session
  }

  /** List all background sessions, falling back to disk state if daemon is not running. */
  async list(): Promise<BgSessionState[]> {
    if ((await this.ping()) === undefined) {
      return this.store.listStates(true)
    }
    const res = await this.sendRequest({ op: 'list' })
    return this.unwrap(res, 'list').sessions
  }

  /** Read tail logs for one session (falls back to disk if daemon is not running). */
  async logs(idOrPrefix: string, lines = 200): Promise<{ session: BgSessionState; content: string }> {
    if ((await this.ping()) === undefined) {
      const session = this.store.reconcileState(this.store.resolveId(idOrPrefix))
      return { session, content: this.store.readLogTail(session.id, lines) }
    }
    const res = await this.sendRequest({ op: 'logs', id: idOrPrefix, lines, follow: false })
    const unwrapped = this.unwrap(res, 'logs')
    return { session: unwrapped.session, content: unwrapped.content }
  }

  /** Gracefully stop a running background session. */
  async stop(idOrPrefix: string, timeoutMs = 3_000): Promise<BgSessionState> {
    if ((await this.ping()) === undefined) {
      const state = this.store.reconcileState(this.store.resolveId(idOrPrefix))
      if (state.status !== 'running' && state.status !== 'starting') return state
      await this.ensureDaemon()
    }
    const res = await this.sendRequest({ op: 'stop', id: idOrPrefix, timeoutMs }, timeoutMs + 5_000)
    return this.unwrap(res, 'stop').session
  }

  /** Force-kill a background session immediately. */
  async kill(idOrPrefix: string): Promise<BgSessionState> {
    await this.ensureDaemon()
    const res = await this.sendRequest({ op: 'kill', id: idOrPrefix })
    return this.unwrap(res, 'kill').session
  }

  /** Respawn an exited background session with its original configuration. */
  async respawn(idOrPrefix: string): Promise<BgSessionState> {
    await this.ensureDaemon()
    const res = await this.sendRequest({ op: 'respawn', id: idOrPrefix })
    return this.unwrap(res, 'respawn').session
  }

  /** Remove one background session, honoring two-step worktree confirmation flags. */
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
   * Attach to a live (or recently exited) background session, streaming backlog
   * and live output chunks to `onOutput` and returning a handle for stdin & detach.
   * Refuses recursive self-attach when `DSH_BG_SESSION_ID` matches the target session.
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
