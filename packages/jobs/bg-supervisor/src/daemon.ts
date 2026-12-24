/**
 * Background session supervisor daemon listening on a local Unix domain socket
 * (or Windows named pipe). Manages detached child processes, tees output to
 * durable logs and live attach/follow subscribers, and enforces graceful stop,
 * respawn, and two-step worktree removal guards.
 *
 * @module @deepseek-ai/dsh-bg-supervisor/daemon
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, openSync, unlinkSync, type WriteStream } from 'node:fs'
import { createConnection, createServer, type Server, type Socket } from 'node:net'
import { BgSessionStore, isPidAlive } from './store.ts'
import {
  DSH_BG_SESSION_ID_ENV,
  type BgRemoveOptions,
  type BgRpcRequest,
  type BgRpcResponse,
  type BgSessionState,
  type BgSpawnRequest,
  type BgStreamFrame,
} from './types.ts'
import { checkWorktreeRemovalGuard, inspectWorktree } from './worktree-guard.ts'

interface ManagedChild {
  id: string
  child: ChildProcess
  logStream: WriteStream
  subscribers: Set<Socket>
  exitPromise: Promise<BgSessionState>
}

export interface BgSupervisorDaemonOptions {
  /** Override `$DSH_HOME` directory (defaults to `resolveDshHome()`). */
  dshHome?: string
  /** Default CLI entrypoint `[command, ...prefixArgs]` used when spawning profile sessions. */
  cliLauncher?: { command: string; prefixArgs: string[] }
}

function writeJsonLine(socket: Socket, payload: BgRpcResponse | BgStreamFrame): void {
  if (socket.destroyed || !socket.writable) return
  try {
    socket.write(`${JSON.stringify(payload)}\n`)
  } catch (_writeErr: unknown) {
    // Client disconnected mid-write; socket close handler detaches the subscriber.
  }
}

function tryKill(pid: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(pid, signal)
    return true
  } catch (_killErr: unknown) {
    return false
  }
}

function signalProcess(pid: number, signal: NodeJS.Signals): void {
  if (process.platform !== 'win32' && tryKill(-pid, signal)) return
  tryKill(pid, signal)
}

async function isSocketReachable(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createConnection(socketPath)
    const done = (result: boolean): void => {
      probe.removeAllListeners()
      probe.destroy()
      resolve(result)
    }
    probe.once('connect', () => { done(true) })
    probe.once('error', () => { done(false) })
    probe.setTimeout(300, () => { done(false) })
  })
}

/**
 * Local IPC supervisor daemon owning detached background sessions.
 */
export class BgSupervisorDaemon {
  readonly store: BgSessionStore
  private readonly cliLauncher: { command: string; prefixArgs: string[] }
  private server: Server | undefined
  private readonly managed = new Map<string, ManagedChild>()

  constructor(options: BgSupervisorDaemonOptions = {}) {
    this.store = new BgSessionStore(options.dshHome)
    this.cliLauncher = options.cliLauncher ?? {
      command: process.execPath,
      prefixArgs: process.argv[1] !== undefined ? [process.argv[1]] : [],
    }
  }

  /** Number of currently active children owned by this daemon instance. */
  get activeCount(): number {
    return this.managed.size
  }

  /** Start listening on the supervisor socket. Rejects if another daemon is already listening. */
  async start(): Promise<void> {
    if (this.server !== undefined) return
    this.store.ensureRoot()
    const socketPath = this.store.socketPath
    if (process.platform !== 'win32' && existsSync(socketPath)) {
      if (await isSocketReachable(socketPath)) {
        throw new Error(`background supervisor daemon is already running at ${socketPath}`)
      }
      try {
        unlinkSync(socketPath)
      } catch (_unlinkErr: unknown) {
        // Stale socket file was removed concurrently before unlink completed.
      }
    }
    const server = createServer((socket) => {
      this.handleConnection(socket)
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(socketPath, () => {
        server.off('error', reject)
        resolve()
      })
    })
    this.server = server
  }

