/**
 * State and Host calls of what the library can add: the public Skill and MCP server catalogs with their search, and
 * the Skills and MCP servers other agents on this computer keep.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {
  AgentMcpServer, AgentMcpValue, CapabilityKind, McpCatalogEntry, RemoteResult, SkillCatalogEntry, SkillProbeValue,
} from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { emptyDraft, type DraftRow, type ServerDraft } from '@deepseek-ai/dsh-mcp-manager/server-form'
import type { InstallController } from './library-install.ts'
import type { LibraryController } from './library-store.ts'

/** Pause in typing after which a search is sent. */
const SEARCH_DELAY_MS = 300

/** One catalog's results for the latest query. */
export interface CatalogResults<Entry> {
  readonly query: string
  readonly status: 'idle' | 'loading' | 'ready'
  /** Entries of the latest answer, which stay listed while the next one loads. */
  readonly entries: readonly Entry[]
  /** Why the catalog answered with fewer results or none. */
  readonly failure: string | undefined
}

/** One read of what other agents hold. */
export type AgentRead<Value> =
  | { readonly status: 'idle' | 'loading' }
  | { readonly status: 'ready'; readonly value: Value }
  | { readonly status: 'error'; readonly message: string }

/** Everything the library can add. */
export interface CatalogState {
  readonly skills: CatalogResults<SkillCatalogEntry>
  readonly servers: CatalogResults<McpCatalogEntry>
  /** Descriptions of catalog Skills by id; an empty text means the catalog has none. */
  readonly summaries: Readonly<Record<string, string>>
  /** Icons of configured servers the catalog knows, by server name. */
  readonly serverIcons: Readonly<Record<string, string>>
  readonly agentSkills: AgentRead<SkillProbeValue>
  readonly agentServers: AgentRead<AgentMcpValue>
  /** Whether Skills or servers of another agent are being added. */
  readonly adopting: boolean
}

/** The face the library page injects for catalogs and other agents. */
export interface CatalogFace {
  /** Bound by the renderer as `useCatalog`. */
  hooks: { catalog: SnapshotStore<CatalogState> }
  /** Search one kind's catalog; an empty query lists its popular entries. */
  searchCatalog: (kind: CapabilityKind, query: string) => void
  /** Read descriptions of catalog Skills that have none yet. */
  describeSkills: (ids: readonly string[]) => void
  /** Read what other agents on this computer hold. */
  readAgents: (kind: CapabilityKind) => void
  /** Copy Skills of other agents into the chosen folder. */
  adoptSkills: (paths: readonly string[]) => void
  /** Copy MCP servers of other agents into the configured ones. */
  adoptServers: (servers: readonly Pick<AgentMcpServer, 'agent' | 'name'>[]) => void
  /**
   * Describe a catalog server in the active language.
   * @returns the translation the catalog ships, or its English text.
   */
  describeServer: (entry: McpCatalogEntry) => string
}

/**
 * The server form's draft of a catalog server.
 * @param entry - the catalog server.
 * @param name - the name to configure it under.
 * @param values - what the user entered, by input key; an empty value leaves its input out.
 * @returns the draft to save.
 */
