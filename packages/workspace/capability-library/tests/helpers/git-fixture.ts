/** Git repositories for Skill update tests: a bare remote and clones of it, driven by the system `git`. */
import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** Environment that keeps the test's git commands independent of the developer's configuration. */
const GIT_ENV = {
  ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
}

/**
 * Run one git command.
 * @param cwd - the working directory.
 * @param args - git arguments.
 * @returns standard output without the final newline.
 */
export async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await run('git', args, { cwd, env: GIT_ENV })
  return stdout.trimEnd()
}

/**
 * Commit one Skill file change in a working tree.
 * @param tree - the working tree.
 * @param body - the new body of `SKILL.md`.
 * @param name - the Skill name its front matter declares.
 */
export async function commitSkill(tree: string, body: string, name: string): Promise<void> {
  await writeFile(join(tree, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} skill\n---\n${body}\n`)
  await git(tree, 'add', 'SKILL.md')
  await git(tree, 'commit', '-q', '-m', body)
}

/**
 * Create a bare remote holding one Skill commit on `main`, an upstream working tree that pushes to it, and a clone of
 * it at `checkout`.
 * @param base - a temporary directory for the remote and the upstream tree.
 * @param checkout - where the clone is created.
 * @param name - the Skill name.
 * @returns the remote and upstream paths.
 */
export async function cloneSkill(base: string, checkout: string, name: string): Promise<{ remote: string; upstream: string }> {
  const remote = join(base, `${name}.git`)
  const upstream = join(base, `${name}-upstream`)
  await mkdir(upstream, { recursive: true })
  await git(base, 'init', '-q', '--bare', '-b', 'main', remote)
  await git(upstream, 'init', '-q', '-b', 'main')
  await commitSkill(upstream, 'first', name)
  await git(upstream, 'remote', 'add', 'origin', remote)
  await git(upstream, 'push', '-q', 'origin', 'main')
  await git(base, 'clone', '-q', remote, checkout)
  return { remote, upstream }
}
