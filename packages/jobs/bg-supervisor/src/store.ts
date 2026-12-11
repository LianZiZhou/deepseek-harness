/**
 * Durable filesystem store for background session metadata and output logs
 * under `$DSH_HOME/bg-sessions/`.
 *
 * @module @deepseek-ai/dsh-bg-supervisor/store
 */

import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import type { BgSessionState } from './types.ts'

/** Maximum safe Unix domain socket path length across macOS (104) and Linux (108). */
const MAX_UNIX_SOCKET_PATH_BYTES = 96

/** Resolve the directory holding all background session subdirectories. */
export function bgSessionsRoot(dshHome?: string): string {
  return join(dshHome ?? resolveDshHome(), 'bg-sessions')
}

/**
 * Resolve the IPC endpoint for the background supervisor daemon.
 * Uses a Windows named pipe on win32, `$DSH_HOME/bg-sessions/supervisor.sock`
 * on Unix, or a deterministic short path in `os.tmpdir()` when the full path
 * would exceed the platform `sun_path` byte limit.
 */
export function supervisorSocketPath(dshHome?: string): string {
  const root = bgSessionsRoot(dshHome)
  const hash = createHash('sha256').update(root).digest('hex').slice(0, 12)
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\dsh-bg-supervisor-${hash}`
  }
  const preferred = join(root, 'supervisor.sock')
  if (Buffer.byteLength(preferred, 'utf8') <= MAX_UNIX_SOCKET_PATH_BYTES) {
    return preferred
  }
  return join(tmpdir(), `dsh-bg-${hash}.sock`)
}

/** Return true if the given OS PID appears alive. */
export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code
    // EPERM means the process exists even though we cannot signal it.
    return code === 'EPERM'
  }
}

/** Filesystem-backed store for `$DSH_HOME/bg-sessions/<id>/`. */
export class BgSessionStore {
  readonly root: string
  readonly socketPath: string

  constructor(dshHome?: string) {
    this.root = bgSessionsRoot(dshHome)
    this.socketPath = supervisorSocketPath(dshHome)
  }

  ensureRoot(): void {
    mkdirSync(this.root, { recursive: true })
  }

  sessionDir(id: string): string {
    return join(this.root, id)
  }

  statePath(id: string): string {
    return join(this.sessionDir(id), 'state.json')
  }

  logPath(id: string): string {
    return join(this.sessionDir(id), 'output.log')
  }

  /** Mint a unique 8-character lowercase hex session id. */
  generateShortId(): string {
    this.ensureRoot()
    for (let attempt = 0; attempt < 32; attempt++) {
      const candidate = randomBytes(4).toString('hex')
      if (!existsSync(this.sessionDir(candidate))) return candidate
    }
    return randomBytes(6).toString('hex')
  }

  /** Atomically write one session's metadata to disk. */
  writeState(state: BgSessionState): void {
    const dir = this.sessionDir(state.id)
    mkdirSync(dir, { recursive: true })
    const target = this.statePath(state.id)
    const tmp = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
    renameSync(tmp, target)
  }

  /** Read one session's metadata by exact id, or undefined if absent/corrupt. */
  readState(id: string): BgSessionState | undefined {
    const file = this.statePath(id)
    if (!existsSync(file)) return undefined
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
      if (typeof parsed !== 'object' || parsed === null || typeof (parsed as { id?: unknown }).id !== 'string') {
        return undefined
      }
      return parsed as BgSessionState
    } catch {
      return undefined
    }
  }

  /** Reconcile a persisted state against live OS PID liveness. */
  reconcileState(state: BgSessionState): BgSessionState {
    if (state.status !== 'running' && state.status !== 'starting') return state
    if (state.pid !== undefined && isPidAlive(state.pid)) return state
    const updated: BgSessionState = {
      ...state,
      status: 'exited',
      updatedAt: Date.now(),
      exitedAt: state.exitedAt ?? Date.now(),
    }
    this.writeState(updated)
    return updated
  }

  /** List all persisted sessions sorted newest-first, optionally reconciling PIDs. */
  listStates(reconcile = true): BgSessionState[] {
    if (!existsSync(this.root)) return []
    const entries = readdirSync(this.root, { withFileTypes: true })
    const states: BgSessionState[] = []
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const state = this.readState(entry.name)
      if (state === undefined) continue
      states.push(reconcile ? this.reconcileState(state) : state)
    }
    states.sort((a, b) => b.createdAt - a.createdAt)
    return states
  }

  /**
   * Resolve a full session id or unambiguous prefix to one persisted session.
   * Throws a descriptive error if no session matches or if the prefix is ambiguous.
   */
  resolveId(idOrPrefix: string): BgSessionState {
    const trimmed = idOrPrefix.trim()
    if (trimmed.length === 0) {
      throw new Error('session id is required')
    }
    const exact = this.readState(trimmed)
    if (exact !== undefined) return exact
    const matches = this.listStates(false).filter(state => state.id.startsWith(trimmed))
    if (matches.length === 0) {
      throw new Error(`background session "${trimmed}" not found`)
    }
    if (matches.length > 1) {
      const ids = matches.map(m => m.id).join(', ')
      throw new Error(`ambiguous session id prefix "${trimmed}" matches: ${ids}`)
    }
    const [only] = matches
    if (only === undefined) {
      throw new Error(`background session "${trimmed}" not found`)
    }
    return only
  }

  /** Read the tail of one session's output log file. */
  readLogTail(id: string, maxLines = 200): string {
    const file = this.logPath(id)
    if (!existsSync(file)) return ''
    const raw = readFileSync(file, 'utf8')
    if (maxLines <= 0) return raw
    const hasTrailingNewline = raw.endsWith('\n')
    const body = hasTrailingNewline ? raw.slice(0, -1) : raw
    if (body.length === 0) return raw
    const lines = body.split('\n')
    if (lines.length <= maxLines) return raw
    const sliced = lines.slice(-maxLines).join('\n')
    return hasTrailingNewline ? `${sliced}\n` : sliced
  }

  /** Delete one session's persisted directory and log file. */
  deleteSessionDir(id: string): void {
    rmSync(this.sessionDir(id), { recursive: true, force: true })
  }
}
