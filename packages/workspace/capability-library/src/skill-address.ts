/**
 * Reads the address a user gives for Skills: `owner/repo`, a GitHub, GitLab, Gitea, or skills.sh page, any git URL, a
 * folder on this computer, or a pasted `npx skills add …` command.
 * @module @deepseek-ai/dsh-capability-library/src/skill-address
 */

import { isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expandHomePath } from '@deepseek-ai/dsh-home-paths'

/** Where Skills are read from: one git repository, optionally at a ref and below a path, or a local folder. */
export type SkillAddress =
  | {
    readonly kind: 'git'
    /** The URL git fetches, without credentials of an `http(s)` address. */
    readonly url: string
    /** Branch, tag, or commit; the remote's default branch when absent. */
    readonly ref?: string
    /** Slash-separated folder in the repository that limits the search. */
    readonly path?: string
    /** Skill names the address selects, such as `--skill` of a pasted command. */
    readonly pick: readonly string[]
  }
  | { readonly kind: 'directory'; readonly path: string; readonly pick: readonly string[] }

/** Why an address is refused. */
export type SkillAddressProblem = 'empty' | 'unsupported' | 'credentials'

/** An address this library does not read. */
export class SkillAddressError extends /* plain-error: contained in the library, which reports a coded error or a reason. */ Error {
  /**
   * @param problem - the reason.
   * @param address - the address as given, without its credentials when those are the reason.
   */
  constructor(readonly problem: SkillAddressProblem, address: string) {
    super({
      empty: 'the address is empty',
      credentials: 'the address carries a password; use a git credential helper instead',
      unsupported: `"${address}" is not a repository or a folder`,
    }[problem])
  }
}

const SEGMENT = /^[\w.-]+$/
const REF = /^(?!-)(?!.*\.\.)[\w./+@-]+$/
const SCP = /^([\w.-]+@)?([\w.-]+):(?!\/\/)([\w./~-]+)$/
const SKILLS_COMMAND = /^(?:npx|bunx|pnpx|pnpm\s+dlx|yarn\s+dlx)\s+(?:-y\s+|--yes\s+)?skills(?:@\S+)?\s+(?:add|a|install|i)\s+(.+)$/

/**
 * Read one address.
 * @param text - the address as the user typed or pasted it.
 * @returns the repository or folder it names.
 * @throws {SkillAddressError} for an empty address, one that names neither, or a URL with a password.
 */
