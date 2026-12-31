/**
 * State and Host calls of the Skills and MCP servers library: the listing read through `capabilityLibrary.list` with
 * its call counts, the writes and removals it sends with their reversals, server status and tools, and the page's view
 * choices, filter, and selection.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {
  CapabilityItemView, CapabilityKind, CapabilityLayer, CapabilitySkillSelection, CapabilitySkillSwitchRequest,
  CapabilitySkillUpdate, CapabilitySkillTrashValue, CapabilityUsageValue, ConfiguredMcpList, McpConfigValue, McpManagedServerView,
  McpToolView, ProjectMcpDefinitionHash, ProjectMcpListValue, RemoteResult, SkillInstallFolder, SkillRepositoryAdditions, SkillTrashId,
} from '@deepseek-ai/dsh-api-remotes/client'
import type { ServerDraft } from '@deepseek-ai/dsh-mcp-manager/server-form'
import type { WorkspaceId, WorkspaceSource } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { serverConfigText } from './library-mcp-config.ts'
import {
  itemKey, itemSwitch, overrideFor, sameTarget, type LibraryItemKey, type LibrarySort, type ProjectGroup, type ProjectScope,
  type UsageWindow,
} from './library-model.ts'

/** Connection tests that run at once. */
const TEST_CONCURRENCY = 4

/** 操作结果只记录主机确认写入的数量和未写入项。 */
export interface LibraryReport {
  readonly changed: number
  readonly skipped: readonly {
    readonly name: string
    readonly reason:
      | 'missing' | 'conflict' | 'unchanged' | 'not-removable' | 'failed' | 'local-changes' | 'not-updatable' | 'up-to-date'
      | 'edited' | 'removed' | 'exists' | 'occupied' | 'invalid' | 'too-large' | 'group'
    readonly message?: string
  }[]
}

/** The finished operation a toast names. */
export interface LibraryNotice {
  readonly id: number
  readonly kind:
    | 'on' | 'off' | 'inherited' | 'cleared' | 'removed' | 'restored' | 'updated' | 'installed' | 'created' | 'server-added'
    | 'servers-removed' | 'imported' | 'copied' | 'up-to-date' | 'updates-found'
  readonly count: number
  /** The item, when the operation changed only one. */
  readonly name?: string
  /** Whether {@link LibraryFace.undo} reverses the operation. */
  readonly undoable: boolean
}

/** The latest connection test of one server. */
export type ServerTest =
  | { readonly state: 'running' }
  | { readonly state: 'passed'; readonly tools: number }
  | { readonly state: 'failed'; readonly message: string }

/** The browser sign-in the page helps with. */
export interface ServerSignIn {
  readonly name: string
  /** The page to open; absent until the server names it. */
  readonly url?: string
  readonly failure?: string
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
  /** The workspace group that project belongs to. */
  readonly group: ProjectGroup
  /** Folders an installation can write to, the default one first. */
  readonly installTargets: readonly SkillInstallFolder[]
  /** Whether repository avatars and catalog icons may be loaded from their public hosts. */
  readonly remoteIcons: boolean
  /** Whether the Host updates installed Skills by itself. */
  readonly autoUpdate: boolean
  /** Recorded calls; undefined before a read or when it failed. */
  readonly usage: CapabilityUsageValue | undefined
  /** Whether a write or removal is in flight. */
  readonly busy: boolean
  /** The Host's message for the latest refused read or write; null once another one starts. */
  readonly failure: string | null
  /** Items the latest operation left unchanged, with the reasons. */
  readonly report: LibraryReport | undefined
  /** The latest finished operation, until its toast ends. */
  readonly notice: LibraryNotice | null
  /** 回收记录读取失败时，其他资源仍可浏览。 */
  readonly trash: RemoteResult<CapabilitySkillTrashValue> | undefined
  /** The MCP manager's configured servers of the latest successful read; undefined before one. */
  readonly configured: ConfiguredMcpList | undefined
  /** The listed project's `.dsh/mcp.json` servers; undefined without a project or before a read. */
  readonly projectMcp: ProjectMcpListValue | undefined
  /** The Host's message when the listed project's MCP servers cannot be read; null otherwise. */
  readonly projectMcpFailure: string | null
  /** The latest update state of each checked Skill, by name. */
  readonly updates: Readonly<Record<string, CapabilitySkillUpdate>>
  /** Skills that repositories of installed Skills added, as the latest check found them. */
  readonly added: readonly SkillRepositoryAdditions[]
  /** Whether an update check runs. */
  readonly checkingUpdates: boolean
  /** Live status by server name; empty while no MCP manager answers. */
  readonly servers: Readonly<Record<string, McpManagedServerView>>
  /** Whether the MCP manager can test connections. */
  readonly testable: boolean
  readonly tests: Readonly<Record<string, ServerTest>>
  /** Tools of the servers whose tool list was opened. */
  readonly tools: Readonly<Record<string, readonly McpToolView[]>>
  readonly signIn: ServerSignIn | null
}

