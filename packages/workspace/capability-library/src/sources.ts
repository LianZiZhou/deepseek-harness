/**
 * Origin derivation for library items: the repository or package that holds a Skill directory, and the package,
 * endpoint, or executable behind an MCP server entry.
 * @module @deepseek-ai/dsh-capability-library/src/sources
 */

import { readFile, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { installKey } from './install-key.ts'
import { repositoryName } from './skill-address.ts'
import type { LockedSkill } from './skill-lock.ts'
import type { StoredSkillInstall } from './spec.ts'
import type { CapabilitySource } from './types.ts'

/** Launchers whose first non-option argument names the npm package they run. */
const NPM_LAUNCHERS = new Set(['npx', 'pnpx', 'bunx'])

/**
 * The origin of an MCP server entry. A stdio entry run by an npm launcher names its package without a version
 * suffix; another stdio entry names its executable's basename; a streamable-http entry names its URL origin.
 * @param entry - the transport fields of the entry.
 * @returns the origin.
 */
export function mcpSource(entry: {
  readonly transport: 'stdio' | 'streamable-http'
  readonly command: string
  readonly args: readonly string[]
  readonly url: string
}): CapabilitySource {
  if (entry.transport === 'streamable-http') {
    try {
      return { kind: 'url', url: new URL(entry.url).origin }
    } catch (_unparsable) {
      // A templated or relative endpoint has no parsable origin; the URL itself groups the server.
      return { kind: 'url', url: entry.url }
    }
  }
  const command = basename(entry.command).replace(/\.(cmd|exe)$/i, '')
  const args = command === 'pnpm' && entry.args[0] === 'dlx' ? entry.args.slice(1)
    : command === 'npm' && entry.args[0] === 'exec' ? entry.args.slice(1)
      : NPM_LAUNCHERS.has(command) ? entry.args
        : undefined
  const spec = args?.find(arg => !arg.startsWith('-'))
  if (spec !== undefined) return { kind: 'npm', package: packageName(spec) }
  return { kind: 'command', command }
}

/** An npm package spec without its version or tag suffix. */
function packageName(spec: string): string {
  const at = spec.indexOf('@', spec.startsWith('@') ? 1 : 0)
  return at === -1 ? spec : spec.slice(0, at)
}

/**
 * The origin of a Skill directory on this machine: the nearest enclosing `node_modules` package, else the nearest
 * enclosing repository with its `origin` remote URL, else the directory itself.
 * @param directory - absolute Skill directory.
 * @returns the origin.
 */
export async function skillDirectorySource(directory: string): Promise<CapabilitySource> {
  const segments = directory.split(sep)
  const modules = segments.lastIndexOf('node_modules')
  const first = modules === -1 ? undefined : segments[modules + 1]
  if (first !== undefined) {
    const second = segments[modules + 2]
    return { kind: 'npm', package: first.startsWith('@') && second !== undefined ? `${first}/${second}` : first }
  }
  let current = directory
  while (true) {
    const git = await gitDirectory(join(current, '.git'))
    if (git !== undefined) {
      const url = await originUrl(git)
      return url === undefined ? { kind: 'git', root: current } : { kind: 'git', root: current, url }
    }
    const parent = dirname(current)
    if (parent === current) return { kind: 'directory', path: directory }
    current = parent
  }
}

/** Records of where copied Skills came from. */
export interface SkillOrigins {
  /** The library's own installations by {@link installKey}. */
  readonly installs: Pick<KvTable<string, StoredSkillInstall>, 'get'>
  /** What the `skills` command line tool recorded, by Skill name. */
  readonly locked: ReadonlyMap<string, LockedSkill>
  /** The only Skill root that tool installs into. */
  readonly lockedRoot: string
}

/**
 * The origin of a Skill directory, for one that was copied from a repository too: a library installation, then the
 * `skills` tool's record, then what {@link skillDirectorySource} finds around the directory.
 * @param directory - absolute Skill directory.
 * @param origins - the records.
 * @returns the origin, and when the Skill was installed or its directory was created.
 */
export async function tracedSkillSource(
  directory: string, origins: SkillOrigins,
): Promise<{ readonly source: CapabilitySource; readonly installedAt?: number }> {
  const record = origins.installs.get(installKey(directory))
  if (record?.origin.kind === 'git') {
    return { source: copied(directory, record.origin.url, 'library'), installedAt: record.installedAt }
  }
  const locked = dirname(directory) === origins.lockedRoot ? origins.locked.get(basename(directory)) : undefined
  const at = record?.installedAt ?? locked?.installedAt ?? await createdAt(directory)
  const installed = at === undefined ? {} : { installedAt: at }
  if (locked !== undefined) {
    return { source: locked.kind === 'site' ? { kind: 'url', url: locked.url } : copied(directory, locked.url, 'skills-cli'), ...installed }
  }
  const source = await skillDirectorySource(directory)
  const repository = source.kind === 'git' && source.url !== undefined ? repositoryName(source.url) : undefined
  return { source: source.kind === 'git' && repository !== undefined ? { ...source, repository } : source, ...installed }
}

function copied(root: string, url: string, installedBy: 'library' | 'skills-cli'): CapabilitySource {
  const repository = repositoryName(url)
  return { kind: 'git', root, url, installedBy, ...repository === undefined ? {} : { repository } }
}

async function createdAt(directory: string): Promise<number | undefined> {
  try {
    const { birthtimeMs, mtimeMs } = await stat(directory)
    // A file system without creation times reports zero.
    return Math.round(birthtimeMs > 0 ? birthtimeMs : mtimeMs)
  } catch (_missing) {
    // The directory went away after discovery listed it.
    return undefined
  }
}

/** The git directory a `.git` entry names: the entry itself, or the `gitdir:` target of a `.git` file. */
async function gitDirectory(marker: string): Promise<string | undefined> {
  let info
  try {
    info = await stat(marker)
  } catch (_missing) {
    // No `.git` entry here; the caller continues upward.
    return undefined
  }
  if (info.isDirectory()) return marker
  let text: string
  try {
    text = await readFile(marker, 'utf8')
  } catch (_unreadable) {
    // An unreadable `.git` file names no repository the origin can come from.
    return undefined
  }
  const target = /^gitdir:\s*(.+)$/m.exec(text)?.[1]?.trim()
  if (target === undefined) return undefined
  return isAbsolute(target) ? target : resolve(dirname(marker), target)
}

/** The `origin` remote URL in a git directory's config, or in its common directory's for a linked worktree. */
async function originUrl(gitDir: string): Promise<string | undefined> {
  const common = await readText(join(gitDir, 'commondir'))
  const configDir = common === undefined ? gitDir : resolve(gitDir, common.trim())
  const config = await readText(join(configDir, 'config'))
  if (config === undefined) return undefined
  const section = /\[remote "origin"\]([^[]*)/.exec(config)?.[1]
  const url = section === undefined ? undefined : /^\s*url\s*=\s*(.+?)\s*$/m.exec(section)?.[1]
  return url?.replace(/(\/\/)[^/@\s]+@/g, '$1').split(/[?#]/, 1)[0]
}

async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  } catch (_missing) {
    // An absent optional git file leaves the origin unknown.
    return undefined
  }
}
