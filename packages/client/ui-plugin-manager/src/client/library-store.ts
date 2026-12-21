/**
 * State and Host calls of the Skills and MCP servers library: the listing read through `capabilityLibrary.list`, the
 * writes and removals it sends, and the page's view choices, filter, and selection.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {
  CapabilityItemView, CapabilityKind, CapabilityLayer, CapabilityOverrideChoice, CapabilityRef,
  CapabilitySkillSelection, CapabilitySkillSwitchRequest, CapabilitySkillUpdate, CapabilitySkillTrashValue,
  ConfiguredMcpList, ProjectMcpDefinitionHash, ProjectMcpListValue, RemoteResult, SkillTrashId,
} from '@deepseek-ai/dsh-api-remotes/client'
import type { ServerDraft } from '@deepseek-ai/dsh-mcp-manager/server-form'
import type { WorkspaceId, WorkspaceSource } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { itemKey, sameTarget, type LibraryItemKey, type LibraryView } from './library-model.ts'

/** Days of call counts each row shows. */
const CALL_COUNT_DAYS = 7

/** 操作结果只记录主机确认写入的数量和未写入项。 */
interface SkillReport {
  readonly changed: number
  readonly skipped: readonly {
    readonly name: string
    readonly reason: 'missing' | 'conflict' | 'unchanged' | 'not-removable' | 'failed' | 'local-changes' | 'not-updatable' | 'up-to-date'
    readonly message?: string
  }[]
}

/** The listing and the outcome of the latest write. */
export interface LibraryState {
  readonly status: 'idle' | 'loading' | 'ready' | 'error'
  /** Items of the latest successful listing, of both kinds. */
  readonly items: readonly CapabilityItemView[]
  /** The project the listing applied, when it named one. */
  readonly workspaceId: WorkspaceId | undefined
  /** The directory that holds that project's shared layer. */
  readonly projectRoot: string | undefined
  /** Whether a write or removal is in flight; controls that send one are disabled meanwhile. */
  readonly busy: boolean
  /** The Host's message for the latest refused read or write; null once another one starts. */
  readonly failure: string | null
  /** 当前项目下最近一次技能操作的结果。 */
  readonly report: SkillReport | undefined
  /** 回收记录读取失败时，其他资源仍可浏览。 */
  readonly trash: RemoteResult<CapabilitySkillTrashValue> | undefined
  /** The MCP manager's configured servers of the latest successful read; undefined before one. */
  readonly configured: ConfiguredMcpList | undefined
  /** The listed project's `.dsh/mcp.json` servers; undefined without a project or before a read. */
  readonly projectMcp: ProjectMcpListValue | undefined
  /** The Host's message when the listed project's MCP servers cannot be read; null otherwise. */
  readonly projectMcpFailure: string | null
  /** The latest update state of each checked Skill cloned from git, by name. */
  readonly updates: Readonly<Record<string, CapabilitySkillUpdate>>
  /** Whether an update check runs. */
  readonly checkingUpdates: boolean
}

/** View choices kept across visits: the listing mode, project, layer, and group names and folds. */
export interface LibraryPreferences {
  readonly view: LibraryView
  /** The project whose overrides rows show and project actions write; null lists without a project. */
  readonly workspaceId: WorkspaceId | null
  readonly layer: CapabilityLayer
  readonly applyNow: boolean
  /** User names of origin groups by group id. */
  readonly groupNames: Readonly<Record<string, string>>
  /** Folded group ids, prefixed by kind (`skill|<id>`). */
  readonly collapsed: readonly string[]
}

/** Per-visit page state: the filter text and selection of each kind. */
export interface LibrarySelection {
  readonly filter: Readonly<Record<CapabilityKind, string>>
  readonly selecting: Readonly<Record<CapabilityKind, boolean>>
  readonly selected: readonly LibraryItemKey[]
}