/** View choices kept across visits. */
export interface LibraryPreferences {
  readonly sort: Readonly<Record<CapabilityKind, LibrarySort>>
  /** Period whose calls rows show. */
  readonly window: UsageWindow
  /** The project whose switches rows show; null shows the switches of all projects. */
  readonly workspaceId: WorkspaceId | null
  readonly layer: CapabilityLayer
  readonly applyNow: boolean
  /** User names of origin groups by group id. */
  readonly groupNames: Readonly<Record<string, string>>
  /** Groups the user folded (`true`) or unfolded (`false`), by `<kind>|<group id>`. */
  readonly folds: Readonly<Record<string, boolean>>
  /** Suggestions the user put aside. */
  readonly dismissed: readonly string[]
}

/** Parts of one kind's page: the listed items, what other agents hold, and the public catalog. */
export type LibraryPart = 'library' | 'agents' | 'discover'

/** Per-visit page state: the open part, the filter text, and the selection of each kind. */
export interface LibrarySelection {
  readonly part: Readonly<Record<CapabilityKind, LibraryPart>>
  readonly filter: Readonly<Record<CapabilityKind, string>>
  readonly selecting: Readonly<Record<CapabilityKind, boolean>>
  readonly selected: readonly LibraryItemKey[]
}

/** The face the library page injects for its own items. */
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
  /** Change how one kind is arranged. */
  setSort: (kind: CapabilityKind, sort: LibrarySort) => void
  /** Change the period of the call counts. */
  setWindow: (window: UsageWindow) => void
  /** Choose the project whose switches apply, then read the listing for it. */
  setProject: (workspaceId: WorkspaceId | null) => void
  /** Choose where project writes are stored. */
  setLayer: (layer: CapabilityLayer) => void
  /** Choose whether writes also change open Sessions now. */
  setApplyNow: (applyNow: boolean) => void
  /** Rename an origin group; an empty name restores the default. */
  renameGroup: (groupId: string, name: string) => void
  /** Fold or unfold groups of one kind, keeping the others. */
  foldGroups: (kind: CapabilityKind, groupIds: readonly string[], folded: boolean) => void
  /** Put a suggestion aside for good. */
  dismissSuggestion: (id: string) => void
  /** Open one part of a kind's page. */
  setPart: (kind: CapabilityKind, part: LibraryPart) => void
  /** Change the filter text of one kind. */
  setFilter: (kind: CapabilityKind, filter: string) => void
  /** Enter or leave select mode for one kind; leaving clears that kind's selection. */
  setSelecting: (kind: CapabilityKind, selecting: boolean) => void
  /** Replace the selection of one kind, keeping the other kind's. */
  setSelected: (kind: CapabilityKind, selected: readonly LibraryItemKey[]) => void
  /**
   * Switch items on or off: for all projects, or in the chosen project layer. A change of several items can be undone.
   */
  switchItems: (items: readonly CapabilityItemView[], enabled: boolean) => void
  /** Remove the overrides of items from the chosen project layer. */
  inheritItems: (items: readonly CapabilityItemView[]) => void
  /** 仅将可独立移动的技能移入回收站。 */
  removeSkills: (names: readonly string[]) => void
  /** 将一条回收记录还原到原目录。 */
  restoreSkill: (id: SkillTrashId) => void
  /** Reverse the operation the latest notice names. */
  undo: () => void
  /** Drop the latest notice. */
  dismissNotice: () => void
  /** Dismiss the latest failure and the items left unchanged. */
  dismissFailure: () => void
  /**
   * Add or replace one configured MCP server from the server form.
   * @returns whether the Host saved it; a refusal is published as the failure notice.
   */
  saveServer: (draft: ServerDraft, mode: 'add' | 'edit') => Promise<boolean>
  /**
   * Read the MCP servers a pasted text defines.
   * @returns the servers with their form drafts, or the refusal of a text that defines none.
   */
  readServerConfig: (text: string) => Promise<RemoteResult<McpConfigValue>>
  /**
   * Configure servers of a pasted text that need no further value.
   * @returns whether all of them were added.
   */
  importServers: (text: string, names: readonly string[]) => Promise<boolean>
  /** Put the configuration of servers on the clipboard, with variables in place of stored secrets. */
  copyServers: (names: readonly string[]) => void
  /** Delete configured MCP servers the user's Settings add. */
  removeServers: (names: readonly string[]) => void
  /** Connect to servers once and report what they answer; running instances stay as they are. */
  testServers: (names: readonly string[]) => void
  /** Read the tools of one server. */
  loadTools: (server: string) => void
  /** Switch tools of one server for new Sessions. */
  setTools: (server: string, tools: readonly string[], enabled: boolean) => void
  /** Start the browser sign-in of one server. */
  startSignIn: (name: string) => void
  /** Close the sign-in dialog; a sign-in the browser finishes still counts. */
  closeSignIn: () => void
  /** Set the image of an item, or restore the default with `null`. */
  setIcon: (item: CapabilityItemView, image: string | null) => void
  /** Trust project MCP servers at the digests the user reviewed. */
  trustProjectServers: (servers: readonly { readonly name: string; readonly hash: ProjectMcpDefinitionHash }[]) => void
  /** Withdraw trust from project MCP servers. */
  revokeProjectServers: (names: readonly string[]) => void
  /** Copy every importable server of the project's `.mcp.json` into its `.dsh/mcp.json`. */
  importProjectServers: () => void
  /** 检查指定技能；省略名称时检查所有用户技能。 */
  checkUpdates: (names?: readonly string[]) => void
  /** 只提交经检查有更新的技能；`replaceEdited` 同时替换用户改过的副本。 */
  updateSkills: (names: readonly string[], replaceEdited?: boolean) => void
  /** Let the Host update installed Skills by itself, or stop it. */
  setAutoUpdate: (enabled: boolean) => void
}

