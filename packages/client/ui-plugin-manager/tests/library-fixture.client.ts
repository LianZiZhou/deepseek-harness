import { Context } from '@deepseek-ai/cordis'
import { onTestFinished, vi } from 'vitest'
import type {
  AgentMcpImportRequest, AgentMcpValue, CapabilityGlobalRequest, CapabilityItemView, CapabilityListRequest, CapabilityListValue,
  CapabilityOverrideRequest, CapabilityRemoveSkillsRequest, CapabilityRemoveSkillsValue, CapabilityRestoreSkillsRequest,
  CapabilityRestoreSkillsValue, CapabilitySkillSwitchRequest, CapabilitySkillSwitchValue, CapabilitySkillTrashValue,
  CapabilitySkillUpdatesValue, CapabilityUpdateSkillsRequest, CapabilityUpdateSkillsValue, CapabilityUsageValue, ConfiguredMcpList,
  McpBatchRemoveRequest, McpBatchValue, McpCatalogValue, McpConfigImportRequest, McpConfigServer, McpConfigValue,
  McpManagedServerView, McpSignInValue, McpToolSwitchRequest, McpToolView, ProjectMcpListValue,
  RecycledSkill, SkillCatalogEntry, SkillCatalogSummaries, SkillCatalogValue, SkillDetailValue, SkillInstallRequest, SkillInstallValue,
  SkillProbeCheckValue, SkillProbeId, SkillProbeValue, SkillTrashId,
} from '@deepseek-ai/dsh-api-remotes/client'
import type { WorkspaceId, WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import type { ServerDraft } from '@deepseek-ai/dsh-mcp-manager/server-form'
import { CatalogController } from '../src/client/library-catalog.ts'
import { InstallController } from '../src/client/library-install.ts'
import type { LibraryDetailProps } from '../src/client/LibraryDetail.tsx'
import { libraryEn, type LibraryLocaleKey } from '../src/client/library-locales.ts'
import { createLibraryPreferences, LibraryController, type LibraryPreferences } from '../src/client/library-store.ts'

/** A Host's refusal, as the Remote delivers it. */
export type Refused = { ok: false; error: { code: string; message: string } }
/** A Host's answer. */
export type Answer<T> = { ok: true; value: T } | Refused

/** A listed item with the defaults of a present, library-enabled, user-installed entry. */
export function item(kind: 'skill' | 'mcp', name: string, patch: Partial<CapabilityItemView> = {}): CapabilityItemView {
  return {
    kind, name, source: { kind: 'unknown' }, scope: 'global', bundled: false, removable: kind === 'skill', present: true,
    globalEnabled: true, overrides: {}, effective: true, calls: 0, ...patch,
  }
}

/** A Skill the library installed from a GitHub repository. */
export function installed(name: string, repository: string, patch: Partial<CapabilityItemView> = {}): CapabilityItemView {
  return item('skill', name, {
    source: { kind: 'git', root: `/skills/${name}`, url: `https://${repository}`, repository, installedBy: 'library' }, ...patch,
  })
}

/** The one project of the fake Workspace list. */
export const APP = 'w-app' as WorkspaceId

/** Resolves after every promise reaction queued so far has run. */
export const settled = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve) })

/** The Host's refusal of a call with a message. */
export function refuse(message: string, code = 'capability-library/failed'): Refused {
  return { ok: false, error: { code, message } }
}

/** What a connection test of an MCP server found. */
type ProbeAnswer = { ok: true; toolNames: string[] } | { ok: false; message: string }

function accept<T>(value: T): Promise<Answer<T>> {
  return Promise.resolve({ ok: true, value })
}

/** English translator of the library namespace with `{name}` substitution. */
export const translate = ((key: LibraryLocaleKey, params?: Record<string, string>): string =>
  Object.entries(params ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, value), libraryEn[key])) as LibraryDetailProps['t']

