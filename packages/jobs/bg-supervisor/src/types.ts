/**
 * Wire types, session state metadata, and CLI options for the background
 * session supervisor daemon.
 *
 * @module @deepseek-ai/dsh-bg-supervisor/types
 */

/**
 * Environment variable exported into every supervised background session so
 * nested invocations can detect self-attach attempts and prevent deadlocks.
 */
export const DSH_BG_SESSION_ID_ENV = 'DSH_BG_SESSION_ID'

/** Lifecycle status of one supervised background session. */
export type BgSessionStatus = 'starting' | 'running' | 'exited' | 'killed' | 'failed'

/** Persisted state for one background session under `$DSH_HOME/bg-sessions/<id>/state.json`. */
export interface BgSessionState {
  /** Short unique identifier (8 hex chars). */
  id: string
  /** Profile name launched by this session (e.g. `headless`, `tui`). */
  profile: string
  /** Forwarded profile arguments. */
  args: string[]
  /** Extra patch overlays applied on launch. */
  patches: string[]
  /** Optional shipped default profile template used on launch. */
  fromDefaultProfile?: string
  /** Working directory where the background session runs. */
  cwd: string
  /** Optional git worktree path owned by this session (protected by removal guard). */
  worktreePath?: string
  /** OS process id of the currently/last running child. */
  pid?: number
  /** Current lifecycle status. */
  status: BgSessionStatus
  /** Epoch ms when the session was first created. */
  createdAt: number
  /** Epoch ms when state was last updated. */
  updatedAt: number
  /** Epoch ms when the child exited, if terminated. */
  exitedAt?: number
  /** Exit status code if exited normally. */
  exitCode?: number | null
  /** Signal name if terminated by signal. */
  signal?: string | null
  /** Path to the session's stdout/stderr log file. */
  logPath: string
  /** Optional human-readable summary (e.g. latest turn summary or prompt excerpt). */
  summary?: string
  /** Explicit executable override used when launching the child process. */
  command?: string
  /** Explicit argv override passed to `command` (used by tests and custom runners). */
  commandArgs?: string[]
  /** Number of times this session has been spawned (1 on initial launch, incremented on respawn). */
  spawnCount: number
}

/** Git worktree cleanliness snapshot used by the two-step removal guard. */
export interface BgWorktreeStatus {
  /** Whether the inspected directory is inside a git worktree. */
  isWorktree: boolean
  /** Porcelain status lines for uncommitted/untracked changes. */
  dirtyFiles: string[]
  /** Number of local commits ahead of upstream (or unpushed commits on branch). */
  unpushedCommits: number
  /** Current git branch name when available. */
  branch?: string
}

/** Request payload to spawn a new supervised background session. */
export interface BgSpawnRequest {
  profile: string
  args: string[]
  patches?: string[]
  fromDefaultProfile?: string
  cwd: string
  worktreePath?: string
  summary?: string
  /** Optional explicit command executable (defaults to current Node + dsh CLI). */
  command?: string
  /** Optional explicit command arguments (overrides synthesized dsh profile args). */
  commandArgs?: string[]
  /** Optional extra environment variables merged into the spawned process. */
  env?: Record<string, string>
}

/** Request payload to remove a background session. */
export interface BgRemoveOptions {
  /** Kill a running session before removing it. */
  force?: boolean
  /** Step-1 confirmation token: allow removing a dirty worktree with uncommitted changes. */
  forceRemoveWorktree?: boolean
  /** Step-2 confirmation token: allow discarding unpushed commits in the worktree. */
  discardUnpushed?: boolean
}

/** Line-delimited JSON RPC requests accepted by {@link BgSupervisorDaemon}. */
export type BgRpcRequest =
  | { op: 'ping' }
  | { op: 'spawn'; request: BgSpawnRequest }
  | { op: 'list' }
  | { op: 'status'; id: string }
  | { op: 'logs'; id: string; lines?: number; follow?: boolean }
  | { op: 'attach'; id: string; lines?: number }
  | { op: 'stdin'; data: string }
  | { op: 'detach' }
  | { op: 'stop'; id: string; timeoutMs?: number }
  | { op: 'kill'; id: string }
  | { op: 'respawn'; id: string }
  | { op: 'rm'; id: string; options?: BgRemoveOptions }
  | { op: 'shutdown' }

/** Single-shot JSON RPC responses returned by {@link BgSupervisorDaemon}. */
export type BgRpcResponse =
  | { ok: true; op: 'ping'; pid: number; activeCount: number }
  | { ok: true; op: 'spawn'; session: BgSessionState }
  | { ok: true; op: 'list'; sessions: BgSessionState[] }
  | { ok: true; op: 'status'; session: BgSessionState }
  | { ok: true; op: 'logs'; session: BgSessionState; content: string }
  | { ok: true; op: 'stop'; session: BgSessionState }
  | { ok: true; op: 'kill'; session: BgSessionState }
  | { ok: true; op: 'respawn'; session: BgSessionState }
  | { ok: true; op: 'rm'; removedId: string }
  | { ok: true; op: 'shutdown' }
  | { ok: false; error: string; code?: string }

/** Streaming frames emitted after `attach` or `logs` with `follow: true`. */
export type BgStreamFrame =
  | { frame: 'attached'; session: BgSessionState; backlog: string }
  | { frame: 'output'; data: string }
  | { frame: 'exit'; session: BgSessionState }
  | { frame: 'error'; error: string; code?: string }