/**
 * Create the persisted view preferences store.
 * @param persistName - storage name under which the preferences survive reloads; omitted keeps them in memory.
 * @returns the preferences store.
 */
export function createLibraryPreferences(persistName?: string): SnapshotStore<LibraryPreferences> {
  const initial: LibraryPreferences = {
    sort: { skill: 'source', mcp: 'name' }, window: 'week', workspaceId: null, layer: 'private', applyNow: false,
    groupNames: {}, folds: {}, dismissed: [],
  }
  const store = createSnapshotStore<LibraryPreferences>(initial, persistName === undefined ? undefined : { persist: { name: persistName } })
  // Preferences an earlier version stored lack the fields added since.
  store.set({ ...initial, ...store.getSnapshot() })
  return store
}

const INITIAL: LibraryState = {
  status: 'idle', items: [], workspaceId: undefined, projectRoot: undefined, group: undefined, installTargets: [], remoteIcons: false, autoUpdate: false,
  usage: undefined, busy: false, failure: null, report: undefined, notice: null, trash: undefined, configured: undefined,
  projectMcp: undefined, projectMcpFailure: null, updates: {}, added: [], checkingUpdates: false, servers: {}, testable: false,
  tests: {}, tools: {}, signIn: null,
}

type SwitchChange = CapabilitySkillSwitchRequest['change']

/** Items that take the same change. */
interface SwitchStep {
  readonly items: readonly CapabilityItemView[]
  readonly change: SwitchChange
}

/** What a finished operation tells the user, and how it is reversed. */
interface Outcome {
  readonly notice: Omit<LibraryNotice, 'id' | 'undoable'>
  readonly undo?: () => Promise<void>
}

/**
 * Reads the library through the `capabilityLibrary` Remote, where only the latest read publishes, and sends each
 * write followed by a fresh read. A switch shows its new state at once; the read that follows confirms or corrects it.
 */
export class LibraryController {
  /** Listing published to the page. */
  readonly store: SnapshotStore<LibraryState> = createSnapshotStore<LibraryState>(INITIAL)

  /** Filter and selection of the current visit. */
  readonly selection: SnapshotStore<LibrarySelection> = createSnapshotStore<LibrarySelection>({
    part: { skill: 'library', mcp: 'library' }, filter: { skill: '', mcp: '' }, selecting: { skill: false, mcp: false }, selected: [],
  })

  private reads = 0
  private project = 0
  private pending = 0
  private notices = 0
  private reversal: (() => Promise<void>) | undefined
  private disposed = false
  private manager: ClientContext | undefined

  /**
   * @param ctx - the plugin context whose `remote:capabilityLibrary` namespace answers.
   * @param preferences - the view preferences store.
   */
  constructor(private readonly ctx: ClientContext, readonly preferences: SnapshotStore<LibraryPreferences>) {}

  /** Stop publishing late settlements. */
  dispose(): void {
    this.disposed = true
  }

  /** Read a project's listing again after a switch, a group, or the order of the layers changed elsewhere. */
  followLayers(): void {
    if (this.state().status === 'ready' && this.pending === 0 && this.preferences.getSnapshot().workspaceId !== null) void this.load()
  }

  /**
   * Follow the MCP manager's server status while the Host has one.
   * @param scope - the context whose `remote:mcpManager` namespace answers.
   * @returns the effect that stops following.
   */
  followManager(scope: ClientContext): () => Promise<void> {
    this.manager = scope
    this.patch({ testable: true })
    const stream = scope.remote.$stream<McpManagedServerView[]>({
      name: 'MCP server status',
      open: signal => scope.remote.mcpManager.watch(signal),
      ended: () => /* plain-error: the stream reader reports this to its own reconnect. */ new Error('MCP server status stream ended'),
    })
    const following = this.observeServers(stream)
    return async () => {
      this.manager = undefined
      await stream.dispose()
      await following
      this.patch({ testable: false, servers: {} })
    }
  }