/** What the fake Host starts with. */
export interface HostSeed {
  readonly items?: readonly CapabilityItemView[]
  readonly usage?: Partial<CapabilityUsageValue>
  readonly configured?: ConfiguredMcpList
  readonly project?: Partial<ProjectMcpListValue>
  readonly trash?: readonly RecycledSkill[]
  readonly updates?: Partial<CapabilitySkillUpdatesValue>
  /** Skills of the source any address names. */
  readonly probe?: Partial<SkillProbeValue>
  readonly findings?: SkillProbeCheckValue['findings']
  readonly agentSkills?: SkillProbeValue['skills']
  readonly agentServers?: Partial<AgentMcpValue>
  readonly catalogSkills?: readonly SkillCatalogEntry[]
  readonly summaries?: SkillCatalogSummaries['summaries']
  readonly catalogServers?: McpCatalogValue['servers']
  readonly tools?: readonly McpToolView[]
  /** Servers any pasted text defines; none refuses it. */
  readonly pasted?: readonly McpConfigServer[]
  /** Live MCP server status; absent means the Host has no MCP manager. */
  readonly servers?: readonly McpManagedServerView[]
  readonly remoteIcons?: boolean
  /** The workspace group of the project. */
  readonly group?: { readonly title: string; readonly aboveProject: boolean }
}

const STDIO = { transport: 'stdio', command: 'npx', args: ['-y', '@acme/github'] }

/**
 * A `capabilityLibrary` Host in memory: it lists what earlier calls changed, and every method is a spy.
 * @param seed - what it starts with.
 * @returns the namespace, the MCP manager's namespace, and the state calls change.
 */
