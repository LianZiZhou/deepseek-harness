/**
 * State and Host calls of the Skills and MCP servers library: the listing read through `capabilityLibrary.list`, the
 * writes and removals it sends, and the page's view choices, filter, and selection.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {
  CapabilityItemView, CapabilityKind, CapabilityLayer, CapabilityOverrideChoice, CapabilityRef,
  CapabilityRemoveFailure, CapabilitySkillUpdate, ConfiguredMcpList, ProjectMcpDefinitionHash, ProjectMcpListValue, RemoteResult,
} from '@deepseek-ai/dsh-api-remotes/client'
import type { ServerDraft } from '@deepseek-ai/dsh-mcp-manager/server-form'
import type { WorkspaceId, WorkspaceSource } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { itemKey, type LibraryItemKey, type LibraryView } from './library-model.ts'

/** Days of call counts each row shows. */
const CALL_COUNT_DAYS = 7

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
  /** Skills the latest removal left in place; empty once another one starts. */
  readonly removeFailures: readonly CapabilityRemoveFailure[]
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
  /** Delete removable Skills from disk, then drop them from the selection. */
  removeSkills: (names: readonly string[]) => void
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
  /** Check every user-installed Skill cloned from git against its upstream branch. */
  checkUpdates: () => void
  /** Fast-forward one Skill to its upstream branch, then list again. */
  updateSkill: (name: string) => void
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
    status: 'idle', items: [], workspaceId: undefined, projectRoot: undefined, busy: false, failure: null, removeFailures: [],
    configured: undefined, projectMcp: undefined, projectMcpFailure: null, updates: {}, checkingUpdates: false,
  })

  /** Filter and selection of the current visit. */
  readonly selection: SnapshotStore<LibrarySelection> = createSnapshotStore<LibrarySelection>({
    filter: { skill: '', mcp: '' }, selecting: { skill: false, mcp: false }, selected: [],
  })

  private read = 0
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
      reload: () => { void this.load() },
      setView: (view) => { prefs({ view }) },
      setProject: (workspaceId) => {
        prefs({ workspaceId })
        void this.load()
      },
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
        const { applyNow } = this.preferences.getSnapshot()
        void this.write(() => this.ctx.remote.capabilityLibrary.setGlobalEnabled({ items, enabled, applyNow }))
      },
      setOverride: (items, value) => {
        const { workspaceId, layer, applyNow } = this.preferences.getSnapshot()
        if (workspaceId === null) return
        void this.write(() => this.ctx.remote.capabilityLibrary.setProjectOverride({ workspaceId, items, value, layer, applyNow }))
      },
      removeSkills: (names) => { void this.remove(names) },
      dismissFailure: () => { this.patch({ failure: null, removeFailures: [] }) },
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
      checkUpdates: () => { void this.checkUpdates() },
      updateSkill: (name) => {
        void this.write(async () => {
          const answer = await this.ctx.remote.capabilityLibrary.updateSkills({ names: [name] })
          if (!answer.ok) return answer
          const updates = { ...this.store.getSnapshot().updates }
          for (const updated of answer.value.updated) updates[updated] = { name: updated, state: 'up-to-date' }
          for (const failure of answer.value.failures) {
            if (failure.state === 'missing') Reflect.deleteProperty(updates, failure.name)
            else updates[failure.name] = failure
          }
          this.patch({ updates })
          return { ok: true, value: undefined }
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

  private async load(): Promise<void> {
    const read = ++this.read
    // A ready list stays visible while a later read runs.
    if (this.store.getSnapshot().status !== 'ready') this.patch({ status: 'loading' })
    const workspaceId = this.preferences.getSnapshot().workspaceId
    const remote = this.ctx.remote.capabilityLibrary
    const [answer, configured, project] = await Promise.all([
      remote.list({ ...workspaceId === null ? {} : { workspaceId }, days: CALL_COUNT_DAYS }),
      remote.configuredMcp(),
      workspaceId === null ? undefined : remote.projectMcp({ workspaceId }),
    ])
    if (this.disposed || read !== this.read) return
    this.patch({
      ...configured.ok ? { configured: configured.value } : {},
      projectMcp: project?.ok === true ? project.value : undefined,
      projectMcpFailure: project === undefined || project.ok ? null : project.error.message,
    })
    if (!answer.ok) {
      // A remembered project that no longer exists lists without a project instead of failing every visit.
      if (answer.error.code === 'capability-library/unknown-workspace' && workspaceId !== null) {
        this.preferences.set({ ...this.preferences.getSnapshot(), workspaceId: null })
        await this.load()
        return
      }
      this.patch({ status: this.store.getSnapshot().status === 'ready' ? 'ready' : 'error', failure: answer.error.message })
      return
    }
    this.patch({ status: 'ready', items: answer.value.items, workspaceId: answer.value.workspaceId, projectRoot: answer.value.projectRoot })
  }

  private async write(send: () => Promise<RemoteResult<void>>): Promise<void> {
    this.patch({ busy: true, failure: null, removeFailures: [] })
    const answer = await send()
    if (this.disposed) return
    if (!answer.ok) this.patch({ failure: answer.error.message })
    await this.load()
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- dispose() can run during the await.
    if (this.disposed) return
    this.patch({ busy: false })
  }

  private async remove(names: readonly string[]): Promise<void> {
    this.patch({ busy: true, failure: null, removeFailures: [] })
    const workspaceId = this.preferences.getSnapshot().workspaceId
    const answer = await this.ctx.remote.capabilityLibrary.removeSkills({ names, ...workspaceId === null ? {} : { workspaceId } })
    if (this.disposed) return
    if (answer.ok) {
      const removed = new Set(answer.value.removed.map(name => itemKey({ kind: 'skill', name })))
      const current = this.selection.getSnapshot()
      this.selection.set({ ...current, selected: current.selected.filter(key => !removed.has(key)) })
      this.patch({ removeFailures: answer.value.failures })
    } else {
      this.patch({ failure: answer.error.message })
    }
    await this.load()
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- dispose() can run during the await.
    if (this.disposed) return
    this.patch({ busy: false })
  }

  private async checkUpdates(): Promise<void> {
    this.patch({ checkingUpdates: true, failure: null })
    const answer = await this.ctx.remote.capabilityLibrary.checkSkillUpdates({})
    if (this.disposed) return
    this.patch(answer.ok
      ? { checkingUpdates: false, updates: Object.fromEntries(answer.value.skills.map(skill => [skill.name, skill])) }
      : { checkingUpdates: false, failure: answer.error.message })
  }

  private patch(patch: Partial<LibraryState>): void {
    this.store.set({ ...this.store.getSnapshot(), ...patch })
  }
}