  private async observeServers(
    stream: AsyncIterable<{ readonly value: readonly McpManagedServerView[]; accept: () => void }>,
  ): Promise<void> {
    try {
      for await (const item of stream) {
        const previous = this.state().servers
        const servers = Object.fromEntries(item.value.map(server => [server.name, server]))
        item.accept()
        const signIn = this.state().signIn
        const signedIn = signIn !== null && servers[signIn.name]?.status.state === 'connected'
        this.patch({ servers, ...signedIn ? { signIn: null } : {} })
        for (const name of Object.keys(this.state().tools)) {
          if (previous[name]?.status.state !== servers[name]?.status.state) void this.loadTools(name)
        }
      }
    } catch (error) {
      // Rows fall back to the status the listing reports.
      this.ctx.logger.warn('MCP server status stream failed: %s', error)
    }
  }

  /**
   * Build the page's injected face.
   * @param workspaces - the Workspace list the project choice reads.
   * @returns state sources and actions.
   */
  face(workspaces: WorkspaceSource): LibraryFace {
    const prefs = (patch: Partial<LibraryPreferences>): void => { this.preferences.set({ ...this.preferences.getSnapshot(), ...patch }) }
    const remote = this.ctx.remote.capabilityLibrary
    return {
      hooks: { library: this.store, preferences: this.preferences, selection: this.selection, workspaces },
      ensure: () => { if (this.state().status === 'idle') void this.load() },
      reload: () => { this.patch({ failure: null }); void this.load() },
      setSort: (kind, sort) => { prefs({ sort: { ...this.preferences.getSnapshot().sort, [kind]: sort } }) },
      setWindow: (window) => { prefs({ window }) },
      setProject: (workspaceId) => { void this.changeProject(workspaceId) },
      setLayer: (layer) => { prefs({ layer }) },
      setApplyNow: (applyNow) => { prefs({ applyNow }) },
      renameGroup: (groupId, name) => {
        const { [groupId]: _previous, ...rest } = this.preferences.getSnapshot().groupNames
        const trimmed = name.trim()
        prefs({ groupNames: trimmed === '' ? rest : { ...rest, [groupId]: trimmed } })
      },
      foldGroups: (kind, groupIds, folded) => {
        const folds = this.preferences.getSnapshot().folds
        prefs({ folds: { ...folds, ...Object.fromEntries(groupIds.map(id => [`${kind}|${id}`, folded])) } })
      },
      dismissSuggestion: (id) => {
        const { dismissed } = this.preferences.getSnapshot()
        if (!dismissed.includes(id)) prefs({ dismissed: [...dismissed, id] })
      },
      setPart: (kind, part) => { this.select({ part: { ...this.selection.getSnapshot().part, [kind]: part } }) },
      setFilter: (kind, filter) => { this.select({ filter: { ...this.selection.getSnapshot().filter, [kind]: filter } }) },
      setSelecting: (kind, selecting) => {
        const current = this.selection.getSnapshot()
        this.select({
          selecting: { ...current.selecting, [kind]: selecting },
          ...selecting ? {} : { selected: current.selected.filter(key => !key.startsWith(`${kind}:`)) },
        })
      },
      setSelected: (kind, selected) => {
        const others = this.selection.getSnapshot().selected.filter(key => !key.startsWith(`${kind}:`))
        this.select({ selected: [...others, ...selected.filter(key => key.startsWith(`${kind}:`))] })
      },
      switchItems: (items, enabled) => { this.switchItems(items, enabled) },
      inheritItems: (items) => { this.inheritItems(items) },
      removeSkills: (names) => { void this.removeSkills(names) },
      restoreSkill: (id) => {
        const { trash } = this.state()
        const name = trash?.ok === true ? trash.value.skills.find(skill => skill.id === id)?.name : undefined
        if (name !== undefined) void this.restoreSkills([{ id, name }])
      },
      undo: () => {
        const undo = this.reversal
        this.reversal = undefined
        this.patch({ notice: null })
        void undo?.()
      },
      dismissNotice: () => {
        this.reversal = undefined
        this.patch({ notice: null })
      },
      dismissFailure: () => { this.patch({ failure: null, report: undefined }) },
      saveServer: (draft, mode) => this.saveServer(draft, mode),
      readServerConfig: text => remote.readMcpConfig({ text }),
      importServers: (text, names) => this.importServers(text, names),
      copyServers: (names) => { void this.copyServers(names) },
      removeServers: (names) => { void this.removeServers(names) },
      testServers: (names) => { void this.testServers(names) },
      loadTools: (server) => { void this.loadTools(server) },
      setTools: (server, tools, enabled) => { void this.setTools(server, tools, enabled) },
      startSignIn: (name) => { void this.startSignIn(name) },
      closeSignIn: () => { this.patch({ signIn: null }) },
      setIcon: ({ kind, name }, image) => { void this.write(() => remote.setItemIcon({ kind, name, image })) },
      trustProjectServers: (servers) => {
        const { workspaceId } = this.state()
        if (workspaceId !== undefined) void this.write(() => remote.trustProjectMcp({ workspaceId, servers }))
      },
      revokeProjectServers: (names) => {
        const { workspaceId } = this.state()
        if (workspaceId !== undefined) void this.write(() => remote.revokeProjectMcp({ workspaceId, names }))
      },
      importProjectServers: () => {
        const { workspaceId } = this.state()
        if (workspaceId !== undefined) void this.write(() => remote.importProjectMcp({ workspaceId }))
      },
      checkUpdates: (names) => { void this.checkUpdates(names) },
      updateSkills: (names, replaceEdited) => { void this.updateSkills(names, replaceEdited) },
      setAutoUpdate: (enabled) => {
        this.patch({ autoUpdate: enabled })
        void this.write(() => remote.setSkillAutoUpdate({ enabled }))
      },
    }
  }