/** The face the library detail view injects. */
export interface LibraryFace {
  /** Bound by the renderer as `useLibrary`, `usePreferences`, `useSelection`, and `useWorkspaces`. */
  hooks: {
    library: SnapshotStore<LibraryState>
    preferences: SnapshotStore<LibraryPreferences>
    selection: SnapshotStore<LibrarySelection>
    workspaces: WorkspaceSource
  }
  /** Read the listing unless one was read. */
  ensure: () => void
  /** Read the listing again. */
  reload: () => void
  /** Change the listing mode. */
  setView: (view: LibraryView) => void
  /** Choose the project whose overrides apply, then read the listing for it. */
  setProject: (workspaceId: WorkspaceId | null) => void
  /** Choose where project writes are stored. */
  setLayer: (layer: CapabilityLayer) => void
  /** Choose whether writes also change open Sessions now. */
  setApplyNow: (applyNow: boolean) => void
  /** Rename an origin group; an empty name restores the default. */
  renameGroup: (groupId: string, name: string) => void
  /** Fold or unfold a group of one kind. */
  toggleGroup: (kind: CapabilityKind, groupId: string) => void
  /** 一次更新指定分组的折叠状态，保留其余分组。 */
  setGroupsCollapsed: (kind: CapabilityKind, groupIds: readonly string[], collapsed: boolean) => void
  /** Change the filter text of one kind. */
  setFilter: (kind: CapabilityKind, filter: string) => void
  /** Enter or leave select mode for one kind; leaving clears that kind's selection. */
  setSelecting: (kind: CapabilityKind, selecting: boolean) => void
  /** Replace the selection of one kind, keeping the other kind's. */
  setSelected: (kind: CapabilityKind, selected: readonly LibraryItemKey[]) => void
  /** Set the library-wide switch of items. */
  setGlobal: (items: readonly CapabilityRef[], enabled: boolean) => void
  /** Write an override choice for items in the chosen project and layer. */
  setOverride: (items: readonly CapabilityRef[], value: CapabilityOverrideChoice) => void
  /** 仅将可独立移动的技能移入回收站。 */
  removeSkills: (names: readonly string[]) => void
  /** 将一条回收记录还原到原目录。 */
  restoreSkill: (id: SkillTrashId) => void
  /** Dismiss the latest failure notice. */
  dismissFailure: () => void
  /**
   * Add or replace one configured MCP server from the server form.
   * @returns whether the Host saved it; a refusal is published as the failure notice.
   */
  saveServer: (draft: ServerDraft, mode: 'add' | 'edit') => Promise<boolean>
  /** Delete one configured MCP server the user's Settings add. */
  removeServer: (name: string) => void
  /** Trust project MCP servers at the digests the user reviewed. */
  trustProjectServers: (servers: readonly { readonly name: string; readonly hash: ProjectMcpDefinitionHash }[]) => void
  /** Withdraw trust from project MCP servers. */
  revokeProjectServers: (names: readonly string[]) => void
  /** Copy every importable server of the project's `.mcp.json` into its `.dsh/mcp.json`. */
  importProjectServers: () => void
  /** 检查指定技能；省略名称时检查所有用户技能。 */
  checkUpdates: (names?: readonly string[]) => void
  /** 只提交经检查有更新的技能。 */
  updateSkills: (names: readonly string[]) => void
}

/**
 * Create the persisted view preferences store.
 * @param persistName - storage name under which the preferences survive reloads; omitted keeps them in memory.
 * @returns the preferences store.
 */
export function createLibraryPreferences(persistName?: string): SnapshotStore<LibraryPreferences> {
  const initial: LibraryPreferences = { view: 'source', workspaceId: null, layer: 'private', applyNow: false, groupNames: {}, collapsed: [] }
  return createSnapshotStore<LibraryPreferences>(initial, persistName === undefined ? undefined : { persist: { name: persistName } })
}

/**
 * Reads the library through the `capabilityLibrary` Remote, where only the latest read publishes, and sends each
 * write followed by a fresh read.
 */
export class LibraryController {
  /** Listing published to the detail view. */
  readonly store: SnapshotStore<LibraryState> = createSnapshotStore<LibraryState>({
    status: 'idle', items: [], workspaceId: undefined, projectRoot: undefined, busy: false, failure: null, report: undefined, trash: undefined,
    configured: undefined, projectMcp: undefined, projectMcpFailure: null, updates: {}, checkingUpdates: false,
  })

  /** Filter and selection of the current visit. */
  readonly selection: SnapshotStore<LibrarySelection> = createSnapshotStore<LibrarySelection>({
    filter: { skill: '', mcp: '' }, selecting: { skill: false, mcp: false }, selected: [],
  })

