/**
 * Runs `git` for the library: prompts disabled, the parent environment scrubbed of credentials, and a deadline on
 * every command. A nonzero exit is a result; only a timeout, a cancellation, or a failed start rejects.
 * @module @deepseek-ai/dsh-capability-library/src/git-command
 */

import { execa } from 'execa'
import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'

/** Deadline and cancellation of each git command. */
export interface SkillGitOptions {
  readonly timeoutMs: number
  readonly signal: AbortSignal
}

/** A settled git command; a nonzero exit is a result. */
export interface GitResult {
  readonly exitCode: number | undefined
  readonly stdout: string
  readonly stderr: string
}

/** A git command that timed out, was cancelled, or could not start, or whose nonzero exit the caller refuses. */
export class GitCommandError extends /* plain-error: contained in the library, which reports a coded error or a reason. */ Error {}

/** Userinfo in a URL, which git may print in its messages. */
const URL_USERINFO = /(\/\/)[^/@\s]+@/g

/**
 * Settings of commands that contact a remote named by a user or a record: helper transports that run a command are
 * refused, links check out as text files, and line endings and hooks of the user's configuration do not apply.
 */
const REMOTE_CONFIG = [
  '-c', 'protocol.ext.allow=never', '-c', 'protocol.fd.allow=never', '-c', 'core.symlinks=false',
  '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=/dev/null',
]

/**
 * Run one git command.
 * @param directory - the working directory.
 * @param args - git arguments; a value that comes from a user follows `--` or was validated.
 * @param options - deadline and cancellation.
 * @returns the settled command.
 * @throws {GitCommandError} when the command timed out, was cancelled, or could not start.
 */
export async function git(directory: string, args: readonly string[], options: SkillGitOptions): Promise<GitResult> {
  const command = args.find((arg, at) => !arg.startsWith('-') && args[at - 1] !== '-c') ?? ''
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
  if (result.timedOut) throw new GitCommandError(`git ${command} timed out after ${options.timeoutMs}ms`)
  if (result.isCanceled) throw new GitCommandError(`git ${command} was cancelled`)
  if (result.exitCode === undefined) throw new GitCommandError(`git ${command} could not start: ${result.shortMessage}`)
  return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }
}

/**
 * Run a git command that contacts a remote a user or a record names, refusing helper transports.
 * @param directory - the working directory.
 * @param args - git arguments.
 * @param options - deadline and cancellation.
 * @returns standard output.
 * @throws {GitCommandError} as {@link git} does, and for a nonzero exit, with git's last message line.
 */
export async function remoteGit(directory: string, args: readonly string[], options: SkillGitOptions): Promise<string> {
  const result = await git(directory, [...REMOTE_CONFIG, ...args], options)
  if (result.exitCode !== 0) throw new GitCommandError(gitFailure(args[0] ?? '', result))
  return result.stdout
}

/**
 * Describe a nonzero exit with git's last message line and without URL credentials.
 * @param what - the git command.
 * @param result - the settled command.
 * @returns the message.
 */
export function gitFailure(what: string, result: GitResult): string {
  const detail = result.stderr.trim().split('\n').at(-1)?.replace(URL_USERINFO, '$1') ?? ''
  return `git ${what} exited with code ${String(result.exitCode)}${detail === '' ? '' : `: ${detail}`}`
}