  /**
   * Stop listening and clean up the socket file.
   * @param options.killChildren - if true, sends SIGKILL to all still-running children (useful in tests).
   */
  async close(options: { killChildren?: boolean } = {}): Promise<void> {
    if (options.killChildren === true) {
      for (const entry of this.managed.values()) {
        if (entry.child.pid !== undefined) signalProcess(entry.child.pid, 'SIGKILL')
        for (const sub of entry.subscribers) sub.destroy()
        entry.subscribers.clear()
        entry.logStream.end()
      }
      this.managed.clear()
    }
    const server = this.server
    this.server = undefined
    if (server !== undefined) {
      await new Promise<void>((resolve) => {
        server.close(() => { resolve() })
      })
    }
    if (process.platform !== 'win32' && existsSync(this.store.socketPath)) {
      try {
        unlinkSync(this.store.socketPath)
      } catch (_cleanupErr: unknown) {
        // Socket file already unlinked during concurrent shutdown.
      }
    }
  }

  /** Build the executable + argv for launching a session child process. */
  private resolveLaunchCommand(state: BgSessionState): { command: string; argv: string[] } {
    if (state.command !== undefined) {
      return { command: state.command, argv: state.commandArgs ?? [] }
    }
    const argv: string[] = [...this.cliLauncher.prefixArgs, '--profile', state.profile]
    if (state.fromDefaultProfile !== undefined) {
      argv.push('--from-default-profile', state.fromDefaultProfile)
    }
    for (const patch of state.patches) {
      argv.push('--patch', patch)
    }
    argv.push(...state.args)
    return { command: this.cliLauncher.command, argv }
  }

  /** Launch a child process for `state` and register it in `this.managed`. */
  private launchChild(state: BgSessionState, extraEnv?: Record<string, string>): BgSessionState {
    mkdirSync(this.store.sessionDir(state.id), { recursive: true })
    // Opened here, a missing or unwritable log fails this launch. The stream would open it later and end the daemon.
    const logStream = createWriteStream(state.logPath, { fd: openSync(state.logPath, 'a') })
    const { command, argv } = this.resolveLaunchCommand(state)
    const child = spawn(command, argv, {
      cwd: state.cwd,
      env: {
        ...process.env,
        ...extraEnv,
        [DSH_BG_SESSION_ID_ENV]: state.id,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    })
    child.unref()

    const now = Date.now()
    const runningState: BgSessionState = {
      ...state,
      ...child.pid !== undefined ? { pid: child.pid } : {},
      status: child.pid !== undefined ? 'running' : 'starting',
      updatedAt: now,
    }
    delete runningState.exitedAt
    delete runningState.exitCode
    delete runningState.signal
    this.store.writeState(runningState)

    const subscribers = new Set<Socket>()
    const broadcast = (chunk: Buffer): void => {
      const text = chunk.toString('utf8')
      logStream.write(chunk)
      for (const sub of subscribers) {
        writeJsonLine(sub, { frame: 'output', data: text })
      }
    }
    child.stdout.on('data', broadcast)
    child.stderr.on('data', broadcast)

    let resolveExit!: (finalState: BgSessionState) => void
    const exitPromise = new Promise<BgSessionState>((resolve) => {
      resolveExit = resolve
    })

    const finalize = (status: BgSessionState['status'], exitCode: number | null, signal: string | null): void => {
      if (!this.managed.has(state.id)) return
      this.managed.delete(state.id)
      const current = this.store.readState(state.id) ?? runningState
      const finished: BgSessionState = {
        ...current,
        status,
        updatedAt: Date.now(),
        exitedAt: Date.now(),
        exitCode,
        signal,
      }
      this.store.writeState(finished)
      logStream.end()
      for (const sub of subscribers) {
        writeJsonLine(sub, { frame: 'exit', session: finished })
        sub.end()
      }
      subscribers.clear()
      resolveExit(finished)
    }

    child.once('error', (error: Error) => {
      logStream.write(`[bg-supervisor] spawn error: ${error.message}\n`)
      finalize('failed', null, null)
    })

    child.once('exit', (code, sig) => {
      const status: BgSessionState['status'] = sig !== null ? 'killed' : 'exited'
      finalize(status, code, sig)
    })

    this.managed.set(state.id, {
      id: state.id,
      child,
      logStream,
      subscribers,
      exitPromise,
    })

    return runningState
  }

  /** Spawn a brand-new supervised background session. */
  spawnSession(request: BgSpawnRequest): BgSessionState {
    const id = this.store.generateShortId()
    const now = Date.now()
    const initial: BgSessionState = {
      id,
      profile: request.profile,
      args: [...request.args],
      patches: [...(request.patches ?? [])],
      ...request.fromDefaultProfile !== undefined ? { fromDefaultProfile: request.fromDefaultProfile } : {},
      cwd: request.cwd,
      ...request.worktreePath !== undefined ? { worktreePath: request.worktreePath } : {},
      status: 'starting',
      createdAt: now,
      updatedAt: now,
      logPath: this.store.logPath(id),
      ...request.summary !== undefined ? { summary: request.summary } : {},
      ...request.command !== undefined ? { command: request.command } : {},
      ...request.commandArgs !== undefined ? { commandArgs: [...request.commandArgs] } : {},
      spawnCount: 1,
    }
    return this.launchChild(initial, request.env)
  }

  /** Gracefully stop a session (SIGTERM, waiting up to `timeoutMs`). */
  async stopSession(idOrPrefix: string, timeoutMs = 3_000): Promise<BgSessionState> {
    const state = this.store.reconcileState(this.store.resolveId(idOrPrefix))
    const entry = this.managed.get(state.id)
    if (entry !== undefined) {
      if (entry.child.pid !== undefined) signalProcess(entry.child.pid, 'SIGTERM')
      const settled = await Promise.race([
        entry.exitPromise,
        new Promise<undefined>(resolve => setTimeout(() => { resolve(undefined) }, timeoutMs)),
      ])
      if (settled !== undefined) return settled
      return this.store.readState(state.id) ?? state
    }
    if ((state.status === 'running' || state.status === 'starting') && state.pid !== undefined && isPidAlive(state.pid)) {
      signalProcess(state.pid, 'SIGTERM')
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline && isPidAlive(state.pid)) {
        await new Promise(resolve => setTimeout(resolve, 50))
      }
    }
    return this.store.reconcileState(this.store.readState(state.id) ?? state)
  }