export function parseSkillAddress(text: string): SkillAddress {
  const command = SKILLS_COMMAND.exec(text.trim())?.[1]
  if (command !== undefined) return fromCommand(command)
  const address = text.trim().replace(/^[<"'`]+|[>"'`]+$/g, '').trim()
  if (address === '') throw new SkillAddressError('empty', address)
  if (address.startsWith('-') || /^\w+::/.test(address) || /\s/.test(address) && !localPath(address)) throw new SkillAddressError('unsupported', address)
  if (localPath(address)) return { kind: 'directory', path: folderPath(address), pick: [] }
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(address)) return fromUrl(address)
  const scp = SCP.exec(address)
  if (scp !== null) return { kind: 'git', url: address, pick: [] }
  return fromShorthand(address)
}

/** The first positional argument of `skills add` with the names its `--skill` options select. */
function fromCommand(rest: string): SkillAddress {
  const words = rest.trim().split(/\s+/)
  const pick: string[] = []
  let address: string | undefined
  for (let at = 0; at < words.length; at++) {
    const word = words[at] ?? ''
    if (word === '--skill' || word === '-s') {
      while (words[at + 1] !== undefined && !words[at + 1]?.startsWith('-')) pick.push(unquote(words[++at] ?? ''))
    } else if (word === '--agent' || word === '-a') {
      while (words[at + 1] !== undefined && !words[at + 1]?.startsWith('-')) at++
    } else if (!word.startsWith('-')) address ??= word
  }
  const parsed = parseSkillAddress(address ?? '')
  return { ...parsed, pick: [...parsed.pick, ...pick.filter(name => name !== '*')] }
}

function unquote(word: string): string {
  return word.replace(/^["']|["']$/g, '')
}

function localPath(address: string): boolean {
  return address.startsWith('file://') || address === '~' || /^~[\\/]/.test(address) || isAbsolute(address) || /^[a-z]:[\\/]/i.test(address)
}

function folderPath(address: string): string {
  return address.startsWith('file://') ? fileURLToPath(address) : expandHomePath(address)
}

/** `owner/repo[/path]`, `owner/repo@skill`, or a repository page without its scheme, each with an optional `#ref`. */
function fromShorthand(address: string): SkillAddress {
  const [target = '', ref] = address.split('#', 2)
  const segments = target.replace(/\/+$/, '').split('/')
  if (segments.length >= 3 && segments[0]?.includes('.')) return fromUrl(`https://${address}`)
  const [owner = '', name = '', ...path] = segments
  const [repository = '', skill] = name.split('@', 2)
  if ([owner, repository, ...path].some(segment => !SEGMENT.test(segment) || segment === '.' || segment === '..')) {
    throw new SkillAddressError('unsupported', address)
  }
  return gitAddress(`https://github.com/${owner}/${repository.replace(/\.git$/, '')}`, ref, path.join('/'), skill === undefined ? [] : [skill], address)
}

function fromUrl(address: string): SkillAddress {
  if (!URL.canParse(address)) throw new SkillAddressError('unsupported', address)
  const url = new URL(address)
  if (url.password !== '') throw new SkillAddressError('credentials', address)
  if (url.protocol === 'ssh:') return { kind: 'git', url: address, pick: [] }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new SkillAddressError('unsupported', address)
  const ref = url.hash === '' ? undefined : decodeURIComponent(url.hash.slice(1))
  const segments = url.pathname.split('/').filter(segment => segment !== '').map(decodeURIComponent)
  const origin = `${url.protocol}//${url.host}`
  const host = url.hostname.replace(/^www\./, '')
  if (host === 'skills.sh') {
    const [owner, repository, skill] = segments
    if (owner === undefined || repository === undefined) throw new SkillAddressError('unsupported', address)
    return gitAddress(`https://github.com/${owner}/${repository}`, undefined, '', skill === undefined ? [] : [skill], address)
  }
  const page = repositoryPage(host, segments)
  if (page.repository.length === 0) throw new SkillAddressError('unsupported', address)
  const repository = page.repository.join('/').replace(/\.git$/, '')
  // Only hosts known to serve the address without the suffix lose it; another server may route on it.
  const suffix = host === 'github.com' || !page.repository.at(-1)?.endsWith('.git') ? '' : '.git'
  return gitAddress(`${origin}/${repository}${suffix}`, page.ref ?? ref, page.path.join('/'), [], address)
}

/** Split a repository page's path into the repository, and the ref and folder a tree or file page shows. */
function repositoryPage(host: string, segments: readonly string[]): {
  readonly repository: readonly string[]
  readonly ref?: string
  readonly path: readonly string[]
} {
  const folder = (kind: string | undefined, path: readonly string[]): readonly string[] => kind === 'blob' || path.at(-1) === 'SKILL.md' ? path.slice(0, -1) : path
  const dash = segments.indexOf('-')
  if (dash > 0) {
    const [kind, ref, ...path] = segments.slice(dash + 1)
    return { repository: segments.slice(0, dash), ...ref === undefined ? {} : { ref }, path: folder(kind, path) }
  }
  const marker = segments[2]
  if (segments.length > 3 && (marker === 'tree' || marker === 'blob')) {
    const [ref, ...path] = segments.slice(3)
    return { repository: segments.slice(0, 2), ...ref === undefined ? {} : { ref }, path: folder(marker, path) }
  }
  if (segments.length > 4 && marker === 'src' && ['branch', 'tag', 'commit'].includes(segments[3] ?? '')) {
    const [ref, ...path] = segments.slice(4)
    return { repository: segments.slice(0, 2), ...ref === undefined ? {} : { ref }, path: folder(undefined, path) }
  }
  return { repository: host === 'github.com' ? segments.slice(0, 2) : segments, path: [] }
}

function gitAddress(url: string, ref: string | undefined, path: string, pick: readonly string[], address: string): SkillAddress {
  if (ref !== undefined && !REF.test(ref) || path.split('/').includes('..')) throw new SkillAddressError('unsupported', address)
  const parsed = new URL(url)
  parsed.username = ''
  return {
    kind: 'git', url: parsed.href.replace(/\/$/, ''), pick,
    ...ref === undefined ? {} : { ref }, ...path === '' ? {} : { path },
  }
}

/**
 * Name a git remote by host and path, so that HTTPS, SSH, and scp addresses of one repository compare equal.
 * @param url - a git remote URL.
 * @returns `<host>/<path>` without user, port, `.git`, or trailing slash; `undefined` for a local or unreadable remote.
 */
export function repositoryName(url: string): string | undefined {
  const scp = /^(?:[^@/\s]+@)?([\w.-]+):(?!\/\/)(.+)$/.exec(url)
  if (scp !== null && !/^[a-z]$/i.test(scp[1] ?? '')) return joined(scp[1] ?? '', scp[2] ?? '')
  if (!URL.canParse(url)) return undefined
  const parsed = new URL(url)
  if (parsed.protocol === 'file:' || parsed.hostname === '') return undefined
  return joined(parsed.hostname, parsed.pathname)
}

function joined(host: string, path: string): string | undefined {
  const repository = path.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '')
  return repository === '' ? undefined : `${host.replace(/^www\./, '').toLowerCase()}/${repository}`
}