  private read = 0
  private project = 0
  private disposed = false

  /**
   * @param ctx - the plugin context whose `remote.capabilityLibrary` namespace answers.
   * @param preferences - the view preferences store.
   */
  constructor(private readonly ctx: ClientContext, readonly preferences: SnapshotStore<LibraryPreferences>) {}

  /** Stop publishing late settlements. */
  dispose(): void {
    this.disposed = true
  }

  /**
   * Build the detail view's injected face.
   * @param workspaces - the Workspace list the project choice reads.
   * @returns state sources and actions.
   */
  face(workspaces: WorkspaceSource): LibraryFace {
    const prefs = (patch: Partial<LibraryPreferences>): void => { this.preferences.set({ ...this.preferences.getSnapshot(), ...patch }) }
    const selection = (patch: Partial<LibrarySelection>): void => { this.selection.set({ ...this.selection.getSnapshot(), ...patch }) }
    return {
      hooks: { library: this.store, preferences: this.preferences, selection: this.selection, workspaces },
      ensure: () => { if (this.store.getSnapshot().status === 'idle') void this.load() },
      reload: () => { this.patch({ failure: null }); void this.load() },
      setView: (view) => { prefs({ view }) },
      setProject: (workspaceId) => { void this.changeProject(workspaceId) },
      setLayer: (layer) => { prefs({ layer }) },
      setApplyNow: (applyNow) => { prefs({ applyNow }) },
      renameGroup: (groupId, name) => {
        const { [groupId]: _previous, ...rest } = this.preferences.getSnapshot().groupNames
        const trimmed = name.trim()
        prefs({ groupNames: trimmed === '' ? rest : { ...rest, [groupId]: trimmed } })
      },
      toggleGroup: (kind, groupId) => {
        const id = `${kind}|${groupId}`
        const collapsed = this.preferences.getSnapshot().collapsed
        prefs({ collapsed: collapsed.includes(id) ? collapsed.filter(entry => entry !== id) : [...collapsed, id] })
      },
      setGroupsCollapsed: (kind, groupIds, fold) => {
        const collapsed = new Set(this.preferences.getSnapshot().collapsed)
        const size = collapsed.size
        for (const groupId of groupIds) {
          const id = `${kind}|${groupId}`
          if (fold) collapsed.add(id)
          else collapsed.delete(id)
        }
        if (collapsed.size !== size) prefs({ collapsed: [...collapsed] })
      },
      setFilter: (kind, filter) => { selection({ filter: { ...this.selection.getSnapshot().filter, [kind]: filter } }) },
      setSelecting: (kind, selecting) => {
        const current = this.selection.getSnapshot()
        selection({
          selecting: { ...current.selecting, [kind]: selecting },
          ...selecting ? {} : { selected: current.selected.filter(key => !key.startsWith(`${kind}:`)) },
        })
      },
      setSelected: (kind, selected) => {
        const others = this.selection.getSnapshot().selected.filter(key => !key.startsWith(`${kind}:`))
        selection({ selected: [...others, ...selected.filter(key => key.startsWith(`${kind}:`))] })
      },
      setGlobal: (items, enabled) => {
        if (items.every(item => item.kind === 'skill')) {
          this.switchSkills(items, { layer: 'global', enabled })
          return
        }
        const { applyNow } = this.preferences.getSnapshot()
        void this.write(() => this.ctx.remote.capabilityLibrary.setGlobalEnabled({ items, enabled, applyNow }))
      },
      setOverride: (items, value) => {
        const { workspaceId, layer, applyNow } = this.preferences.getSnapshot()
        if (workspaceId === null) return
        if (items.every(item => item.kind === 'skill')) {
          this.switchSkills(items, { layer, value })
          return
        }
        void this.write(() => this.ctx.remote.capabilityLibrary.setProjectOverride({ workspaceId, items, value, layer, applyNow }))
      },
      removeSkills: (names) => {
        void this.write(() => this.ctx.remote.capabilityLibrary.removeSkills({ ...this.skillScope(names), names }), (result) => {
          const removed = new Set(result.removed.map(name => itemKey({ kind: 'skill', name })))
          selection({ selected: this.selection.getSnapshot().selected.filter(key => !removed.has(key)) })
          this.patch({ report: { changed: result.removed.length, skipped: result.failures } })
        })
      },
      restoreSkill: (id) => {
        const { trash, workspaceId } = this.store.getSnapshot()
        const record = trash?.ok === true ? trash.value.skills.find(skill => skill.id === id) : undefined
        if (!record) return
        const request = { ids: [id], ...workspaceId === undefined ? {} : { workspaceId } }
        void this.write(() => this.ctx.remote.capabilityLibrary.restoreSkills(request), (result) => {
          const skipped = result.failures.map(({ reason }) => ({ name: record.name, reason }))
          this.patch({ report: { changed: result.restored.length, skipped } })
        })
      },
      dismissFailure: () => { this.patch({ failure: null, report: undefined }) },
      saveServer: async (draft, mode) => {
        const configured = this.store.getSnapshot().configured
        if (configured?.available !== true) return false
        let saved = false
        await this.write(async () => {
          const answer = await this.ctx.remote.capabilityLibrary.saveMcpServer({ draft, revision: configured.revision, mode })
          saved = answer.ok
          return answer
        })
        return saved
      },
      removeServer: (name) => {
        const configured = this.store.getSnapshot().configured
        if (configured?.available !== true) return
        void this.write(() => this.ctx.remote.capabilityLibrary.removeMcpServer({ name, revision: configured.revision }))
      },
      trustProjectServers: (servers) => {
        const workspaceId = this.store.getSnapshot().workspaceId
        if (workspaceId === undefined) return
        void this.write(() => this.ctx.remote.capabilityLibrary.trustProjectMcp({ workspaceId, servers }))
      },
      revokeProjectServers: (names) => {
        const workspaceId = this.store.getSnapshot().workspaceId
        if (workspaceId === undefined) return
        void this.write(() => this.ctx.remote.capabilityLibrary.revokeProjectMcp({ workspaceId, names }))
      },
      checkUpdates: (names) => { void this.checkUpdates(names) },
      updateSkills: (names) => {
        const checked = this.store.getSnapshot().updates
        const available = names.filter(name => checked[name]?.state === 'update-available')
        if (available.length === 0) return
        const request = { ...this.skillScope(available), names: available }
        void this.write(() => this.ctx.remote.capabilityLibrary.updateSkills(request), (result) => {
          const updates = { ...this.store.getSnapshot().updates }
          for (const updated of result.updated) updates[updated] = { name: updated, state: 'up-to-date' }
          for (const failure of result.failures) {
            if (failure.state === 'missing') Reflect.deleteProperty(updates, failure.name)
            else updates[failure.name] = failure
          }
          const skipped = result.failures.map(failure => ({
            name: failure.name, reason: failure.state,
            ...failure.state === 'failed' ? { message: failure.message } : {},
          }))
          this.patch({ updates, report: { changed: result.updated.length, skipped } })
        })
      },
      importProjectServers: () => {
        const workspaceId = this.store.getSnapshot().workspaceId
        if (workspaceId === undefined) return
        void this.write(async () => {
          const answer = await this.ctx.remote.capabilityLibrary.importProjectMcp({ workspaceId })
          return answer.ok ? { ok: true, value: undefined } : answer
        })
      },
    }
  }

