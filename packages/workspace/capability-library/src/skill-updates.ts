/**
 * Update checks and fast-forward updates of Skill directories that are git checkouts. Every command runs `git` with
 * prompts disabled, the parent environment scrubbed of credentials, and a deadline; only `ls-remote` and `pull`
 * contact the remote.
 * @module @deepseek-ai/dsh-capability-library/src/skill-updates
 */

import { execa } from 'execa'
import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'
import type { CapabilitySkillUpdateState } from './types.ts'

/** Deadline and cancellation of each git command. */
export interface SkillGitOptions {
  readonly timeoutMs: number
  readonly signal: AbortSignal
}

/** The branch a checkout's `HEAD` tracks. */
interface Upstream {
  readonly remote: string
  readonly ref: string
}

/** A settled git command; a nonzero exit is a result. */
interface GitResult {
  readonly exitCode: number | undefined
  readonly stdout: string
  readonly stderr: string
}

/** A git command that timed out, was cancelled, or could not start. */
class GitCommandError extends Error {}

/** Userinfo in a URL, which git may print in its messages. */
const URL_USERINFO = /(\/\/)[^/@\s]+@/g

async function git(directory: string, args: readonly string[], options: SkillGitOptions): Promise<GitResult> {
  const result = await execa('git', ['-c', 'core.askPass=', ...args], {
    cwd: directory,
    env: {
      // The credential scrub removes ambient GIT_CONFIG_KEY_n entries, so their count is reset with them.
      ...scrubbedParentEnv(), GIT_CONFIG_COUNT: '0', LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '',
      SSH_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never',
    },
    extendEnv: false, stdin: 'ignore', reject: false,
    timeout: options.timeoutMs, cancelSignal: options.signal, killDescendants: true, killSignal: 'SIGKILL',
  })
  if (result.timedOut) throw new GitCommandError(`git ${args[0] ?? ''} timed out after ${options.timeoutMs}ms`)
  if (result.isCanceled) throw new GitCommandError(`git ${args[0] ?? ''} was cancelled`)
  if (result.exitCode === undefined) throw new GitCommandError(`git ${args[0] ?? ''} could not start: ${result.shortMessage}`)
  return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }
}

function failure(what: string, result: GitResult): CapabilitySkillUpdateState {
  const detail = result.stderr.trim().split('\n').at(-1)?.replace(URL_USERINFO, '$1') ?? ''
  return { state: 'failed', message: `git ${what} exited with code ${String(result.exitCode)}${detail === '' ? '' : `: ${detail}`}` }
}

/** The checkout's local state, or the update state that ends the check before the remote is contacted. */
async function inspect(directory: string, options: SkillGitOptions): Promise<Upstream | CapabilitySkillUpdateState> {
  const top = await git(directory, ['rev-parse', '--show-toplevel'], options)
  if (top.exitCode !== 0) return { state: 'not-updatable', reason: 'not-checkout' }
  const head = await git(directory, ['symbolic-ref', '-q', 'HEAD'], options)
  if (head.exitCode !== 0) return { state: 'not-updatable', reason: 'detached' }
  const tracking = await git(directory, ['for-each-ref', '--format=%(upstream:remotename)%00%(upstream:remoteref)', head.stdout.trim()], options)
  if (tracking.exitCode !== 0) return failure('for-each-ref', tracking)
  const [remote = '', ref = ''] = tracking.stdout.trim().split('\0')
  if (remote === '' || ref === '') return { state: 'not-updatable', reason: 'no-upstream' }
  const status = await git(directory, ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=normal', '--ignored'], options)
  if (status.exitCode !== 0) return failure('status', status)
  if (status.stdout.trim() !== '') return { state: 'local-changes' }
  return { remote, ref }
}

/**
 * Check one checkout against its upstream branch. The caller passes only a directory that is the top level of its
 * repository; one with local changes is reported without contacting the remote.
 * @param directory - the Skill directory.
 * @param options - the deadline of each git command and cancellation.
 * @returns the checkout's update state; a command that times out or cannot start reports `failed`.
 */
export async function checkSkillCheckout(directory: string, options: SkillGitOptions): Promise<CapabilitySkillUpdateState> {
  try {
    const local = await inspect(directory, options)
    if ('state' in local) return local
    return await compare(directory, local, options)
  } catch (error) {
    if (error instanceof GitCommandError) return { state: 'failed', message: error.message }
    throw error
  }
}

async function compare(directory: string, upstream: Upstream, options: SkillGitOptions): Promise<CapabilitySkillUpdateState> {
  const remote = await git(directory, ['ls-remote', '--exit-code', '--', upstream.remote, upstream.ref], options)
  if (remote.exitCode !== 0) return failure('ls-remote', remote)
  const commit = remote.stdout.split(/\s/, 1)[0] ?? ''
  const head = await git(directory, ['rev-parse', 'HEAD'], options)
  if (head.exitCode !== 0) return failure('rev-parse', head)
  if (head.stdout.trim() === commit) return { state: 'up-to-date' }
  // A local commit that contains the remote one is ahead; a commit git does not have locally is newer.
  const ancestor = await git(directory, ['merge-base', '--is-ancestor', commit, 'HEAD'], options)
  return ancestor.exitCode === 0 ? { state: 'up-to-date' } : { state: 'update-available' }
}

/**
 * Fast-forward one checkout to its upstream branch after checking it again. Only a clean checkout with an update
 * available is pulled, with `--ff-only`, so local commits that diverged make the pull fail instead of merging.
 * @param directory - the Skill directory.
 * @param options - the deadline of each git command and cancellation.
 * @returns `undefined` after a successful fast-forward, or the state that left the checkout unchanged.
 */
export async function updateSkillCheckout(directory: string, options: SkillGitOptions): Promise<CapabilitySkillUpdateState | undefined> {
  try {
    const local = await inspect(directory, options)
    if ('state' in local) return local
    const state = await compare(directory, local, options)
    if (state.state !== 'update-available') return state
    const pull = await git(directory, ['pull', '--no-rebase', '--ff-only', '--no-edit', '--', local.remote, local.ref], options)
    return pull.exitCode === 0 ? undefined : failure('pull', pull)
  } catch (error) {
    if (error instanceof GitCommandError) return { state: 'failed', message: error.message }
    throw error
  }
}