export function libraryHost(seed: HostSeed = {}) {
  const state = {
    items: [...seed.items ?? []],
    trash: [...seed.trash ?? []],
    autoUpdate: false,
    tools: [...seed.tools ?? []],
  }
  const change = (names: readonly string[], kind: 'skill' | 'mcp', edit: (entry: CapabilityItemView) => CapabilityItemView): void => {
    state.items = state.items.map(entry => entry.kind === kind && names.includes(entry.name) ? edit(entry) : entry)
  }
  const override = (names: readonly string[], kind: 'skill' | 'mcp', layer: 'private' | 'shared', value: 'on' | 'off' | 'inherit'): void => {
    change(names, kind, ({ overrides: { [layer]: _previous, ...others }, ...entry }) => ({
      ...entry, overrides: value === 'inherit' ? others : { ...others, [layer]: value },
    }))
  }
  const probe: SkillProbeValue = {
    id: 'probe-1' as SkillProbeId, source: { kind: 'git', url: 'https://github.com/acme/skills', repository: 'github.com/acme/skills', commit: 'a'.repeat(40) },
    skills: [], picked: [], ...seed.probe,
  }
  const agentProbe: SkillProbeValue = {
    id: 'agents-1' as SkillProbeId, source: { kind: 'directory', path: '/home/u' }, skills: seed.agentSkills ?? [], picked: [],
  }
  const library = {
    list: vi.fn((request: CapabilityListRequest): Promise<Answer<CapabilityListValue>> => accept({
      ...request.workspaceId === undefined ? {} : {
        workspaceId: request.workspaceId, projectRoot: '/work/app',
        ...seed.group === undefined ? {} : { group: { id: 'g' as NonNullable<CapabilityListValue['group']>['id'], ...seed.group } },
      },
      items: state.items, remoteIcons: seed.remoteIcons ?? false, autoUpdate: state.autoUpdate,
      installTargets: [
        { target: 'user-agents', directory: '/home/u/.agents/skills' }, { target: 'user-dsh', directory: '/home/u/.dsh/skills' },
      ],
    })),
    usage: vi.fn((): Promise<Answer<CapabilityUsageValue>> => accept({ days: 30, items: [], unusedServers: [], ...seed.usage })),
    setGlobalEnabled: vi.fn((request: CapabilityGlobalRequest): Promise<Answer<void>> => {
      for (const { kind, name } of request.items) change([name], kind, entry => ({ ...entry, globalEnabled: request.enabled }))
      return accept(undefined)
    }),
    setProjectOverride: vi.fn((request: CapabilityOverrideRequest): Promise<Answer<void>> => {
      for (const { kind, name } of request.items) override([name], kind, request.layer, request.value)
      return accept(undefined)
    }),
    setSkillSwitch: vi.fn((request: CapabilitySkillSwitchRequest): Promise<Answer<CapabilitySkillSwitchValue>> => {
      const wanted = request.change
      if (wanted.layer === 'global') change(request.names, 'skill', entry => ({ ...entry, globalEnabled: wanted.enabled }))
      else override(request.names, 'skill', wanted.layer, wanted.value)
      return accept({ changed: request.names, skipped: [] })
    }),
    removeSkills: vi.fn((request: CapabilityRemoveSkillsRequest): Promise<Answer<CapabilityRemoveSkillsValue>> => {
      const gone = state.items.filter(entry => entry.kind === 'skill' && request.names.includes(entry.name))
      state.items = state.items.filter(entry => !gone.includes(entry))
      state.trash = [...gone.map(({ name }) => ({ id: `trash-${name}` as SkillTrashId, name, directory: `/skills/${name}`, removedAt: 1 })), ...state.trash]
      return accept({ removed: gone.map(entry => entry.name), failures: [] })
    }),
    listSkillTrash: vi.fn((_request: object): Promise<Answer<CapabilitySkillTrashValue>> => accept({ skills: state.trash })),
    restoreSkills: vi.fn((request: CapabilityRestoreSkillsRequest): Promise<Answer<CapabilityRestoreSkillsValue>> => {
      const back = state.trash.filter(record => request.ids.includes(record.id))
      state.trash = state.trash.filter(record => !back.includes(record))
      state.items = [...state.items, ...back.map(record => item('skill', record.name))]
      return accept({ restored: back.map(record => record.name), failures: [] })
    }),
    checkSkillUpdates: vi.fn((_request: object): Promise<Answer<CapabilitySkillUpdatesValue>> =>
      accept({ skills: [], added: [], ...seed.updates })),
    updateSkills: vi.fn((request: CapabilityUpdateSkillsRequest): Promise<Answer<CapabilityUpdateSkillsValue>> =>
      accept({ updated: request.names, failures: [] })),
    setSkillAutoUpdate: vi.fn(({ enabled }: { readonly enabled: boolean }): Promise<Answer<void>> => {
      state.autoUpdate = enabled
      return accept(undefined)
    }),
    probeSkills: vi.fn((_request: object): Promise<Answer<SkillProbeValue>> => accept(probe)),
    checkProbe: vi.fn(({ paths }: { readonly paths: readonly string[] }): Promise<Answer<SkillProbeCheckValue>> =>
      accept({ findings: Object.fromEntries(paths.map(path => [path, seed.findings?.[path] ?? []])) })),
    installSkills: vi.fn((request: SkillInstallRequest): Promise<Answer<SkillInstallValue>> => {
      const from = request.id === probe.id ? probe : agentProbe
      const names = from.skills.filter(skill => request.paths.includes(skill.path)).map(skill => skill.name)
      state.items = [...state.items.filter(entry => !names.includes(entry.name)), ...names.map(name => installed(name, 'github.com/acme/skills'))]
      return accept({ installed: names, failures: [] })
    }),
    createSkill: vi.fn(({ name }: { readonly name: string }): Promise<Answer<void>> => {
      state.items = [...state.items, item('skill', name)]
      return accept(undefined)
    }),
    skillDetail: vi.fn(({ name }: { readonly name: string }): Promise<Answer<SkillDetailValue>> => accept({
      name, directory: `/skills/${name}`, body: 'Follow these steps.', files: [{ path: 'SKILL.md', size: 120 }, { path: 'run.sh', size: 40 }], findings: [],
    })),
    agentSkills: vi.fn((): Promise<Answer<{ probe: SkillProbeValue }>> => accept({ probe: {
      ...agentProbe, skills: agentProbe.skills.map(skill => state.items.some(entry => entry.kind === 'skill' && entry.name === skill.name)
        ? { ...skill, existing: { sameSource: false } } : skill),
    } })),
    agentMcp: vi.fn((): Promise<Answer<AgentMcpValue>> => accept({ servers: [], unreadable: [], ...seed.agentServers })),
    importAgentMcp: vi.fn((request: AgentMcpImportRequest): Promise<Answer<McpBatchValue>> => {
      const names = request.servers.map(server => server.name)
      state.items = [...state.items, ...names.map(name => item('mcp', name, { globalSwitch: 'mcp-manager' }))]
      return accept({ changed: names, failures: [] })
    }),
    readMcpConfig: vi.fn((_request: { readonly text: string }): Promise<Answer<McpConfigValue>> => seed.pasted === undefined
      ? Promise.resolve(refuse('the text defines no MCP server', 'capability-library/invalid-mcp-config'))
      : accept({ servers: seed.pasted })),
    importMcpConfig: vi.fn(({ names }: McpConfigImportRequest): Promise<Answer<McpBatchValue>> => {
      state.items = [...state.items, ...names.map(name => item('mcp', name, { globalSwitch: 'mcp-manager' }))]
      return accept({ changed: names, failures: [] })
    }),
    discoverSkills: vi.fn((_request: object): Promise<Answer<SkillCatalogValue>> => accept({ skills: seed.catalogSkills ?? [] })),
    skillSummaries: vi.fn((_request: object): Promise<Answer<SkillCatalogSummaries>> => accept({ summaries: seed.summaries ?? {} })),
    discoverMcp: vi.fn((_request: object): Promise<Answer<McpCatalogValue>> => accept({ servers: seed.catalogServers ?? [] })),
    configuredMcp: vi.fn((): Promise<Answer<ConfiguredMcpList>> => accept(seed.configured ?? {
      available: true, revision: 4, servers: [{ name: 'github', entry: STDIO, enabled: true, inherited: false, removable: true }],
    })),
    saveMcpServer: vi.fn(({ draft }: { readonly draft: ServerDraft; readonly revision: number; readonly mode: 'add' | 'edit' }): Promise<Answer<void>> => {
      if (!state.items.some(entry => entry.kind === 'mcp' && entry.name === draft.name)) {
        state.items = [...state.items, item('mcp', draft.name, { globalSwitch: 'mcp-manager' })]
      }
      return accept(undefined)
    }),
    removeMcpServers: vi.fn((request: McpBatchRemoveRequest): Promise<Answer<McpBatchValue>> => {
      state.items = state.items.filter(entry => entry.kind !== 'mcp' || !request.names.includes(entry.name))
      return accept({ changed: request.names, failures: [] })
    }),
    mcpTools: vi.fn((_request: object): Promise<Answer<readonly McpToolView[]>> => accept(state.tools)),
    setMcpTools: vi.fn((request: McpToolSwitchRequest): Promise<Answer<void>> => {
      state.tools = state.tools.map(tool => request.tools.includes(tool.name) ? { ...tool, enabled: request.enabled } : tool)
      return accept(undefined)
    }),
    signInMcpServer: vi.fn((_request: object): Promise<Answer<McpSignInValue>> => accept({ url: 'https://login.example.com/authorize' })),
    setItemIcon: vi.fn((request: { readonly kind: 'skill' | 'mcp'; readonly name: string; readonly image: string | null }): Promise<Answer<void>> => {
      const { image } = request
      change([request.name], request.kind, ({ icon: _previous, ...entry }) => image === null ? entry : { ...entry, icon: image })
      return accept(undefined)
    }),
    projectMcp: vi.fn(({ workspaceId }: { readonly workspaceId: WorkspaceId }): Promise<Answer<ProjectMcpListValue>> => accept({
      workspaceId, projectRoot: '/work/app', path: '/work/app/.dsh/mcp.json', importPath: '/work/app/.mcp.json', importable: [], servers: [], ...seed.project,
    })),
    trustProjectMcp: vi.fn((_request: object): Promise<Answer<void>> => accept(undefined)),
    revokeProjectMcp: vi.fn((_request: object): Promise<Answer<void>> => accept(undefined)),
    importProjectMcp: vi.fn((_request: object): Promise<Answer<{ imported: string[]; skipped: never[] }>> => accept({ imported: ['docs'], skipped: [] })),
  }
  const manager = {
    watch: vi.fn((signal: AbortSignal) => untilAborted(seed.servers ?? [], signal)),
    probe: vi.fn((_name: string): Promise<Answer<ProbeAnswer>> => accept({ ok: true, toolNames: ['search', 'read'] })),
  }
  return { library, manager, state }
}