export function catalogDraft(entry: McpCatalogEntry, name: string, values: Readonly<Record<string, string>>): ServerDraft {
  const { launch } = entry
  const entered = entry.inputs.map(input => ({ input, value: values[input.key]?.trim() ?? '' })).filter(({ value }) => value !== '')
  // The manager stores a bearer token apart from the other headers.
  const token = entered.find(({ input }) => input.where === 'header' && input.format === 'Bearer {}' && input.key.toLowerCase() === 'authorization')
  const rows = (where: 'env' | 'header', fixed: Readonly<Record<string, string>>): DraftRow[] => {
    const own = entered.filter(entry => entry.input.where === where && entry !== token)
      .map(({ input, value }) => ({ key: input.key, value: (input.format ?? '{}').replace('{}', () => value), secret: input.secret }))
    const keys = new Set(own.map(row => row.key))
    return [...Object.entries(fixed).filter(([key]) => !keys.has(key)).map(([key, value]) => ({ key, value, secret: false })), ...own]
  }
  const draft = { ...emptyDraft(), name, transport: launch.transport }
  if (launch.transport === 'stdio') {
    const args = entered.filter(({ input }) => input.where === 'arg').map(({ value }) => value)
    return { ...draft, command: launch.command, args: [...launch.args, ...args], env: rows('env', launch.env) }
  }
  return {
    ...draft, url: launch.url, headers: rows('header', launch.headers),
    ...token !== undefined ? { auth: 'token' as const, token: token.value } : entry.signIn ? { auth: 'oauth' as const } : {},
  }
}

const EMPTY = { query: '', status: 'idle', entries: [], failure: undefined } as const

/** Searches the catalogs, where only the latest query of a kind publishes, and adopts what other agents hold. */
export class CatalogController {
  /** State published to the page. */
  readonly store: SnapshotStore<CatalogState> = createSnapshotStore<CatalogState>({
    skills: EMPTY, servers: EMPTY, summaries: {}, serverIcons: {}, agentSkills: { status: 'idle' }, agentServers: { status: 'idle' }, adopting: false,
  })

  private readonly searches: Record<CapabilityKind, number> = { skill: 0, mcp: 0 }
  private readonly timers: Partial<Record<CapabilityKind, ReturnType<typeof setTimeout>>> = {}
  private readonly described = new Set<string>()
  private disposed = false

  /**
   * @param ctx - the plugin context whose `remote.capabilityLibrary` namespace answers.
   * @param library - the listing an adoption changes.
   * @param installer - installs the Skills of other agents.
   */
  constructor(
    private readonly ctx: ClientContext,
    private readonly library: LibraryController,
    private readonly installer: InstallController,
  ) {}

  /** Cancel a waiting search and stop publishing late settlements. */
  dispose(): void {
    this.disposed = true
    clearTimeout(this.timers.skill)
    clearTimeout(this.timers.mcp)
  }

  /**
   * Build the page's injected face.
   * @returns the state source and actions.
   */
  face(): CatalogFace {
    return {
      hooks: { catalog: this.store },
      searchCatalog: (kind, query) => { this.search(kind, query) },
      describeSkills: (ids) => { void this.describe(ids) },
      readAgents: (kind) => { void (kind === 'skill' ? this.readAgentSkills() : this.readAgentServers()) },
      adoptSkills: (paths) => { void this.adoptSkills(paths) },
      adoptServers: (servers) => { void this.adoptServers(servers) },
      describeServer: entry => this.ctx.locale.resolveText({ ...entry.translations, en: entry.description }),
    }
  }

  private state(): CatalogState {
    return this.store.getSnapshot()
  }

  private search(kind: CapabilityKind, query: string): void {
    const search = ++this.searches[kind]
    clearTimeout(this.timers[kind])
    this.patchResults(kind, { query, status: 'loading' })
    const send = (): void => { void this.answer(kind, query.trim(), search) }
    if (query.trim() === '') send()
    else this.timers[kind] = setTimeout(send, SEARCH_DELAY_MS)
  }

  private async answer(kind: CapabilityKind, query: string, search: number): Promise<void> {
    const remote = this.ctx.remote.capabilityLibrary
    if (kind === 'skill') {
      const answer = await remote.discoverSkills({ query })
      if (search !== this.searches.skill) return
      this.patchResults(kind, { status: 'ready', ...resultsOf(answer, value => value.skills) })
      return
    }
    const answer = await remote.discoverMcp({ query })
    if (search !== this.searches.mcp) return
    const results = resultsOf(answer, value => value.servers)
    this.patchResults(kind, { status: 'ready', ...results })
    const icons = results.entries.flatMap(({ existing, icon }) =>
      existing === undefined || icon === undefined ? [] : [[existing, icon] as const])
    this.patch({ serverIcons: { ...this.state().serverIcons, ...Object.fromEntries(icons) } })
  }