  /** Force-kill a session immediately with SIGKILL. */
  async killSession(idOrPrefix: string): Promise<BgSessionState> {
    const state = this.store.reconcileState(this.store.resolveId(idOrPrefix))
    const entry = this.managed.get(state.id)
    if (entry !== undefined) {
      if (entry.child.pid !== undefined) signalProcess(entry.child.pid, 'SIGKILL')
      const settled = await Promise.race([
        entry.exitPromise,
        new Promise<undefined>(resolve => setTimeout(() => { resolve(undefined) }, 2_000)),
      ])
      if (settled !== undefined) return settled
      return this.store.readState(state.id) ?? state
    }
    if (state.pid !== undefined && isPidAlive(state.pid)) {
      signalProcess(state.pid, 'SIGKILL')
      const deadline = Date.now() + 2_000
      while (Date.now() < deadline && isPidAlive(state.pid)) {
        await new Promise(resolve => setTimeout(resolve, 30))
      }
    }
    const latest = this.store.readState(state.id) ?? state
    const killed: BgSessionState = {
      ...latest,
      status: 'killed',
      updatedAt: Date.now(),
      exitedAt: latest.exitedAt ?? Date.now(),
    }
    this.store.writeState(killed)
    return killed
  }

  /** Respawn an exited/killed/failed session with its original launch arguments. */
  respawnSession(idOrPrefix: string): BgSessionState {
    const state = this.store.reconcileState(this.store.resolveId(idOrPrefix))
    if (state.status === 'running' || state.status === 'starting') {
      throw new Error(`background session "${state.id}" is still running (pid ${state.pid ?? '?'}); stop it before respawning`)
    }
    const next: BgSessionState = {
      ...state,
      status: 'starting',
      spawnCount: state.spawnCount + 1,
      updatedAt: Date.now(),
    }
    return this.launchChild(next)
  }

  /** Remove one background session after running the two-step worktree guard. */
  async removeSession(idOrPrefix: string, options: BgRemoveOptions = {}): Promise<string> {
    let state = this.store.reconcileState(this.store.resolveId(idOrPrefix))
    if (state.status === 'running' || state.status === 'starting') {
      if (options.force !== true) {
        throw new Error(`background session "${state.id}" is still running; stop it first or pass --force`)
      }
      state = await this.killSession(state.id)
    }
    if (state.worktreePath !== undefined && existsSync(state.worktreePath)) {
      const worktreeStatus = await inspectWorktree(state.worktreePath)
      const guard = checkWorktreeRemovalGuard(worktreeStatus, options)
      if (!guard.allowed) {
        const error = new Error(guard.reason ?? 'worktree removal refused') as Error & { code?: string }
        if (guard.code !== undefined) error.code = guard.code
        throw error
      }
    }
    this.store.deleteSessionDir(state.id)
    return state.id
  }

