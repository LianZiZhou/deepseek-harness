/**
 * Background session supervisor daemon, IPC client, durable store, worktree
 * safety guard, and CLI command dispatch for DeepSeek Harness.
 *
 * @module @deepseek-ai/dsh-bg-supervisor
 */

export {
  DSH_BG_SESSION_ID_ENV,
  type BgRemoveOptions,
  type BgRpcRequest,
  type BgRpcResponse,
  type BgSessionState,
  type BgSessionStatus,
  type BgSpawnRequest,
  type BgStreamFrame,
  type BgWorktreeStatus,
} from './types.ts'
export {
  bgSessionsRoot,
  BgSessionStore,
  isPidAlive,
  supervisorSocketPath,
} from './store.ts'
export {
  checkWorktreeRemovalGuard,
  inspectWorktree,
  type WorktreeGuardResult,
} from './worktree-guard.ts'
export {
  BgSupervisorDaemon,
  type BgSupervisorDaemonOptions,
} from './daemon.ts'
export {
  assertNotSelfAttach,
  BgSupervisorClient,
  BgSupervisorRpcError,
  SelfAttachError,
  type AttachStreamHandle,
  type BgSupervisorClientOptions,
} from './client.ts'
export {
  formatAgentsTable,
  runBgCliCommand,
  type BgCliInvocation,
  type BgCliIo,
} from './cli.ts'