  /**
   * Read the listing, the call counts, the configured and project servers, and the recycle folder again. Only the
   * latest read publishes, and a write still in flight reads them itself once it ends.
   */
  async load(): Promise<void> {
    const read = ++this.reads
    if (this.state().checkingUpdates) this.patch({ checkingUpdates: false })
    // A ready list stays visible while a later read runs.
    if (this.state().status !== 'ready') this.patch({ status: 'loading' })
    const workspaceId = this.preferences.getSnapshot().workspaceId
    const remote = this.ctx.remote.capabilityLibrary
    const scope = workspaceId === null ? {} : { workspaceId }
    const [answer, usage, configured, project, trash] = await Promise.all([
      remote.list(scope),
      remote.usage(),
      remote.configuredMcp(),
      workspaceId === null ? undefined : remote.projectMcp({ workspaceId }),
      remote.listSkillTrash(scope),
    ])
    if (this.disposed || read !== this.reads || this.pending > 0) return
    this.patch({
      configured: configured.ok ? configured.value : undefined,
      trash,
      ...usage.ok ? { usage: usage.value } : {},
      projectMcp: project?.ok === true ? project.value : undefined,
      projectMcpFailure: project === undefined || project.ok ? null : project.error.message,
    })
    if (!answer.ok) {
      // A remembered project that no longer exists lists without a project instead of failing every visit.
      if (answer.error.code === 'capability-library/unknown-workspace' && workspaceId !== null) {
        await this.changeProject(null)
        return
      }
      this.patch({ status: this.state().status === 'ready' ? 'ready' : 'error', failure: answer.error.message })
      return
    }
    const { items, updates } = this.state()
    const next = new Map(answer.value.items.map(item => [itemKey(item), item]))
    const changed = items.filter(item => !sameTarget(item, next.get(itemKey(item))))
    if (changed.length > 0) {
      const stale = new Set(changed.map(itemKey))
      this.select({ selected: this.selection.getSnapshot().selected.filter(key => !stale.has(key)) })
      this.patch({ updates: Object.fromEntries(Object.entries(updates).filter(([name]) => !stale.has(`skill:${name}`))) })
    }
    const { installTargets, remoteIcons, autoUpdate, projectRoot, group } = answer.value
    this.patch({
      status: 'ready', items: answer.value.items, workspaceId: answer.value.workspaceId, projectRoot, group, installTargets, remoteIcons,
      autoUpdate,
    })
  }

  /**
   * Send one write, then read the listing again.
   * @param send - the Remote call.
   * @param publish - uses the accepted answer before the read.
   * @returns the accepted answer, or `undefined` when the Host refused it or the project changed meanwhile.
   */
  async write<T>(send: () => Promise<RemoteResult<T>>, publish?: (result: T) => void): Promise<T | undefined> {
    const project = this.project
    this.pending += 1
    this.patch({ busy: true, failure: null, report: undefined })
    const answer = await send()
    if (this.disposed || project !== this.project) return undefined
    this.pending -= 1
    if (answer.ok) publish?.(answer.value)
    else this.patch({ failure: answer.error.message })
    // The last of several writes reads for all of them, so an earlier read cannot undo what a later write shows.
    if (this.pending > 0) return answer.ok ? answer.value : undefined
    await this.load()
    if (this.idle(project)) this.patch({ busy: false })
    return answer.ok ? answer.value : undefined
  }

  /** Run a write whose answer carries no value, and tell whether the Host accepted it. */
  private async writeAccepted(send: () => Promise<RemoteResult<unknown>>): Promise<boolean> {
    let accepted = false
    await this.write(send, () => { accepted = true })
    return accepted
  }

  /**
   * Show a finished operation.
   * @param outcome - what to say, and how to reverse it.
   */
  announce(outcome: Outcome): void {
    if (this.disposed) return
    this.reversal = outcome.undo
    this.patch({ notice: { ...outcome.notice, id: ++this.notices, undoable: outcome.undo !== undefined } })
  }

  /**
   * Show the Host's message of a refused call.
   * @param message - the message.
   */
  fail(message: string): void {
    this.patch({ failure: message })
  }

  /**
   * Show the items an operation left unchanged.
   * @param report - the counts and reasons.
   */
  reportSkipped(report: LibraryReport): void {
    this.patch({ report: report.skipped.length === 0 ? undefined : report })
  }