  private handleConnection(socket: Socket): void {
    let buffer = ''
    let attachedEntry: ManagedChild | undefined

    const detachSubscriber = (): void => {
      if (attachedEntry !== undefined) {
        attachedEntry.subscribers.delete(socket)
        attachedEntry = undefined
      }
    }

    socket.on('close', detachSubscriber)
    socket.on('error', detachSubscriber)

    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8')
      let newlineIndex = buffer.indexOf('\n')
      while (newlineIndex !== -1) {
        const line = buffer.slice(0, newlineIndex).trim()
        buffer = buffer.slice(newlineIndex + 1)
        newlineIndex = buffer.indexOf('\n')
        if (line.length === 0) continue
        void this.handleLine(socket, line, () => attachedEntry, (next) => { attachedEntry = next })
      }
    })
  }

  private async handleLine(
    socket: Socket,
    line: string,
    getAttached: () => ManagedChild | undefined,
    setAttached: (entry: ManagedChild | undefined) => void,
  ): Promise<void> {
    let req: BgRpcRequest
    try {
      req = JSON.parse(line) as BgRpcRequest
    } catch {
      writeJsonLine(socket, { ok: false, error: 'invalid JSON request' })
      return
    }
    try {
      switch (req.op) {
        case 'ping':
          writeJsonLine(socket, { ok: true, op: 'ping', pid: process.pid, activeCount: this.managed.size })
          return
        case 'spawn':
          writeJsonLine(socket, { ok: true, op: 'spawn', session: this.spawnSession(req.request) })
          return
        case 'list':
          writeJsonLine(socket, { ok: true, op: 'list', sessions: this.store.listStates(true) })
          return
        case 'status': {
          const session = this.store.reconcileState(this.store.resolveId(req.id))
          writeJsonLine(socket, { ok: true, op: 'status', session })
          return
        }
        case 'logs': {
          const session = this.store.reconcileState(this.store.resolveId(req.id))
          const content = this.store.readLogTail(session.id, req.lines ?? 200)
          if (req.follow !== true) {
            writeJsonLine(socket, { ok: true, op: 'logs', session, content })
            return
          }
          const entry = this.managed.get(session.id)
          writeJsonLine(socket, { frame: 'attached', session, backlog: content })
          if (entry === undefined) {
            writeJsonLine(socket, { frame: 'exit', session })
            socket.end()
            return
          }
          entry.subscribers.add(socket)
          setAttached(entry)
          return
        }
        case 'attach': {
          const session = this.store.reconcileState(this.store.resolveId(req.id))
          const backlog = this.store.readLogTail(session.id, req.lines ?? 200)
          const entry = this.managed.get(session.id)
          writeJsonLine(socket, { frame: 'attached', session, backlog })
          if (entry === undefined) {
            writeJsonLine(socket, { frame: 'exit', session })
            socket.end()
            return
          }
          entry.subscribers.add(socket)
          setAttached(entry)
          return
        }
        case 'stdin': {
          const entry = getAttached()
          if (entry !== undefined && entry.child.stdin !== null && entry.child.stdin.writable) {
            entry.child.stdin.write(req.data)
          }
          return
        }
        case 'detach': {
          const entry = getAttached()
          if (entry !== undefined) {
            entry.subscribers.delete(socket)
            setAttached(undefined)
          }
          socket.end()
          return
        }
        case 'stop': {
          const session = await this.stopSession(req.id, req.timeoutMs)
          writeJsonLine(socket, { ok: true, op: 'stop', session })
          return
        }
        case 'kill': {
          const session = await this.killSession(req.id)
          writeJsonLine(socket, { ok: true, op: 'kill', session })
          return
        }
        case 'respawn': {
          const session = this.respawnSession(req.id)
          writeJsonLine(socket, { ok: true, op: 'respawn', session })
          return
        }
        case 'rm': {
          const removedId = await this.removeSession(req.id, req.options)
          writeJsonLine(socket, { ok: true, op: 'rm', removedId })
          return
        }
        case 'shutdown': {
          writeJsonLine(socket, { ok: true, op: 'shutdown' })
          socket.end()
          void this.close()
          return
        }
      }
    } catch (error: unknown) {
      const err = error as Error & { code?: string }
      writeJsonLine(socket, {
        ok: false,
        error: err instanceof Error ? err.message : String(error),
        ...err.code !== undefined ? { code: err.code } : {},
      })
    }
  }
}
