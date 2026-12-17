/**
 * Two-step git worktree safety guard for removing background sessions.
 *
 * Refuses to delete a session's associated worktree when uncommitted changes
 * or unpushed commits are present unless the caller explicitly supplies the
 * corresponding confirmation flag (`--force-remove-worktree` and/or
 * `--discard-unpushed`).
 *
 * @module @deepseek-ai/dsh-bg-supervisor/worktree-guard
 */

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { BgRemoveOptions, BgWorktreeStatus } from './types.ts'

const execFileAsync = promisify(execFile)

/** Result of checking whether a worktree is safe to remove. */
export interface WorktreeGuardResult {
  allowed: boolean
  code?: 'WORKTREE_DIRTY' | 'WORKTREE_UNPUSHED'
  reason?: string
}

async function runGit(cwd: string, args: string[]): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd,
      timeout: 5_000,
      maxBuffer: 1024 * 1024,
    })
    return stdout.trim()
  } catch {
    return undefined
  }
}

/**
 * Inspect a directory for git worktree dirty state and unpushed commits.
 * Returns `{ isWorktree: false, dirtyFiles: [], unpushedCommits: 0 }` when the
 * path is not inside a git worktree or git is unavailable.
 */
export async function inspectWorktree(dir: string): Promise<BgWorktreeStatus> {
  const inside = await runGit(dir, ['rev-parse', '--is-inside-work-tree'])
  if (inside !== 'true') {
    return { isWorktree: false, dirtyFiles: [], unpushedCommits: 0 }
  }
  const branch = await runGit(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])
  const porcelain = await runGit(dir, ['status', '--porcelain'])
  const dirtyFiles = porcelain !== undefined && porcelain.length > 0
    ? porcelain.split('\n').map(line => line.trimEnd()).filter(Boolean)
    : []

  let unpushedCommits = 0
  const aheadUpstream = await runGit(dir, ['rev-list', '--count', '@{u}..HEAD'])
  if (aheadUpstream !== undefined) {
    const parsed = Number.parseInt(aheadUpstream, 10)
    if (Number.isFinite(parsed) && parsed > 0) unpushedCommits = parsed
  } else {
    // No upstream configured: check if there are commits not reachable from any remote ref.
    const localOnly = await runGit(dir, ['rev-list', '--count', 'HEAD', '--not', '--remotes'])
    if (localOnly !== undefined) {
      const parsed = Number.parseInt(localOnly, 10)
      if (Number.isFinite(parsed) && parsed > 0) unpushedCommits = parsed
    }
  }

  return {
    isWorktree: true,
    dirtyFiles,
    unpushedCommits,
    ...branch !== undefined ? { branch } : {},
  }
}

/**
 * Enforce the two-step removal confirmation policy for a background session's
 * worktree:
 * 1. Uncommitted changes require `forceRemoveWorktree: true` (`--force-remove-worktree`).
 * 2. Unpushed commits require `discardUnpushed: true` (`--discard-unpushed`).
 */
export function checkWorktreeRemovalGuard(
  status: BgWorktreeStatus,
  options: BgRemoveOptions = {},
): WorktreeGuardResult {
  if (!status.isWorktree) return { allowed: true }
  if (status.dirtyFiles.length > 0 && options.forceRemoveWorktree !== true) {
    return {
      allowed: false,
      code: 'WORKTREE_DIRTY',
      reason: `Refusing to remove session: worktree has ${status.dirtyFiles.length} uncommitted change(s). `
        + 'Re-run with --force-remove-worktree to confirm removal.',
    }
  }
  if (status.unpushedCommits > 0 && options.discardUnpushed !== true) {
    return {
      allowed: false,
      code: 'WORKTREE_UNPUSHED',
      reason: `Refusing to remove session: worktree has ${status.unpushedCommits} unpushed commit(s). `
        + 'Re-run with --discard-unpushed to confirm discarding unpushed commits.',
    }
  }
  return { allowed: true }
}