  /**
   * Move Skills into the recycle folder.
   * @param names - listed Skills.
   */
  async removeSkills(names: readonly string[]): Promise<void> {
    const remote = this.ctx.remote.capabilityLibrary
    await this.write(() => remote.removeSkills({ ...this.skillScope(names), names }), (result) => {
      const removed = new Set(result.removed.map(name => itemKey({ kind: 'skill', name })))
      this.select({ selected: this.selection.getSnapshot().selected.filter(key => !removed.has(key)) })
      this.reportSkipped({ changed: result.removed.length, skipped: result.failures })
    }).then((result) => {
      if (result === undefined || result.removed.length === 0) return
      const { trash } = this.state()
      const records = trash?.ok === true
        ? result.removed.flatMap(name => trash.value.skills.find(skill => skill.name === name) ?? [])
        : []
      this.announce({
        notice: this.counted('removed', result.removed),
        ...records.length === 0 ? {} : { undo: () => this.restoreSkills(records) },
      })
    })
  }

  private state(): LibraryState {
    return this.store.getSnapshot()
  }

  private idle(project: number): boolean {
    return !this.disposed && project === this.project && this.pending === 0
  }

  private select(patch: Partial<LibrarySelection>): void {
    this.selection.set({ ...this.selection.getSnapshot(), ...patch })
  }

  private counted(kind: LibraryNotice['kind'], names: readonly string[]): Outcome['notice'] {
    const [name] = names
    return { kind, count: names.length, ...names.length === 1 && name !== undefined ? { name } : {} }
  }

  /** The project layer switches write, or `undefined` for the library-wide switch. */
  private layer(): CapabilityLayer | undefined {
    const { workspaceId, layer } = this.preferences.getSnapshot()
    return workspaceId === null ? undefined : layer
  }

  private async changeProject(workspaceId: WorkspaceId | null): Promise<void> {
    this.project++
    // Writes for the project left behind no longer hold back reads.
    this.pending = 0
    this.reversal = undefined
    this.select({ selected: [], selecting: { skill: false, mcp: false } })
    this.patch({ status: 'loading', items: [], workspaceId: undefined, projectRoot: undefined, group: undefined, projectMcp: undefined,
      projectMcpFailure: null, updates: {}, added: [], checkingUpdates: false, report: undefined, notice: null, failure: null, busy: false,
      trash: undefined })
    this.preferences.set({ ...this.preferences.getSnapshot(), workspaceId })
    await this.load()
  }

  private switchItems(items: readonly CapabilityItemView[], enabled: boolean): void {
    const layer = this.layer()
    const scope: ProjectScope | undefined = layer === undefined ? undefined : { layer, group: this.state().group }
    const differing = items.filter(item => itemSwitch(item, scope).on !== enabled)
    // A project override below the group would be stored without any effect.
    const wanted = differing.filter(item => itemSwitch(item, scope).locked !== 'group')
    const skipped = differing.filter(item => !wanted.includes(item)).map(({ name }) => ({ name, reason: 'group' as const }))
    if (wanted.length === 0) {
      if (skipped.length > 0) this.reportSkipped({ changed: 0, skipped })
      return
    }
    const steps = scope === undefined
      ? [{ items: wanted, change: { layer: 'global', enabled } as const }]
      : stepsOf(wanted, item => ({ layer: scope.layer, value: overrideFor(item, scope, enabled) }))
    const named = enabled ? 'on' : 'off'
    void this.runSteps(steps, items.length > 1 ? named : undefined, skipped)
  }

  private inheritItems(items: readonly CapabilityItemView[]): void {
    const layer = this.layer()
    if (layer === undefined) return
    const own = items.filter(item => item.overrides[layer] !== undefined)
    const named = this.state().group === undefined ? 'inherited' : 'cleared'
    if (own.length > 0) void this.runSteps([{ items: own, change: { layer, value: 'inherit' } }], own.length > 1 ? named : undefined)
  }

  /** Write switches, showing the result at once; a named operation is announced with its reversal, and items left out are reported. */
  private async runSteps(
    steps: readonly SwitchStep[], named: 'on' | 'off' | 'inherited' | 'cleared' | undefined, left: LibraryReport['skipped'] = [],
  ): Promise<void> {
    const project = this.project
    const reverse = steps.flatMap(({ items, change }) => stepsOf(items, item => (
      change.layer === 'global' ? { layer: 'global', enabled: item.globalEnabled } : { layer: change.layer, value: item.overrides[change.layer] ?? 'inherit' }
    )))
    this.showSwitched(steps)
    const results = await Promise.all(steps.map(step => this.writeSwitch(step)))
    if (this.disposed || project !== this.project) return
    const changed = results.flatMap(result => result.changed)
    this.reportSkipped({
      changed: changed.length,
      skipped: [...left, ...results.flatMap(result => result.skipped).filter(({ reason }) => reason !== 'unchanged')],
    })
    if (named === undefined || changed.length === 0) return
    const names = new Set(changed)
    const undo = reverse
      .map(step => ({ ...step, items: step.items.filter(item => names.has(item.name)) }))
      .filter(step => step.items.length > 0)
    this.announce({ notice: this.counted(named, changed), undo: () => this.runSteps(undo, undefined) })
  }