  private async changeProject(workspaceId: WorkspaceId | null): Promise<void> {
    this.project++
    this.selection.set({ ...this.selection.getSnapshot(), selected: [], selecting: { skill: false, mcp: false } })
    this.patch({ status: 'loading', items: [], workspaceId: undefined, projectRoot: undefined, projectMcp: undefined,
      projectMcpFailure: null, updates: {}, checkingUpdates: false, report: undefined, failure: null, busy: false, trash: undefined })
    this.preferences.set({ ...this.preferences.getSnapshot(), workspaceId })
    await this.load()
  }

  private async load(): Promise<void> {
    const read = ++this.read
    if (this.store.getSnapshot().checkingUpdates) this.patch({ checkingUpdates: false })
    // A ready list stays visible while a later read runs.
    if (this.store.getSnapshot().status !== 'ready') this.patch({ status: 'loading' })
    const workspaceId = this.preferences.getSnapshot().workspaceId
    const remote = this.ctx.remote.capabilityLibrary
    const scope = workspaceId === null ? {} : { workspaceId }
    const [answer, configured, project, trash] = await Promise.all([
      remote.list({ ...scope, days: CALL_COUNT_DAYS }),
      remote.configuredMcp(),
      workspaceId === null ? undefined : remote.projectMcp({ workspaceId }),
      remote.listSkillTrash(scope),
    ])
    if (this.disposed || read !== this.read) return
    this.patch({
      configured: configured.ok ? configured.value : undefined,
      trash,
      projectMcp: project?.ok === true ? project.value : undefined,
      projectMcpFailure: project === undefined || project.ok ? null : project.error.message,
    })
    if (!answer.ok) {
      // A remembered project that no longer exists lists without a project instead of failing every visit.
      if (answer.error.code === 'capability-library/unknown-workspace' && workspaceId !== null) {
        await this.changeProject(null)
        return
      }
      this.patch({ status: this.store.getSnapshot().status === 'ready' ? 'ready' : 'error', failure: answer.error.message })
      return
    }
    const { items, updates } = this.store.getSnapshot()
    const next = new Map(answer.value.items.map(item => [itemKey(item), item]))
    const changed = items.filter(item => !sameTarget(item, next.get(itemKey(item))))
    if (changed.length > 0) {
      const stale = new Set(changed.map(itemKey))
      const selection = this.selection.getSnapshot()
      this.selection.set({ ...selection, selected: selection.selected.filter(key => !stale.has(key)) })
      this.patch({ updates: Object.fromEntries(Object.entries(updates).filter(([name]) => !stale.has(`skill:${name}`))) })
    }
    this.patch({ status: 'ready', items: answer.value.items, workspaceId: answer.value.workspaceId, projectRoot: answer.value.projectRoot })
  }

