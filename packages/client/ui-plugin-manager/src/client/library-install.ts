/**
 * State and Host calls of a Skill installation: the source an address names, the Skills chosen from it with the
 * findings in their files, the folder they go to, one-step installation of a catalog Skill, and new Skills.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {
  RemoteResult, SkillCatalogEntry, SkillDetailValue, SkillFinding, SkillInstallTarget, SkillInstallValue, SkillProbeItem, SkillProbeValue,
} from '@deepseek-ai/dsh-api-remotes/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { LibraryController } from './library-store.ts'

/** The installation sheet. */
export interface InstallState {
  readonly open: boolean
  readonly address: string
  readonly status: 'idle' | 'reading' | 'ready' | 'installing'
  /** The Host's message for the latest refused read or installation. */
  readonly failure: string | null
  readonly probe: SkillProbeValue | undefined
  /** Paths of the Skills to install. */
  readonly picked: readonly string[]
  /** Findings by path of the Skills checked so far. */
  readonly findings: Readonly<Record<string, readonly SkillFinding[]>>
  /** The chosen folder; undefined installs into the default one. */
  readonly target: SkillInstallTarget | undefined
  /** Catalog ids of the Skills that install without the sheet. */
  readonly direct: readonly string[]
}

/** Text of a new Skill. */
export interface SkillDraft {
  readonly name: string
  readonly description: string
  readonly instructions: string
}

/** The face the library page injects for installations. */
export interface InstallFace {
  /** Bound by the renderer as `useInstall`. */
  hooks: { install: SnapshotStore<InstallState> }
  /** Open the sheet, and read the address when one is given. */
  openInstall: (address?: string) => void
  closeInstall: () => void
  /** Change the address without reading it. */
  setAddress: (address: string) => void
  /** Read the Skills the address names. */
  readSource: () => void
  /** Add Skills to the choice or take them out. */
  pickSkills: (paths: readonly string[], include: boolean) => void
  setTarget: (target: SkillInstallTarget) => void
  /** Install the chosen Skills; `replace` moves Skills of the same names to the recycle folder first. */
  installPicked: (replace: boolean) => void
  /**
   * Install one catalog Skill into the default folder. A Skill with a warning or a name in use opens the sheet
   * instead, so the user decides.
   */
  installCatalogSkill: (entry: Pick<SkillCatalogEntry, 'id'>) => void
  /**
   * Write a new Skill folder into the chosen folder.
   * @returns the Host's message when it was refused.
   */
  createSkill: (draft: SkillDraft) => Promise<string | undefined>
  /**
   * Read one listed Skill's text, files, and findings.
   * @returns the Host's answer.
   */
  readSkill: (name: string) => Promise<RemoteResult<SkillDetailValue>>
}

/**
 * Whether a source's Skill can be installed at all.
 * @param skill - a Skill of a read source.
 * @returns `false` when its front matter has a problem.
 */
export function installable(skill: SkillProbeItem): boolean {
  return skill.problem === undefined
}

/**
 * Whether a check asks the user to read a Skill before using it.
 * @param findings - the Skill's findings.
 * @returns whether one of them is a warning.
 */
export function hasWarning(findings: readonly SkillFinding[] | undefined): boolean {
  return findings?.some(finding => finding.level === 'warning') ?? false
}

const CLOSED: InstallState = {
  open: false, address: '', status: 'idle', failure: null, probe: undefined, picked: [], findings: {}, target: undefined, direct: [],
}

/** Reads one source at a time, where only the latest read publishes, and installs from it. */
export class InstallController {
  /** State published to the page. */
  readonly store: SnapshotStore<InstallState> = createSnapshotStore<InstallState>(CLOSED)

  private reads = 0
  private disposed = false

  /**
   * @param ctx - the plugin context whose `remote:capabilityLibrary` namespace answers.
   * @param library - the listing an installation changes.
   */
  constructor(private readonly ctx: ClientContext, private readonly library: LibraryController) {}

  /** Stop publishing late settlements. */
  dispose(): void {
    this.disposed = true
  }

  /**
   * Build the page's injected face.
   * @returns the state source and actions.
   */
  face(): InstallFace {
    return {
      hooks: { install: this.store },
      openInstall: (address) => {
        this.reads++
        this.patch({ ...CLOSED, open: true, address: address ?? '', target: this.state().target, direct: this.state().direct })
        if (address !== undefined) void this.read()
      },
      closeInstall: () => {
        this.reads++
        this.patch({ ...CLOSED, target: this.state().target, direct: this.state().direct })
      },
      setAddress: (address) => { this.patch({ address }) },
      readSource: () => { void this.read() },
      pickSkills: (paths, include) => { this.pick(paths, include) },
      setTarget: (target) => { this.patch({ target }) },
      installPicked: (replace) => { void this.installPicked(replace) },
      installCatalogSkill: (entry) => { void this.installCatalogSkill(entry.id) },
      createSkill: draft => this.createSkill(draft),
      readSkill: (name) => {
        const item = this.library.store.getSnapshot().items.find(candidate => candidate.kind === 'skill' && candidate.name === name)
        const directory = item?.skill?.directory
        return this.ctx.remote.capabilityLibrary.skillDetail({
          name, ...directory === undefined ? {} : { directories: { [name]: directory } }, ...this.project(),
        })
      },
    }
  }