  private async writeSwitch({ items, change }: SwitchStep): Promise<{ readonly changed: readonly string[]; readonly skipped: LibraryReport['skipped'] }> {
    const remote = this.ctx.remote.capabilityLibrary
    const { applyNow, workspaceId } = this.preferences.getSnapshot()
    const names = items.map(item => item.name)
    if (items.every(item => item.kind === 'skill')) {
      const report = await this.write(() => remote.setSkillSwitch({ ...this.skillScope(names), names, applyNow, change }))
      return report ?? { changed: [], skipped: [] }
    }
    const refs = items.map(({ kind, name }) => ({ kind, name }))
    const accepted = await this.writeAccepted(() => change.layer === 'global'
      ? remote.setGlobalEnabled({ items: refs, enabled: change.enabled, applyNow })
      : remote.setProjectOverride({
        workspaceId: workspaceId as WorkspaceId, items: refs, value: change.value, layer: change.layer, applyNow,
      }))
    return { changed: accepted ? names : [], skipped: [] }
  }

  /** Show switches in their new state until the Host answers. */
  private showSwitched(steps: readonly SwitchStep[]): void {
    const changes = new Map(steps.flatMap(({ items, change }) => items.map(item => [itemKey(item), change] as const)))
    this.patch({ items: this.state().items.map((item) => {
      const change = changes.get(itemKey(item))
      if (change === undefined) return item
      if (change.layer === 'global') return { ...item, globalEnabled: change.enabled }
      const { [change.layer]: _previous, ...others } = item.overrides
      return { ...item, overrides: change.value === 'inherit' ? others : { ...others, [change.layer]: change.value } }
    }) })
  }

  private async restoreSkills(records: readonly { readonly id: SkillTrashId; readonly name: string }[]): Promise<void> {
    const { workspaceId } = this.state()
    const request = { ids: records.map(record => record.id), ...workspaceId === undefined ? {} : { workspaceId } }
    await this.write(() => this.ctx.remote.capabilityLibrary.restoreSkills(request), (result) => {
      const names = new Map(records.map(record => [record.id, record.name]))
      this.reportSkipped({
        changed: result.restored.length, skipped: result.failures.map(({ id, reason }) => ({ name: names.get(id) ?? id, reason })),
      })
      if (result.restored.length > 0) this.announce({ notice: this.counted('restored', result.restored) })
    })
  }

  private async saveServer(draft: ServerDraft, mode: 'add' | 'edit'): Promise<boolean> {
    const { configured } = this.state()
    if (configured?.available !== true) return false
    const saved = await this.writeAccepted(() =>
      this.ctx.remote.capabilityLibrary.saveMcpServer({ draft, revision: configured.revision, mode }))
    if (saved && mode === 'add') this.announce({ notice: { kind: 'server-added', count: 1, name: draft.name } })
    return saved
  }

  private async importServers(text: string, names: readonly string[]): Promise<boolean> {
    const { configured } = this.state()
    if (configured?.available !== true) return false
    let complete = false
    const request = { text, names, revision: configured.revision }
    await this.write(() => this.ctx.remote.capabilityLibrary.importMcpConfig(request), ({ changed, failures }) => {
      complete = failures.length === 0
      this.announceServers(changed, failures)
    })
    return complete
  }

  /**
   * Show which servers a batch added, and why it left others out.
   * @param changed - the names the servers were saved under.
   * @param failures - the servers left out, with the Host's message.
   */
  announceServers(changed: readonly string[], failures: readonly { readonly name: string; readonly message: string }[]): void {
    this.reportSkipped({ changed: changed.length, skipped: failures.map(failure => ({ ...failure, reason: 'failed' as const })) })
    if (changed.length > 0) this.announce({ notice: this.counted('imported', changed) })
  }

  private async copyServers(names: readonly string[]): Promise<void> {
    const { configured } = this.state()
    const servers = configured?.available === true ? configured.servers.filter(server => names.includes(server.name)) : []
    if (servers.length > 0 && await writeClipboard(serverConfigText(servers))) {
      this.announce({ notice: this.counted('copied', servers.map(server => server.name)) })
    }
  }

  private async removeServers(names: readonly string[]): Promise<void> {
    const { configured } = this.state()
    if (configured?.available !== true) return
    await this.write(() => this.ctx.remote.capabilityLibrary.removeMcpServers({ names, revision: configured.revision }), (result) => {
      this.reportSkipped({ changed: result.changed.length, skipped: result.failures.map(failure => ({ ...failure, reason: 'failed' as const })) })
      if (result.changed.length > 0) this.announce({ notice: this.counted('servers-removed', result.changed) })
    })
  }

  private async testServers(names: readonly string[]): Promise<void> {
    const { manager } = this
    if (manager === undefined) return
    const waiting = names.filter(name => this.state().tests[name]?.state !== 'running')
    this.patchTests(Object.fromEntries(waiting.map(name => [name, { state: 'running' }])))
    const next = async (): Promise<void> => {
      const name = waiting.shift()
      if (name === undefined || this.disposed) return
      const answer = await manager.remote.mcpManager.probe(name)
      const result = answer.ok ? answer.value : { ok: false as const, message: answer.error.message }
      this.patchTests({
        [name]: result.ok ? { state: 'passed', tools: result.toolNames.length } : { state: 'failed', message: result.message },
      })
      await next()
    }
    await Promise.all(Array.from({ length: TEST_CONCURRENCY }, next))
  }