  private patchResults(kind: CapabilityKind, patch: Partial<CatalogState['skills']> | Partial<CatalogState['servers']>): void {
    const key = kind === 'skill' ? 'skills' : 'servers'
    this.patch({ [key]: { ...this.state()[key], ...patch } })
  }

  private async describe(ids: readonly string[]): Promise<void> {
    const missing = ids.filter(id => !this.described.has(id))
    if (missing.length === 0) return
    for (const id of missing) this.described.add(id)
    const answer = await this.ctx.remote.capabilityLibrary.skillSummaries({ ids: missing })
    if (!answer.ok) {
      for (const id of missing) this.described.delete(id)
      return
    }
    const texts = Object.fromEntries(missing.map(id => [id, answer.value.summaries[id] ?? '']))
    this.patch({ summaries: { ...this.state().summaries, ...texts } })
  }

  private async readAgentSkills(): Promise<void> {
    if (this.state().agentSkills.status !== 'ready') this.patch({ agentSkills: { status: 'loading' } })
    const answer = await this.ctx.remote.capabilityLibrary.agentSkills()
    this.patch({ agentSkills: answer.ok ? { status: 'ready', value: answer.value.probe } : { status: 'error', message: answer.error.message } })
  }

  private async readAgentServers(): Promise<void> {
    if (this.state().agentServers.status !== 'ready') this.patch({ agentServers: { status: 'loading' } })
    const answer = await this.ctx.remote.capabilityLibrary.agentMcp()
    this.patch({ agentServers: answer.ok ? { status: 'ready', value: answer.value } : { status: 'error', message: answer.error.message } })
  }

  private async adoptSkills(paths: readonly string[]): Promise<void> {
    const read = this.state().agentSkills
    if (read.status !== 'ready' || this.state().adopting) return
    this.patch({ adopting: true })
    let answer = await this.installer.install(read.value, paths, false)
    if (!answer.ok && answer.error.code === 'capability-library/probe-expired') {
      // The Host forgets what it read after a while; the same folders are read again.
      await this.readAgentSkills()
      const again = this.state().agentSkills
      if (again.status === 'ready') answer = await this.installer.install(again.value, paths, false)
    }
    if (!answer.ok) this.library.fail(answer.error.message)
    await this.readAgentSkills()
    this.patch({ adopting: false })
  }

  private async adoptServers(servers: readonly Pick<AgentMcpServer, 'agent' | 'name'>[]): Promise<void> {
    const { configured } = this.library.store.getSnapshot()
    if (configured?.available !== true || this.state().adopting) return
    this.patch({ adopting: true })
    const request = { servers: servers.map(({ agent, name }) => ({ agent, name })), revision: configured.revision }
    await this.library.write(() => this.ctx.remote.capabilityLibrary.importAgentMcp(request), ({ changed, failures }) => {
      this.library.announceServers(changed, failures)
    })
    await this.readAgentServers()
    this.patch({ adopting: false })
    // The catalog marks what is configured and names its icons, so a list that was read is asked for again.
    if (this.state().servers.status !== 'idle') this.search('mcp', this.state().servers.query)
  }

  private patch(patch: Partial<CatalogState>): void {
    if (!this.disposed) this.store.set({ ...this.state(), ...patch })
  }
}

/** The entries of an answer, and why there are fewer or none. */
function resultsOf<Value extends { readonly failure?: string }, Entry>(
  answer: RemoteResult<Value>,
  entriesOf: (value: Value) => readonly Entry[],
): Pick<CatalogResults<Entry>, 'entries' | 'failure'> {
  if (!answer.ok) return { entries: [], failure: answer.error.message }
  return { entries: entriesOf(answer.value), failure: answer.value.failure }
}