  private async write<T>(send: () => Promise<RemoteResult<T>>, publish?: (result: T) => void): Promise<void> {
    const project = this.project
    this.patch({ busy: true, failure: null, report: undefined })
    const answer = await send()
    if (this.disposed || project !== this.project) return
    if (answer.ok) publish?.(answer.value)
    else this.patch({ failure: answer.error.message })
    await this.load()
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- 等待刷新时可能切换项目或销毁控制器。
    if (!this.disposed && project === this.project) this.patch({ busy: false })
  }

  private skillScope(names?: readonly string[]): CapabilitySkillSelection {
    const { items, workspaceId } = this.store.getSnapshot()
    const selected = names === undefined ? undefined : new Set(names)
    const directories = Object.fromEntries(items.flatMap((item) => {
      if (item.skill?.directory === undefined || (selected && !selected.has(item.name))) return []
      return [[item.name, item.skill.directory]]
    }))
    return { directories, ...workspaceId === undefined ? {} : { workspaceId } }
  }

  private switchSkills(items: readonly CapabilityRef[], change: CapabilitySkillSwitchRequest['change']): void {
    const names = items.map(item => item.name)
    const { applyNow } = this.preferences.getSnapshot()
    const request = { ...this.skillScope(names), names, applyNow, change }
    void this.write(() => this.ctx.remote.capabilityLibrary.setSkillSwitch(request), (result) => {
      this.patch({ report: { changed: result.changed.length, skipped: result.skipped } })
    })
  }

  private async checkUpdates(names?: readonly string[]): Promise<void> {
    const read = this.read
    const { items } = this.store.getSnapshot()
    this.patch({ checkingUpdates: true, failure: null, report: undefined })
    const answer = await this.ctx.remote.capabilityLibrary.checkSkillUpdates({ ...this.skillScope(names), ...names ? { names } : {} })
    if (this.disposed || read !== this.read) return
    if (items !== this.store.getSnapshot().items) {
      this.patch({ checkingUpdates: false })
      return
    }
    const previous = names === undefined ? {} : this.store.getSnapshot().updates
    this.patch(answer.ok
      ? { checkingUpdates: false, updates: { ...previous, ...Object.fromEntries(answer.value.skills.map(skill => [skill.name, skill])) } }
      : { checkingUpdates: false, failure: answer.error.message })
  }

  private patch(patch: Partial<LibraryState>): void {
    this.store.set({ ...this.store.getSnapshot(), ...patch })
  }
}