  private patchTests(tests: LibraryState['tests']): void {
    this.patch({ tests: { ...this.state().tests, ...tests } })
  }

  private async loadTools(server: string): Promise<void> {
    const answer = await this.ctx.remote.capabilityLibrary.mcpTools({ server })
    this.patch(answer.ok ? { tools: { ...this.state().tools, [server]: answer.value } } : { failure: answer.error.message })
  }

  private async setTools(server: string, tools: readonly string[], enabled: boolean): Promise<void> {
    const wanted = new Set(tools)
    const shown = (this.state().tools[server] ?? []).map(tool => wanted.has(tool.name) ? { ...tool, enabled } : tool)
    this.patch({ tools: { ...this.state().tools, [server]: shown }, failure: null })
    const answer = await this.ctx.remote.capabilityLibrary.setMcpTools({ server, tools, enabled })
    if (!answer.ok) this.patch({ failure: answer.error.message })
    await this.loadTools(server)
  }

  private async startSignIn(name: string): Promise<void> {
    this.patch({ signIn: { name } })
    const answer = await this.ctx.remote.capabilityLibrary.signInMcpServer({ name })
    if (this.state().signIn?.name !== name) return
    this.patch({ signIn: { name, ...answer.ok ? { url: answer.value.url } : { failure: answer.error.message } } })
  }

  private skillScope(names?: readonly string[]): CapabilitySkillSelection {
    const { items, workspaceId } = this.state()
    const selected = names === undefined ? undefined : new Set(names)
    const directories = Object.fromEntries(items.flatMap((item) => {
      if (item.skill?.directory === undefined || (selected && !selected.has(item.name))) return []
      return [[item.name, item.skill.directory]]
    }))
    return { directories, ...workspaceId === undefined ? {} : { workspaceId } }
  }

  private async updateSkills(names: readonly string[], replaceEdited = false): Promise<void> {
    const checked = this.state().updates
    const available = names.filter(name => checked[name]?.state === 'update-available')
    if (available.length === 0) return
    const request = { ...this.skillScope(available), names: available, ...replaceEdited ? { replaceEdited } : {} }
    await this.write(() => this.ctx.remote.capabilityLibrary.updateSkills(request), (result) => {
      const updates = { ...this.state().updates }
      for (const updated of result.updated) updates[updated] = { name: updated, state: 'up-to-date' }
      for (const failure of result.failures) {
        if (failure.state === 'missing') Reflect.deleteProperty(updates, failure.name)
        // A copy the user changed keeps its update for a second request that replaces it.
        else if (failure.state !== 'up-to-date' || failure.edited !== true) updates[failure.name] = failure
      }
      this.patch({ updates })
      this.reportSkipped({ changed: result.updated.length, skipped: result.failures.map(failure => ({
        name: failure.name,
        reason: failure.state === 'up-to-date' && failure.edited === true ? 'edited' as const : failure.state,
        ...failure.state === 'failed' ? { message: failure.message } : {},
      })) })
      if (result.updated.length > 0) this.announce({ notice: this.counted('updated', result.updated) })
    })
  }

  private async checkUpdates(names?: readonly string[]): Promise<void> {
    const read = this.reads
    const { items } = this.state()
    this.patch({ checkingUpdates: true, failure: null, report: undefined })
    const answer = await this.ctx.remote.capabilityLibrary.checkSkillUpdates({ ...this.skillScope(names), ...names ? { names } : {} })
    if (this.disposed || read !== this.reads) return
    if (items !== this.state().items) {
      this.patch({ checkingUpdates: false })
      return
    }
    if (!answer.ok) {
      this.patch({ checkingUpdates: false, failure: answer.error.message })
      return
    }
    const previous = names === undefined ? {} : this.state().updates
    const found = answer.value.skills.filter(skill => skill.state === 'update-available').map(skill => skill.name)
    this.patch({
      checkingUpdates: false, updates: { ...previous, ...Object.fromEntries(answer.value.skills.map(skill => [skill.name, skill])) },
      ...names === undefined ? { added: answer.value.added } : {},
    })
    this.announce({ notice: found.length === 0 ? { kind: 'up-to-date', count: answer.value.skills.length } : this.counted('updates-found', found) })
  }

  private patch(patch: Partial<LibraryState>): void {
    if (!this.disposed) this.store.set({ ...this.state(), ...patch })
  }
}

/** Group items by the change each takes. */
function stepsOf(items: readonly CapabilityItemView[], changeOf: (item: CapabilityItemView) => SwitchChange): SwitchStep[] {
  const steps = new Map<string, { items: CapabilityItemView[]; change: SwitchChange }>()
  for (const item of items) {
    const change = changeOf(item)
    const key = JSON.stringify(change)
    const step = steps.get(key) ?? { items: [], change }
    step.items.push(item)
    steps.set(key, step)
  }
  return [...steps.values()]
}