/** One status value, then silence until the reader leaves. */
async function* untilAborted(servers: readonly McpManagedServerView[], signal: AbortSignal): AsyncGenerator<McpManagedServerView[]> {
  yield [...servers]
  await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
}

/**
 * The library's controllers and page props over a fake Host with one project, `app`.
 * @param seed - what the Host starts with.
 * @param preferences - view choices to start with.
 * @returns the Host's spies, the page face, and the props a renderer injects.
 */
export function libraryBench(seed: HostSeed = {}, preferences: Partial<LibraryPreferences> = {}) {
  const ctx = new Context()
  const { library: host, manager, state } = libraryHost(seed)
  new TestRemote(ctx, { capabilityLibrary: host, ...seed.servers === undefined ? {} : { mcpManager: manager } })
  ctx.provide('locale', { resolveText: (texts: Readonly<Record<string, string>>) => texts.en ?? '' } as never)
  const prefs = createLibraryPreferences()
  prefs.set({ ...prefs.getSnapshot(), ...preferences })
  const library = new LibraryController(ctx, prefs)
  const installer = new InstallController(ctx, library)
  const catalog = new CatalogController(ctx, library, installer)
  const unfollow = seed.servers === undefined ? undefined : library.followManager(ctx)
  onTestFinished(async () => {
    catalog.dispose()
    installer.dispose()
    library.dispose()
    await unfollow?.()
    await ctx.fiber.dispose()
  })
  const workspaces = createSnapshotStore<WorkspaceSnapshot>({
    items: [{ workspaceId: APP, defaultEnvironmentId: 'env-app' as WorkspaceSnapshot['items'][number]['defaultEnvironmentId'], path: '/work/app', title: 'app', sessionIds: [], createdAt: '', updatedAt: '' }],
    archivedSessionIds: [], pinnedSessionIds: [],
    deletingSessionIds: [], capabilities: { sessionDelete: false }, state: 'idle', phase: 'ready', error: null,
  })
  const own = library.face(workspaces)
  const installs = installer.face()
  const catalogs = catalog.face()
  const hooks = { ...own.hooks, ...installs.hooks, ...catalogs.hooks }
  const face = { ...own, ...installs, ...catalogs, hooks }
  const { hooks: _hooks, ...actions } = face
  const props = {
    ...actions, t: translate,
    useLibrary: bindSnapshotSelector(hooks.library),
    usePreferences: bindSnapshotSelector(hooks.preferences),
    useSelection: bindSnapshotSelector(hooks.selection),
    useWorkspaces: bindSnapshotSelector(hooks.workspaces),
    useInstall: bindSnapshotSelector(hooks.install),
    useCatalog: bindSnapshotSelector(hooks.catalog),
  }
  return { host, manager, state, library, face, props, snapshot: () => hooks.library.getSnapshot() }
}
