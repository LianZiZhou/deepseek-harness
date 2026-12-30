/**
 * Fetches one commit of a git repository into a temporary folder and finds the Skills in it. The first fetch asks the
 * server for folder listings and `SKILL.md` files only; a Skill's other files are fetched when it is materialized.
 * A server without partial clone support sends everything at once, which gives the same result.
 * @module @deepseek-ai/dsh-capability-library/src/skill-repository
 */

import { appendFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { git, GitCommandError, remoteGit, type SkillGitOptions } from './git-command.ts'
import { readSkillText, SKILL_FILE } from './skill-files.ts'

/** The remote and ref to read; the remote's default branch without a ref. */
export interface RepositoryRef {
  readonly url: string
  readonly ref?: string
}

/** One folder with a `SKILL.md`; `path` is slash-separated and relative to the searched root, empty for the root. */
export interface FoundSkill {
  readonly path: string
  readonly name: string | undefined
  readonly description: string | undefined
}

/** Folders a local search does not enter. */
const SKIPPED_FOLDERS: ReadonlySet<string> = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', 'Library'])
/** Folder levels a local search enters below the given folder, and most folders it reads. */
const LOCAL_DEPTH = 6
const LOCAL_FOLDERS = 5_000

/**
 * Read the commit a remote's ref names without fetching it.
 * @param source - the remote and ref.
 * @param directory - an existing directory to run git in.
 * @param options - deadline and cancellation.
 * @returns the commit, or `undefined` when the remote has no such branch or tag.
 * @throws {GitCommandError} when the remote cannot be read.
 */
export async function remoteCommit(source: RepositoryRef, directory: string, options: SkillGitOptions): Promise<string | undefined> {
  if (source.ref !== undefined && /^[0-9a-f]{40}$/.test(source.ref)) return source.ref
  const patterns = source.ref === undefined ? ['HEAD'] : [`refs/heads/${source.ref}`, `refs/tags/${source.ref}^{}`, `refs/tags/${source.ref}`]
  const refs = new Map((await remoteGit(directory, ['ls-remote', '--', source.url, ...patterns], options)).split('\n')
    .map(line => line.split('\t')).map(([commit = '', ref = '']) => [ref, commit] as const))
  // An annotated tag lists its own object and, with `^{}`, the commit it points at.
  return patterns.map(pattern => refs.get(pattern)).find(commit => commit !== undefined && commit !== '')
}

/**
 * Fetch one commit with its `SKILL.md` files checked out.
 * @param source - the remote and ref.
 * @param directory - an empty directory that becomes the working tree.
 * @param options - deadline of each git command and cancellation.
 * @returns the fetched commit.
 * @throws {GitCommandError} when a command fails.
 */
export async function fetchRepository(source: RepositoryRef, directory: string, options: SkillGitOptions): Promise<string> {
  // A ref follows `fetch` as a plain argument; one read from another tool's file was never validated.
  if (source.ref?.startsWith('-') === true) throw new GitCommandError(`"${source.ref}" is not a git ref`)
  await mkdir(directory, { recursive: true })
  await remoteGit(directory, ['init', '-q', '--template='], options)
  // The settings also govern the fetches that a checkout of a partial clone starts by itself.
  for (const [key, value] of [
    ['core.symlinks', 'false'], ['core.autocrlf', 'false'], ['core.hooksPath', '/dev/null'], ['core.sparseCheckout', 'true'],
    ['protocol.ext.allow', 'never'], ['protocol.fd.allow', 'never'],
  ] as const) await remoteGit(directory, ['config', key, value], options)
  await mkdir(join(directory, '.git', 'info'), { recursive: true })
  await writeFile(sparseFile(directory), `${SKILL_FILE}\n`)
  await remoteGit(directory, ['remote', 'add', '--', 'origin', source.url], options)
  await remoteGit(directory, ['fetch', '-q', '--depth', '1', '--no-tags', '--filter=blob:none', 'origin', source.ref ?? 'HEAD'], options)
  await remoteGit(directory, ['checkout', '-q', '--detach', 'FETCH_HEAD'], options)
  return (await remoteGit(directory, ['rev-parse', 'HEAD'], options)).trim()
}

/**
 * Check out the complete folders of the given Skills.
 * @param directory - a working tree {@link fetchRepository} made.
 * @param paths - Skill folders relative to the repository root.
 * @param options - deadline and cancellation.
 * @throws {GitCommandError} when git cannot fetch or write the files.
 */
export async function materializeSkills(directory: string, paths: readonly string[], options: SkillGitOptions): Promise<void> {
  const wanted = paths.map(path => (path === '' ? '/*' : `/${path.replace(/[\\*?[\]!#]/g, '\\$&')}/`))
  const present = new Set((await readFile(sparseFile(directory), 'utf8')).split('\n'))
  const added = wanted.filter(pattern => !present.has(pattern))
  if (added.length === 0) return
  await appendFile(sparseFile(directory), `${added.join('\n')}\n`)
  await remoteGit(directory, ['read-tree', '-mu', 'HEAD'], options)
}

function sparseFile(directory: string): string {
  return join(directory, '.git', 'info', 'sparse-checkout')
}

/**
 * Find the Skills of a fetched commit.
 * @param directory - a working tree {@link fetchRepository} made.
 * @param below - slash-separated folder that limits the search.
 * @param options - deadline and cancellation.
 * @returns one entry per Skill name, preferring visible and shorter folders over copies kept for other agents.
 */
export async function repositorySkills(directory: string, below: string | undefined, options: SkillGitOptions): Promise<FoundSkill[]> {
  const listed = await git(directory, ['ls-files', '-z', '--', SKILL_FILE, `*/${SKILL_FILE}`], options)
  const prefix = below === undefined ? '' : `${below}/`
  const paths = listed.stdout.split('\0').filter(path => path === SKILL_FILE || path.endsWith(`/${SKILL_FILE}`))
    .filter(path => path.startsWith(prefix)).map(path => path.slice(0, -SKILL_FILE.length).replace(/\/$/, ''))
  return await described(directory, paths)
}

/**
 * Find the Skills of a local folder, at most six levels below it and in its first 5000 folders.
 * @param directory - the folder; one that is itself a Skill reports only itself.
 * @returns one entry per Skill name.
 */
export async function folderSkills(directory: string): Promise<FoundSkill[]> {
  const paths: string[] = []
  const pending: { readonly path: string; readonly depth: number }[] = [{ path: '', depth: 0 }]
  let read = 0
  for (const { path, depth } of pending) {
    if (++read > LOCAL_FOLDERS) break
    let entries
    try {
      entries = await readdir(join(directory, path), { withFileTypes: true })
    } catch (error) {
      if (path === '') throw error
      // A folder below the given one that cannot be read holds no Skill the user can install.
      continue
    }
    if (entries.some(entry => entry.isFile() && entry.name === SKILL_FILE)) {
      paths.push(path)
      continue
    }
    if (depth === LOCAL_DEPTH) continue
    for (const entry of entries) {
      if (entry.isDirectory() && !SKIPPED_FOLDERS.has(entry.name)) pending.push({ path: path === '' ? entry.name : `${path}/${entry.name}`, depth: depth + 1 })
    }
  }
  return await described(directory, paths)
}

async function described(directory: string, paths: readonly string[]): Promise<FoundSkill[]> {
  const byName = new Map<string, FoundSkill>()
  const ordered = [...paths].sort((left, right) => (
    preference(left) - preference(right) || left.length - right.length || (left < right ? -1 : 1)
  ))
  for (const path of ordered) {
    const text = readSkillText(await readFile(join(directory, path, SKILL_FILE), 'utf8'))
    const key = text.name ?? path
    if (!byName.has(key)) byName.set(key, { path, name: text.name, description: text.description })
  }
  return [...byName.values()].sort((left, right) => label(left).localeCompare(label(right)))
}

/** Hidden folders hold copies for one agent, and examples or tests hold Skills that are not meant to be installed. */
function preference(path: string): number {
  const segments = path.split('/')
  return (segments.some(segment => segment.startsWith('.')) ? 2 : 0) + (segments.some(segment => /^(?:tests?|fixtures|examples?|node_modules)$/.test(segment)) ? 1 : 0)
}

function label(skill: FoundSkill): string {
  return skill.name ?? basename(skill.path)
}
