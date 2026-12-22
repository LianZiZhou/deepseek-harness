/**
 * Installs Skills from repositories and folders: reads a source into a probe, copies chosen Skills into a Skill root
 * with a record of where they came from, and checks and updates those copies against their repository.
 * @module @deepseek-ai/dsh-capability-library/src/skill-installer
 */

import { randomUUID } from 'node:crypto'
import { copyFile, lstat, mkdir, mkdtemp, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import { isSkillName } from '@deepseek-ai/dsh-skill'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { stringify as stringifyYaml } from 'yaml'
import { GitCommandError, type SkillGitOptions } from './git-command.ts'
import { digestKey, installKey } from './install-key.ts'
import { mapLimited } from './map-limited.ts'
import { parseSkillAddress, repositoryName, SkillAddressError, type SkillAddress } from './skill-address.ts'
import { checkSkillFiles } from './skill-check.ts'
import { digestSkill, listSkillFiles, SKILL_FILE, SkillFolderLimitError, type SkillFolderLimits } from './skill-files.ts'
import { standaloneSkill, type ManagedSkill } from './skill-management.ts'
import {
  fetchRepository, folderSkills, materializeSkills, remoteCommit, repositorySkills, type FoundSkill, type RepositoryRef,
} from './skill-repository.ts'
import { recycleSkill } from './skill-trash.ts'
import type { StoredSkillInstall, StoredSkillRepository } from './spec.ts'
import type {
  CapabilitySkillUpdate, CapabilitySkillUpdateState, CapabilityUpdateFailure, SkillFinding, SkillInstallFailureReason,
  SkillInstallValue, SkillProbeId, SkillProbeItem, SkillProbeValue, SkillRepositoryAdditions,
} from './types.ts'

/** Limits and lifetime of installations. */
export interface SkillInstallerOptions extends SkillFolderLimits {
  /** Most Skills one source lists. */
  readonly maxSkills: number
  /** Milliseconds a probe and its temporary files are kept after their last use. */
  readonly probeTtlMs: number
  /** Repositories read at once during a check or update. */
  readonly concurrency: number
  /** Deadline and cancellation of each git command. */
  readonly git: SkillGitOptions
}

/** The tables the installer records installations in. */
export interface SkillInstallerTables {
  readonly installs: KvTable<string, StoredSkillInstall>
  readonly repositories: KvTable<string, StoredSkillRepository>
}

/** One installed Skill whose repository is known, from the library's record or another tool's lock file. */
export interface SkillCopy {
  readonly name: string
  readonly directory: string
  readonly url: string
  readonly ref?: string
  /** Folder in the repository; absent when only the name is known. */
  readonly path?: string
  /** The library's own record; without it, the installed commit and files are unknown. */
  readonly record?: StoredSkillInstall
}

/** One Skill of another agent's folder. */
export interface AgentSkill {
  readonly agent: string
  readonly directory: string
  readonly found: FoundSkill
  /** The repository the Skill's folder came from, when it can be told. */
  readonly origin?: { readonly url: string; readonly ref?: string; readonly path: string; readonly commit: string }
}

type StoredOrigin = StoredSkillInstall['origin']

/** One Skill a probe can install. */
interface ProbedSkill {
  readonly found: FoundSkill
  readonly directory: string
  readonly origin: StoredOrigin
  readonly agent?: string
}

/** One source kept for a later check or installation. */
interface Probe {
  readonly source: SkillProbeValue['source']
  readonly skills: ReadonlyMap<string, ProbedSkill>
  /** The temporary working tree of a repository, whose Skill folders are fetched on demand. */
  readonly checkout?: string
  timer: ReturnType<typeof setTimeout>
}

/** The outcome of comparing one copy with its repository, and the fetched folder that would replace it. */
interface Comparison {
  readonly state: CapabilitySkillUpdateState
  readonly replacement?: { readonly directory: string; readonly path: string; readonly commit: string }
}

/** Reads sources, installs Skills, and compares installed copies with their repositories. */
export class SkillInstaller {
  private readonly probes = new Map<SkillProbeId, Probe>()

  /**
   * @param options - limits, lifetime, and git deadlines.
   * @param tables - where installations and repository listings are recorded.
   * @param warn - reports a temporary folder that could not be deleted.
   */
  constructor(
    private readonly options: SkillInstallerOptions,
    private readonly tables: SkillInstallerTables,
    private readonly warn: (error: unknown) => void,
  ) {}

  /** Drop every probe with its temporary files. */
  async dispose(): Promise<void> {
    await Promise.all([...this.probes.keys()].map(id => this.drop(id)))
  }

  /**
   * Read the Skills of an address.
   * @param text - the address as the user gave it.
   * @param installed - discovered Skills by name, which mark listed Skills the library already has.
   * @returns the source with its Skills, and the paths the address selects.
   * @throws RemoteError `capability-library/invalid-address` or `capability-library/source-unreadable`.
   */
  async probe(text: string, installed: ReadonlyMap<string, ManagedSkill>): Promise<SkillProbeValue> {
    let address: SkillAddress
    try {
      address = parseSkillAddress(text)
    } catch (error) {
      if (!(error instanceof SkillAddressError)) throw error
      throw new RemoteError('capability-library/invalid-address', `capability-library: ${error.message}`, { problem: error.problem })
    }
    const read = address.kind === 'git' ? await this.readRepository(address) : await this.readFolder(address.path)
    const picked = [...read.skills].flatMap(([path, skill]) => (
      address.pick.some(name => name === skill.found.name || name === basename(path)) ? [path] : []
    ))
    return this.keep(read, installed, picked)
  }

  /**
   * Offer Skills that other agents keep, each installable like the Skills of a repository.
   * @param skills - the Skills with their folders.
   * @param installed - discovered Skills by name.
   * @returns a probe over them; `path` is the Skill's absolute folder.
   */
  offer(skills: readonly AgentSkill[], installed: ReadonlyMap<string, ManagedSkill>): SkillProbeValue {
    const probed = new Map(skills.map(skill => [skill.directory, {
      found: { ...skill.found, path: skill.directory }, directory: skill.directory, agent: skill.agent,
      origin: skill.origin === undefined ? { kind: 'directory', path: skill.directory } : { kind: 'git', ...skill.origin },
    } satisfies ProbedSkill] as const))
    return this.keep({ source: { kind: 'directory', path: '' }, skills: probed }, installed, [])
  }

  /**
   * Check the files of probed Skills.
   * @param id - the probe.
   * @param paths - the Skills; one the probe does not list is left out.
   * @returns findings by path.
   * @throws RemoteError `capability-library/probe-expired` or `capability-library/source-unreadable`.
   */
  async check(id: SkillProbeId, paths: readonly string[]): Promise<Record<string, readonly SkillFinding[]>> {
    const probe = this.use(id)
    const wanted = paths.filter(path => probe.skills.has(path))
    await this.materialize(probe, wanted)
    const findings: Record<string, readonly SkillFinding[]> = {}
    for (const path of wanted) {
      const directory = probe.skills.get(path)?.directory
      if (directory === undefined) continue
      try {
        findings[path] = await checkSkillFiles(directory, await listSkillFiles(directory, this.options))
      } catch (error) {
        // A folder over the limits is refused by the installation itself, which reports the reason.
        if (!(error instanceof SkillFolderLimitError)) throw error
      }
    }
    return findings
  }

  /**
   * Copy probed Skills into a Skill root and record where each came from.
   * @param id - the probe.
   * @param paths - the Skills.
   * @param root - the Skill root, created when absent.
   * @param replace - whether a folder that already holds the name is recycled first.
   * @returns installed names in request order and the others with their reason.
   * @throws RemoteError `capability-library/probe-expired` or `capability-library/source-unreadable`.
   */
  async install(id: SkillProbeId, paths: readonly string[], root: string, replace: boolean): Promise<SkillInstallValue> {
    const probe = this.use(id)
    await this.materialize(probe, paths.filter(path => probe.skills.has(path)))
    const installed: string[] = []
    const failures: SkillInstallValue['failures'][number][] = []
    for (const path of new Set(paths)) {
      const skill = probe.skills.get(path)
      const name = skill?.found.name ?? basename(path)
      const fail = (reason: SkillInstallFailureReason, message?: string): void => {
        failures.push({ name, reason, ...message === undefined ? {} : { message } })
      }
      if (skill === undefined) {
        fail('missing')
        continue
      }
      if (problemOf(skill.found) !== undefined) {
        fail('invalid')
        continue
      }
      try {
        const outcome = await this.place(skill.directory, name, root, replace)
        if (typeof outcome === 'string') {
          fail(outcome)
          continue
        }
        const now = Date.now()
        await this.tables.installs.put(installKey(outcome.directory), {
          directory: outcome.directory, name, origin: skill.origin, digest: outcome.digest, installedAt: now, updatedAt: now,
        })
        installed.push(name)
      } catch (error) {
        fail(error instanceof SkillFolderLimitError ? 'too-large' : 'failed', messageOf(error))
      }
    }
    return { installed, failures }
  }

  /**
   * Write a new Skill folder.
   * @param name - the Skill name.
   * @param description - what the Skill is for.
   * @param instructions - Markdown after the front matter.
   * @param root - the Skill root, created when absent.
   * @returns the new folder.
   * @throws RemoteError `capability-library/skill-not-created` when the name is taken or the folder cannot be written.
   */
  async create(name: string, description: string, instructions: string, root: string): Promise<string> {
    const refuse = (reason: 'exists' | 'failed', message: string, cause?: unknown): RemoteError =>
      new RemoteError('capability-library/skill-not-created', `capability-library: Skill "${name}" was not created: ${message}`, { name, reason }, { cause })
    const directory = join(root, name)
    try {
      await mkdir(root, { recursive: true })
      if (await exists(directory)) throw refuse('exists', `${directory} already exists`)
      await mkdir(directory)
      const front = stringifyYaml({ name, description }, { lineWidth: 0 })
      // A folder deleted by hand may have left a record that names another origin.
      await this.tables.installs.delete(installKey(directory))
      await writeFile(join(directory, SKILL_FILE), `---\n${front}---\n\n${instructions.trim() === '' ? `# ${name}` : instructions.trim()}\n`, { flag: 'wx' })
    } catch (error) {
      if (error instanceof RemoteError) throw error
      throw refuse('failed', messageOf(error), error)
    }
    return directory
  }

  /**
   * Compare installed copies with their repositories. A repository whose commit every copy already has is not fetched.
   * @param copies - the copies.
   * @returns one state per copy in order, and Skills the repositories added since the library last read them.
   */
  async compare(
    copies: readonly SkillCopy[],
  ): Promise<{ readonly states: CapabilitySkillUpdate[]; readonly added: SkillRepositoryAdditions[] }> {
    const compared = await this.eachRepository(copies, (group, commit, checkout) => this.compareGroup(group, commit, checkout))
    return {
      states: copies.map(copy => ({ name: copy.name, ...compared.get(copy)?.state ?? { state: 'failed', message: 'the repository was not read' } })),
      added: this.additions(copies),
    }
  }

  /**
   * Replace copies whose repository holds different files. A replaced folder goes to the recycle folder.
   * @param copies - the copies.
   * @param replaceEdited - whether copies changed since their installation are replaced too.
   * @returns updated names, and each other copy with the state that left it unchanged.
   */
  async update(
    copies: readonly SkillCopy[], replaceEdited: boolean,
  ): Promise<{ readonly updated: string[]; readonly failures: CapabilityUpdateFailure[] }> {
    const updated: string[] = []
    const failures: CapabilityUpdateFailure[] = []
    await this.eachRepository(copies, async (group, commit, checkout) => {
      const compared = await this.compareGroup(group, commit, checkout)
      for (const copy of group) {
        const { state, replacement } = compared.get(copy) ?? { state: { state: 'failed' as const, message: 'the repository was not read' } }
        if (state.state !== 'update-available') {
          failures.push({ name: copy.name, ...state })
          continue
        }
        if (replacement === undefined || state.edited === true && !replaceEdited) {
          failures.push({ name: copy.name, state: 'local-changes' })
          continue
        }
        failures.push(...await this.replaceCopy(copy, replacement).then((left) => {
          if (left === undefined) updated.push(copy.name)
          return left === undefined ? [] : [left]
        }))
      }
      return compared
    }, (copy, state) => { failures.push({ name: copy.name, ...state }) })
    return { updated: copies.map(copy => copy.name).filter(name => updated.includes(name)), failures }
  }

  private async replaceCopy(copy: SkillCopy, next: NonNullable<Comparison['replacement']>): Promise<CapabilityUpdateFailure | undefined> {
    try {
      const outcome = await this.place(next.directory, copy.name, dirname(copy.directory), true, basename(copy.directory))
      if (typeof outcome === 'string') return { name: copy.name, state: 'failed', message: `${copy.directory} cannot be replaced` }
      const now = Date.now()
      await this.tables.installs.put(installKey(outcome.directory), {
        directory: outcome.directory, name: copy.name, digest: outcome.digest, installedAt: copy.record?.installedAt ?? now, updatedAt: now,
        origin: { kind: 'git', url: copy.url, path: next.path, commit: next.commit, ...copy.ref === undefined ? {} : { ref: copy.ref } },
      })
      return undefined
    } catch (error) {
      return { name: copy.name, state: 'failed', message: messageOf(error) }
    }
  }

  /** Run one step per repository, fetching it only when a copy does not have its current commit. */
  private async eachRepository(
    copies: readonly SkillCopy[],
    run: (group: readonly SkillCopy[], commit: string, checkout: string | undefined) => Promise<Map<SkillCopy, Comparison>>,
    onFailure?: (copy: SkillCopy, state: Extract<CapabilitySkillUpdateState, { readonly state: 'failed' }>) => void,
  ): Promise<Map<SkillCopy, Comparison>> {
    const groups = new Map<string, SkillCopy[]>()
    for (const copy of copies) {
      const key = repositoryKey(copy)
      groups.set(key, [...groups.get(key) ?? [], copy])
    }
    const results = new Map<SkillCopy, Comparison>()
    await mapLimited([...groups.values()], this.options.concurrency, async (group) => {
      const [first] = group
      if (first === undefined) return
      const source: RepositoryRef = { url: first.url, ...first.ref === undefined ? {} : { ref: first.ref } }
      const directory = await temporaryFolder()
      try {
        const commit = await remoteCommit(source, directory, this.options.git)
        if (commit === undefined) throw new GitCommandError(`${first.url} has no ${first.ref === undefined ? 'default branch' : `branch or tag "${first.ref}"`}`)
        const current = group.every(copy => copy.record?.origin.kind === 'git' && copy.record.origin.commit === commit)
        const checkout = current ? undefined : join(directory, 'source')
        const fetched = checkout === undefined ? commit : await fetchRepository(source, checkout, this.options.git)
        for (const [copy, comparison] of await run(group, fetched, checkout)) results.set(copy, comparison)
      } catch (error) {
        const state = { state: 'failed' as const, message: messageOf(error) }
        for (const copy of group) {
          results.set(copy, { state })
          onFailure?.(copy, state)
        }
      } finally {
        await this.discard(directory)
      }
    })
    return results
  }

  private async compareGroup(
    group: readonly SkillCopy[], commit: string, checkout: string | undefined,
  ): Promise<Map<SkillCopy, Comparison>> {
    const results = new Map<SkillCopy, Comparison>()
    const listing = checkout === undefined ? [] : await repositorySkills(checkout, undefined, this.options.git)
    const upstream = new Map(group.map(copy => [
      copy, listing.find(found => found.path === copy.path) ?? listing.find(found => found.name === copy.name),
    ] as const))
    if (checkout !== undefined) {
      await materializeSkills(checkout, [...upstream.values()].flatMap(found => found === undefined ? [] : [found.path]), this.options.git)
      await this.noteRepository(group[0], commit, listing)
    }
    for (const copy of group) results.set(copy, await this.compareCopy(copy, commit, checkout, upstream.get(copy)))
    return results
  }

  private async compareCopy(
    copy: SkillCopy, commit: string, checkout: string | undefined, found: FoundSkill | undefined,
  ): Promise<Comparison> {
    try {
      const local = await digestSkill(copy.directory, this.options)
      const edited = copy.record !== undefined && copy.record.digest !== local ? { edited: true as const } : {}
      if (checkout === undefined) return { state: { state: 'up-to-date', ...edited } }
      if (found === undefined) return { state: { state: 'removed' } }
      const directory = join(checkout, found.path)
      const remote = await digestSkill(directory, this.options)
      if (remote === local || remote === copy.record?.digest) {
        const { record } = copy
        // The new commit left this Skill as it was, so the next check can skip the fetch.
        if (record?.origin.kind === 'git') await this.tables.installs.put(installKey(record.directory), { ...record, digest: remote, origin: { ...record.origin, commit } })
        return { state: { state: 'up-to-date', ...remote === local ? {} : edited } }
      }
      return { state: { state: 'update-available', ...edited }, replacement: { directory, path: found.path, commit } }
    } catch (error) {
      return { state: { state: 'failed', message: messageOf(error) } }
    }
  }

  /** Record a repository's Skill folders, keeping the names it added since the listing the user last saw. */
  private async noteRepository(source: RepositoryRef | undefined, commit: string, listing: readonly FoundSkill[]): Promise<void> {
    if (source === undefined) return
    const key = digestKey(repositoryKey(source))
    const previous = this.tables.repositories.get(key)
    const paths = listing.map(found => found.path)
    const added = previous === undefined ? [] : listing.flatMap(found => (
      found.name === undefined || previous.known.includes(found.path) || problemOf(found) !== undefined ? [] : [found.name]
    ))
    await this.tables.repositories.put(key, {
      url: source.url, ...source.ref === undefined ? {} : { ref: source.ref }, commit, known: previous?.known ?? paths, added,
    })
  }

  private additions(copies: readonly SkillCopy[]): SkillRepositoryAdditions[] {
    const names = new Set(copies.map(copy => copy.name))
    const sources = new Map(copies.map(copy => [repositoryKey(copy), copy] as const))
    return [...sources].flatMap(([key, source]) => {
      const added = this.tables.repositories.get(digestKey(key))?.added.filter(name => !names.has(name)) ?? []
      if (added.length === 0) return []
      const repository = repositoryName(source.url)
      return [{
        url: source.url, names: added, address: source.ref === undefined ? source.url : `${source.url}#${source.ref}`,
        ...repository === undefined ? {} : { repository },
      }]
    })
  }

  private async readRepository(address: Extract<SkillAddress, { readonly kind: 'git' }>): Promise<Omit<Probe, 'timer'>> {
    const checkout = await temporaryFolder()
    try {
      const commit = await fetchRepository(address, checkout, this.options.git)
      const listing = await repositorySkills(checkout, address.path, this.options.git)
      const everything = address.path === undefined ? listing : await repositorySkills(checkout, undefined, this.options.git)
      await this.tables.repositories.put(digestKey(repositoryKey(address)), {
        url: address.url, ...address.ref === undefined ? {} : { ref: address.ref }, commit,
        known: everything.map(found => found.path), added: [],
      })
      const repository = repositoryName(address.url)
      const ref = address.ref === undefined ? {} : { ref: address.ref }
      return {
        checkout,
        source: {
          kind: 'git', url: address.url, commit, ...ref, ...repository === undefined ? {} : { repository },
          ...address.path === undefined ? {} : { path: address.path },
        },
        skills: new Map(listing.map(found => [found.path, {
          found, directory: join(checkout, found.path), origin: { kind: 'git', url: address.url, path: found.path, commit, ...ref },
        }] as const)),
      }
    } catch (error) {
      await this.discard(checkout)
      throw unreadable(error)
    }
  }

  private async readFolder(path: string): Promise<Omit<Probe, 'timer'>> {
    try {
      if (!(await stat(path)).isDirectory()) throw /* plain-error: unreadable() wraps it. */ new Error(`${path} is not a folder`)
      const listing = await folderSkills(path)
      return {
        source: { kind: 'directory', path },
        skills: new Map(listing.map((found) => {
          const directory = join(path, found.path)
          return [found.path, { found, directory, origin: { kind: 'directory', path: directory } }] as const
        })),
      }
    } catch (error) {
      throw unreadable(error)
    }
  }

  private keep(read: Omit<Probe, 'timer'>, installed: ReadonlyMap<string, ManagedSkill>, picked: readonly string[]): SkillProbeValue {
    const id = brandString<SkillProbeId>(randomUUID())
    this.probes.set(id, { ...read, timer: this.expire(id) })
    const skills = [...read.skills].slice(0, this.options.maxSkills).map(([path, skill]) => this.view(path, skill, installed))
    return { id, source: read.source, skills, picked }
  }

  private view(path: string, skill: ProbedSkill, installed: ReadonlyMap<string, ManagedSkill>): SkillProbeItem {
    const { found, agent, origin } = skill
    const problem = problemOf(found)
    const existing = found.name === undefined ? undefined : installed.get(found.name)
    const directory = existing?.identity.directory
    const recorded = directory === undefined ? undefined : this.tables.installs.get(installKey(directory))?.origin
    return {
      path, name: found.name ?? basename(path), description: found.description ?? '',
      ...problem === undefined ? {} : { problem }, ...agent === undefined ? {} : { agent },
      ...existing === undefined ? {} : {
        existing: { ...directory === undefined ? {} : { directory }, sameSource: recorded !== undefined && sameOrigin(recorded, origin) },
      },
    }
  }

  private use(id: SkillProbeId): Probe {
    const probe = this.probes.get(id)
    if (probe === undefined) throw new RemoteError('capability-library/probe-expired', 'capability-library: the source was read too long ago; read it again', { id })
    clearTimeout(probe.timer)
    probe.timer = this.expire(id)
    return probe
  }

  private expire(id: SkillProbeId): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => { void this.drop(id) }, this.options.probeTtlMs)
    timer.unref()
    return timer
  }

  private async drop(id: SkillProbeId): Promise<void> {
    const probe = this.probes.get(id)
    this.probes.delete(id)
    if (probe === undefined) return
    clearTimeout(probe.timer)
    if (probe.checkout !== undefined) await this.discard(probe.checkout)
  }

  private async discard(directory: string): Promise<void> {
    try {
      await rm(directory, { recursive: true, force: true })
    } catch (error) {
      this.warn(error)
    }
  }

  private async materialize(probe: Probe, paths: readonly string[]): Promise<void> {
    if (probe.checkout === undefined || paths.length === 0) return
    try {
      await materializeSkills(probe.checkout, paths, this.options.git)
    } catch (error) {
      throw unreadable(error)
    }
  }

  /** Copy one Skill beside the root, then move it into place, so discovery never sees half a folder. */
  private async place(
    source: string, name: string, root: string, replace: boolean, folder = name,
  ): Promise<{ readonly directory: string; readonly digest: string } | 'exists' | 'occupied'> {
    const directory = join(root, folder)
    const taken = await exists(directory)
    if (taken && !replace) return 'exists'
    const files = await listSkillFiles(source, this.options)
    await mkdir(root, { recursive: true })
    // Beside the real root, so that the last step is a rename on one file system even when the root is a link.
    const staging = await mkdtemp(join(dirname(await realpath(root)), '.skill-install-'))
    try {
      const staged = join(staging, folder)
      for (const { path } of files) {
        const target = join(staged, ...path.split('/'))
        await mkdir(dirname(target), { recursive: true })
        await copyFile(join(source, ...path.split('/')), target)
      }
      const digest = await digestSkill(staged, this.options)
      if (taken) {
        if (!await standaloneSkill(directory)) return 'occupied'
        await recycleSkill(name, directory)
      }
      await rename(staged, directory)
      return { directory, digest }
    } finally {
      await this.discard(staging)
    }
  }
}

/** Addresses of one repository at one ref share a key, whatever protocol they name. */
function repositoryKey(source: RepositoryRef): string {
  return `${repositoryName(source.url)?.toLowerCase() ?? source.url}#${source.ref ?? ''}`
}

function sameOrigin(left: StoredOrigin, right: StoredOrigin): boolean {
  if (left.kind === 'git' && right.kind === 'git') return repositoryKey({ url: left.url }) === repositoryKey({ url: right.url })
  return left.kind === 'directory' && right.kind === 'directory' && left.path === right.path
}

function problemOf(found: FoundSkill): SkillProbeItem['problem'] {
  if (found.name === undefined || !isSkillName(found.name)) return 'invalid-name'
  return found.description === undefined ? 'no-description' : undefined
}

function unreadable(error: unknown): RemoteError {
  const reason = messageOf(error)
  return new RemoteError('capability-library/source-unreadable', `capability-library: the source could not be read: ${reason}`, { reason }, { cause: error })
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function temporaryFolder(): Promise<string> {
  return await mkdtemp(join(tmpdir(), 'dsh-skill-source-'))
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false
    throw error
  }
}