  /**
   * Install Skills of a read source and list them.
   * @param probe - the source.
   * @param paths - the Skills to install.
   * @param replace - whether Skills of the same names may move to the recycle folder.
   * @returns the outcome, or the refusal.
   */
  async install(probe: SkillProbeValue, paths: readonly string[], replace: boolean): Promise<RemoteResult<SkillInstallValue>> {
    const answer = await this.ctx.remote.capabilityLibrary.installSkills({
      id: probe.id, paths, ...this.destination(), ...replace ? { replace } : {},
    })
    if (this.disposed || !answer.ok) return answer
    const { installed, failures } = answer.value
    await this.library.load()
    this.library.reportSkipped({ changed: installed.length, skipped: failures })
    const [name] = installed
    if (name !== undefined) {
      this.library.announce({
        notice: { kind: 'installed', count: installed.length, ...installed.length === 1 ? { name } : {} },
        ...replace ? {} : { undo: () => this.library.removeSkills(installed) },
      })
    }
    return answer
  }

  private state(): InstallState {
    return this.store.getSnapshot()
  }

  private project(): { readonly workspaceId?: WorkspaceId } {
    const { workspaceId } = this.library.store.getSnapshot()
    return workspaceId === undefined ? {} : { workspaceId }
  }

  /** The chosen folder, unless the listed project no longer has it. */
  private destination(): { readonly target: SkillInstallTarget; readonly workspaceId?: WorkspaceId } {
    const targets = this.library.store.getSnapshot().installTargets.map(folder => folder.target)
    const { target } = this.state()
    return { target: target !== undefined && targets.includes(target) ? target : targets[0] ?? 'user-agents', ...this.project() }
  }

  private async read(): Promise<void> {
    const address = this.state().address.trim()
    if (address === '') return
    const read = ++this.reads
    this.patch({ status: 'reading', failure: null, probe: undefined, picked: [], findings: {} })
    const answer = await this.ctx.remote.capabilityLibrary.probeSkills({ address, ...this.project() })
    if (read !== this.reads) return
    if (!answer.ok) {
      this.patch({ status: 'idle', failure: answer.error.message })
      return
    }
    this.show(answer.value)
  }

  private show(probe: SkillProbeValue): void {
    const only = probe.skills.length === 1 ? probe.skills.map(skill => skill.path) : []
    const picked = (probe.picked.length > 0 ? probe.picked : only)
      .filter(path => probe.skills.some(skill => skill.path === path && installable(skill)))
    this.patch({ status: 'ready', probe, picked: [], findings: {} })
    this.pick(picked, true)
  }

  private pick(paths: readonly string[], include: boolean): void {
    const { picked, findings, probe } = this.state()
    const changed = new Set(paths)
    this.patch({ picked: include ? [...picked.filter(path => !changed.has(path)), ...paths] : picked.filter(path => !changed.has(path)) })
    const unchecked = include ? paths.filter(path => findings[path] === undefined) : []
    if (probe !== undefined && unchecked.length > 0) void this.check(probe, unchecked)
  }

  private async check(probe: SkillProbeValue, paths: readonly string[]): Promise<void> {
    const answer = await this.ctx.remote.capabilityLibrary.checkProbe({ id: probe.id, paths })
    if (this.state().probe?.id !== probe.id) return
    if (answer.ok) this.patch({ findings: { ...this.state().findings, ...answer.value.findings } })
    else this.patch({ failure: answer.error.message })
  }

  private async installPicked(replace: boolean): Promise<void> {
    const { probe, picked } = this.state()
    if (probe === undefined || picked.length === 0) return
    const read = this.reads
    this.patch({ status: 'installing', failure: null })
    const answer = await this.install(probe, picked, replace)
    if (read !== this.reads) return
    if (answer.ok) this.patch({ ...CLOSED, target: this.state().target, direct: this.state().direct })
    else this.patch({ status: 'ready', failure: answer.error.message })
  }

  private async installCatalogSkill(id: string): Promise<void> {
    if (this.state().direct.includes(id)) return
    this.patch({ direct: [...this.state().direct, id] })
    await this.installDirectly(id)
    this.patch({ direct: this.state().direct.filter(other => other !== id) })
  }

  private async installDirectly(id: string): Promise<void> {
    const remote = this.ctx.remote.capabilityLibrary
    const address = `https://skills.sh/${id}`
    const answer = await remote.probeSkills({ address, ...this.project() })
    if (!answer.ok) {
      this.library.fail(answer.error.message)
      return
    }
    const probe = answer.value
    const skill = probe.skills.find(candidate => candidate.path === probe.picked[0])
    if (skill !== undefined && installable(skill) && skill.existing === undefined) {
      const checked = await remote.checkProbe({ id: probe.id, paths: [skill.path] })
      if (checked.ok && !hasWarning(checked.value.findings[skill.path])) {
        const installed = await this.install(probe, [skill.path], false)
        if (!installed.ok) this.library.fail(installed.error.message)
        return
      }
    }
    this.reads++
    this.patch({ open: true, address, failure: null })
    this.show(probe)
  }

  private async createSkill(draft: SkillDraft): Promise<string | undefined> {
    const answer = await this.ctx.remote.capabilityLibrary.createSkill({ ...draft, ...this.destination() })
    if (!answer.ok) return answer.error.message
    await this.library.load()
    this.library.announce({ notice: { kind: 'created', count: 1, name: draft.name } })
    return undefined
  }

  private patch(patch: Partial<InstallState>): void {
    if (!this.disposed) this.store.set({ ...this.state(), ...patch })
  }
}
