/**
 * Automatic tool search for the servers one MCP client host mounts with `toolLoading: auto`. While their tools fit
 * the host's inline budget, each Agent's tool list declares them all; above it, the list declares `tool_search`,
 * the system prompt carries a bounded per-server catalog, and a search adds matching tools to the calling Agent's
 * tool list. Each Agent's declarations and catalog stay fixed within one context window, which ends when the
 * Session's surface content is replaced, as compaction does: they only grow, removed tools fail when called, and
 * a system prompt section reports the changes.
 *
 * @module
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ScopeKey } from '@deepseek-ai/dsh-scope'
import { assertSupportedJsonSchema, defineTool, ToolArgsError, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition, ToolRegistry } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { repairToolArguments } from './argument-repair.ts'
import type { McpToolSearchConfig } from './config.ts'
import { McpToolError } from './diagnostic.ts'
import { SearchIndex } from './search-index.ts'
import { catalogSummary, type McpToolPublisher } from './tool-loading.ts'

/** Model-facing name of the search tool. */
export const TOOL_SEARCH_NAME = 'tool_search'

/** System prompt section holding an Agent's deferred-tool catalog. */
export const TOOL_SEARCH_CATALOG_SECTION = 'mcp-tool-search'

/** System prompt section reporting tool changes inside an Agent's current context window. */
export const TOOL_SEARCH_CHANGES_SECTION = 'mcp-tool-search:changes'

/** `rewriteSource` of a call whose arguments the tool search repaired. */
export const ARGUMENT_REPAIR_SOURCE = 'mcp-argument-repair'

/** Characters per estimated token, the heuristic the token meter also uses. */
const CHARS_PER_TOKEN = 4

/** Context property through which a host hands its tool search to the instances it mounts. */
export const toolSearchSlot: unique symbol = Symbol('mcp-client.toolSearch')

/** A context that a host extended with its tool search. */
type ToolSearchContext = Context & { readonly [toolSearchSlot]?: McpToolSearch }

/**
 * The tool search of the host that mounted an instance.
 * @param ctx - the instance's plugin context.
 * @returns the host's tool search, or undefined when the instance is a plain row or its host disables search.
 */
export function toolSearchOf(ctx: Context): McpToolSearch | undefined {
  // Only McpClientHost defines the property, through Context.extend().
  return (ctx as ToolSearchContext)[toolSearchSlot]
}

/** One tool an automatic server offers in its published generation. */
interface LiveTool {
  readonly server: string
  readonly rawName: string
  readonly definition: ToolDefinition
  readonly tokens: number
  readonly summary: string
}

/** One Agent's declarations inside its current context window. */
interface AgentView {
  /** The Session's surface content generation the window belongs to. */
  readonly generation: number
  /** Declared entries by public name; they only grow within the window. */
  readonly declared: Map<string, ToolDefinition>
  /** Description and parameters of each declared MCP tool when it was declared. */
  readonly fingerprints: Map<string, string>
  /** Names `tool_search` added; they stay declared in later windows while their server offers them. */
  readonly loaded: Set<string>
  /** Whether the window declares `tool_search`, from its start or since the inline tools exceeded the budget. */
  searching: boolean
  /** The catalog fixed when searching began. */
  catalog: string
  /** Tool names the fixed catalog covers. */
  catalogNames: ReadonlySet<string>
}

function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN)
}

function fingerprint(definition: ToolDefinition): string {
  return JSON.stringify([definition.description, definition.parameters])
}

function byName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** Whether a tool's parameter schema accepts a value; an unsupported schema accepts nothing. */
function accepts(schema: Record<string, unknown>, value: unknown): boolean {
  try {
    assertSupportedJsonSchema(schema)
  } catch (_unsupported) {
    // The pipeline cannot validate a rewrite against this schema, so the call keeps its original arguments.
    return false
  }
  return validateJsonSchemaValue(schema, value, 'arguments').length === 0
}

/**
 * The automatic tool search of one MCP client host: the published generations of its automatic servers, each
 * Agent's declarations, the `tool_search` tool, the catalog and change sections, and argument repair.
 */
export class McpToolSearch {
  private readonly servers = new Map<string, { readonly tools: ReadonlyMap<string, LiveTool>; readonly descriptionMaxLength: number }>()
  private liveTools: ReadonlyMap<string, LiveTool> | undefined
  private searchIndex: SearchIndex | undefined
  /** Agents announced by `agent/created` or seen by `tool_search`; only their views stay fixed. */
  private readonly agents = new WeakSet<ScopeKey>()
  private readonly views = new WeakMap<ScopeKey, AgentView>()
  /** Declared copy of each live definition; a copy runs whichever definition its server offers at call time. */
  private readonly copies = new WeakMap<ToolDefinition, ToolDefinition>()
  /** Every copy this search declared, for argument repair. */
  private readonly served = new WeakSet<ToolDefinition>()
  private readonly searchTool: ToolDefinition

  /**
   * Include the search's entries in the host's tool registry and register its prompt sections and listeners.
   * @param ctx - the host's context; its `ctx.tools` receives the entries, and its lifetime bounds every effect.
   * @param config - validated budgets, catalog size, and search paging.
   */
  constructor(private readonly ctx: Context, private readonly config: McpToolSearchConfig) {
    this.searchTool = defineTool({
      name: TOOL_SEARCH_NAME,
      description: 'Find MCP tools that are not in your tool list and add them to it. The system prompt lists them under "Deferred MCP tools". Tools added by a call become callable in your next step.',
      parameters: {
        query: { type: 'string', required: true, description: 'Words that describe what the tool should do, or exact tool names separated by spaces. An empty query with server lists that server\'s tools.' },
        server: { type: 'string', description: 'Search or list only the tools of this MCP server.' },
        page: { type: 'integer', description: 'Result page, starting at 1.' },
      },
      host: 'independent',
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      execute: (args, exec) => new Promise((resolve) => { resolve(this.search(args.query, args.server, args.page ?? 1, exec.agent)) }),
    })
    const registry: Pick<ToolRegistry, 'get' | 'getAll'> = {
      get: (name, scope) => this.declarations(scope, false).get(name),
      getAll: scope => [...this.declarations(scope, true).values()],
    }
    ctx.inject(['tools'], (inner) => { inner.tools.include(registry) })
    ctx.on('agent/created', ({ agent }) => {
      this.agents.add(agent)
      return undefined
    })
    ctx.on('agent/disposed', ({ agent }) => { this.views.delete(agent) })
    ctx.on('tools/pre-execute', async (exec, next) => {
      const decision = await next()
      const definition = exec.definition
      if (decision.kind !== 'allow' || decision.updatedInput !== undefined) return decision
      if (definition === undefined || !this.served.has(definition)) return decision
      const repaired = repairToolArguments(definition.parameters, exec.arguments)
      if (repaired === exec.arguments || !accepts(definition.parameters, repaired)) return decision
      return { ...decision, updatedInput: repaired, rewriteSource: ARGUMENT_REPAIR_SOURCE }
    })
    ctx.inject(['systemPrompt'], (inner) => {
      const order = inner.systemPrompt.getSectionOrder('MCP_SERVERS')
      inner.systemPrompt.section({
        name: TOOL_SEARCH_CATALOG_SECTION,
        live: true,
        order,
        interpolate: false,
        text: ({ scope }) => this.catalogText(scope),
        retirement: 'The earlier list of deferred MCP tools no longer applies.',
      })
      inner.systemPrompt.section({
        name: TOOL_SEARCH_CHANGES_SECTION,
        live: true,
        order,
        interpolate: false,
        text: ({ scope }) => this.changesText(scope),
        retirement: 'The earlier report of MCP tool changes no longer applies.',
      })
    })
  }

  /**
   * Create the publisher of one automatic server's generations.
   * @param owner - the server instance's context, whose disposal withdraws its generation.
   * @param serverName - the server's tool namespace.
   * @param descriptionMaxLength - maximum characters of each tool summary in the catalog and search results.
   * @returns the publisher the instance's connection hands each generation to.
   */
  server(owner: Context, serverName: string, descriptionMaxLength: number): McpToolPublisher {
    let size = 0
    return {
      get size() { return size },
      publish: (tools) => {
        const entries = new Map<string, LiveTool>()
        for (const [rawName, definition] of tools) {
          entries.set(definition.name, {
            server: serverName,
            rawName,
            definition,
            tokens: estimateTokens(JSON.stringify({
              name: definition.name, description: definition.description, parameters: definition.parameters,
            })),
            summary: catalogSummary(definition.description, descriptionMaxLength),
          })
        }
        const publication = { tools: entries, descriptionMaxLength }
        this.servers.set(serverName, publication)
        size = entries.size
        this.changed()
        let withdrawn = false
        return () => {
          if (withdrawn) return
          withdrawn = true
          size = 0
          if (this.servers.get(serverName) !== publication) return
          this.servers.delete(serverName)
          this.changed()
          owner.logger.debug(`mcp-client(${serverName}): withdrew ${entries.size} tools from tool search`)
        }
      },
    }
  }

  private changed(): void {
    this.liveTools = undefined
    this.searchIndex = undefined
    this.ctx.emit('tools/change')
  }

  /** Every published tool by public name. */
  private live(): ReadonlyMap<string, LiveTool> {
    if (this.liveTools !== undefined) return this.liveTools
    const tools = new Map<string, LiveTool>()
    for (const server of [...this.servers.keys()].sort(byName)) {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- the key comes from the map
      for (const [name, tool] of this.servers.get(server)!.tools) tools.set(name, tool)
    }
    return this.liveTools = tools
  }

  /**
   * The published tools one Agent may see: those its tool restrictions admit, so a server the Agent's restrictions
   * hide stays out of its declarations, catalog, change report, and search results.
   */
  private visibleTo(agent: ScopeKey): ReadonlyMap<string, LiveTool> {
    const live = this.live()
    const tools = this.ctx.get('tools')
    if (tools === undefined) return live
    const visible = new Map([...live].filter(([name]) => tools.admits(name, agent)))
    return visible.size === live.size ? live : visible
  }

  private index(): SearchIndex {
    this.searchIndex ??= new SearchIndex([...this.live().values()].map(tool => ({
      id: tool.definition.name,
      server: tool.server,
      rawName: tool.rawName,
      description: tool.definition.description,
      parameters: tool.definition.parameters,
    })))
    return this.searchIndex
  }

  /** Whether a set of inline tools exceeds the count or estimated-token budget. */
  private exceeds(tools: ReadonlyMap<string, LiveTool>): boolean {
    if (tools.size > this.config.maxInlineTools) return true
    let tokens = 0
    for (const tool of tools.values()) tokens += tool.tokens
    return tokens > this.config.maxInlineToolTokens
  }

  /** The declared copy of one live tool; calls reach the definition its server offers when the call runs. */
  private copy(tool: LiveTool): ToolDefinition {
    const cached = this.copies.get(tool.definition)
    if (cached !== undefined) return cached
    const { name } = tool.definition
    const { server } = tool
    const executedBy = new WeakMap<object, ToolDefinition>()
    const copy: ToolDefinition = {
      ...tool.definition,
      execute: async (args, exec) => {
        const current = this.live().get(name)
        if (current === undefined) {
          throw new McpToolError(
            `Tool ${name} is no longer offered by MCP server ${server}. It stays in your tool list until the context is next compacted; do not call it again.`,
            'MCP_TOOL_UNAVAILABLE',
          )
        }
        executedBy.set(exec, current.definition)
        return current.definition.execute(args, exec)
      },
      projectContent: (exec, result) => executedBy.get(exec)?.projectContent?.(exec, result),
    }
    this.copies.set(tool.definition, copy)
    this.served.add(copy)
    return copy
  }

  /**
   * The entries one scope sees. A known Agent's view is fixed per context window; other scopes see the live set.
   * @param scope - the viewing scope.
   * @param capture - whether this query may start a new window or append additions, as a model step's capture does.
   */
  private declarations(scope: ScopeKey | undefined, capture: boolean): ReadonlyMap<string, ToolDefinition> {
    if (scope === undefined || !this.agents.has(scope)) return this.liveDeclarations()
    // Agents enter `agents` only from typed Agent payloads.
    const agent = scope as Agent
    const view = this.views.get(agent)
    if (view !== undefined && !capture) return view.declared
    return this.advance(agent).declared
  }

  private liveDeclarations(): ReadonlyMap<string, ToolDefinition> {
    const live = this.live()
    if (this.exceeds(live)) return new Map([[TOOL_SEARCH_NAME, this.searchTool]])
    return new Map([...live].map(([name, tool]) => [name, this.copy(tool)]))
  }

  /** Start a new window when the Session's surface content changed; otherwise append what the window admits. */
  private advance(agent: Agent): AgentView {
    const generation = agent.session.surface.contentGeneration
    const previous = this.views.get(agent)
    const live = this.visibleTo(agent)
    if (previous === undefined || previous.generation !== generation) {
      const view: AgentView = {
        generation, declared: new Map(), fingerprints: new Map(), loaded: new Set(), searching: false, catalog: '', catalogNames: new Set(),
      }
      if (this.exceeds(live)) {
        this.startSearching(view, live)
        for (const name of previous?.loaded ?? []) {
          const tool = live.get(name)
          if (tool === undefined) continue
          view.loaded.add(name)
          this.declare(view, tool)
        }
      } else {
        for (const tool of live.values()) this.declare(view, tool)
      }
      this.views.set(agent, view)
      return view
    }
    if (previous.searching) return previous
    if (this.exceeds(live)) {
      this.startSearching(previous, live)
      return previous
    }
    for (const [name, tool] of live) {
      if (!previous.declared.has(name)) this.declare(previous, tool)
    }
    return previous
  }

  private startSearching(view: AgentView, live: ReadonlyMap<string, LiveTool>): void {
    view.searching = true
    view.declared.set(TOOL_SEARCH_NAME, this.searchTool)
    view.catalog = this.renderCatalog(live)
    view.catalogNames = new Set(live.keys())
  }

  private declare(view: AgentView, tool: LiveTool): void {
    const copy = this.copy(tool)
    view.declared.set(copy.name, copy)
    view.fingerprints.set(copy.name, fingerprint(tool.definition))
  }

  /** The catalog: every server's tool list where the budget allows, otherwise one line with its tool count. */
  private renderCatalog(live: ReadonlyMap<string, LiveTool>): string {
    const header = [
      '## Deferred MCP tools',
      `These MCP tools are not in your tool list. Call ${TOOL_SEARCH_NAME} to add the ones you need: pass words that describe the task, or exact tool names. To list one server's tools, pass an empty query and the server's name.`,
    ].join('\n\n')
    const byServer = new Map<string, LiveTool[]>()
    for (const tool of live.values()) {
      const tools = byServer.get(tool.server) ?? []
      tools.push(tool)
      byServer.set(tool.server, tools)
    }
    const servers = [...byServer.keys()].sort(byName)
    const short = new Map(servers.map(server => [server, `- ${server}: ${byServer.get(server)?.length ?? 0} tools`]))
    const full = new Map(servers.map((server) => {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- the key comes from the map
      const lines = byServer.get(server)!.sort((a, b) => byName(a.rawName, b.rawName))
        .map(tool => tool.summary === '' ? `- ${tool.rawName}` : `- ${tool.rawName}: ${tool.summary}`)
      return [server, `### MCP server ${server}\n\n${lines.join('\n')}`]
    }))
    const otherHeading = '### Other MCP servers'
    const budget = this.config.catalogMaxTokens * CHARS_PER_TOKEN
    let size = header.length + otherHeading.length + [...short.values()].reduce((sum, line) => sum + line.length + 1, 0)
    const listed = new Set<string>()
    // Smaller lists first, so the budget lists as many servers in full as it can.
    for (const server of [...servers].sort((a, b) => (full.get(a)?.length ?? 0) - (full.get(b)?.length ?? 0) || byName(a, b))) {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- both maps cover every server
      const grown = size - short.get(server)!.length - 1 + full.get(server)!.length + 2
      if (grown > budget) continue
      size = grown
      listed.add(server)
    }
    const others = servers.filter(server => !listed.has(server))
    return [
      header,
      // oxlint-disable-next-line typescript/no-non-null-assertion -- both maps cover every server
      ...servers.filter(server => listed.has(server)).map(server => full.get(server)!),
      // oxlint-disable-next-line typescript/no-non-null-assertion -- both maps cover every server
      ...others.length === 0 ? [] : [`${otherHeading}\n\n${others.map(server => short.get(server)!).join('\n')}`],
    ].join('\n\n')
  }

  private catalogText(scope: ScopeKey | undefined): string {
    const view = scope === undefined ? undefined : this.views.get(scope)
    if (view !== undefined) return view.searching ? view.catalog : ''
    const live = this.live()
    return this.exceeds(live) ? this.renderCatalog(live) : ''
  }

  /** The changes since an Agent's window fixed its declarations and catalog, bounded like the catalog. */
  private changesText(scope: ScopeKey | undefined): string {
    const view = scope === undefined ? undefined : this.views.get(scope)
    if (view === undefined || scope === undefined) return ''
    const live = this.visibleTo(scope)
    const lines: string[] = []
    for (const [name, declaredPrint] of view.fingerprints) {
      const tool = live.get(name)
      if (tool === undefined) lines.push(`- ${name} was removed; calls to it fail.`)
      else if (fingerprint(tool.definition) !== declaredPrint) lines.push(`- ${name} changed; its definition in your tool list is out of date.`)
    }
    if (view.searching) {
      for (const name of live.keys()) {
        if (!view.catalogNames.has(name) && !view.declared.has(name)) lines.push(`- ${name} was added; ${TOOL_SEARCH_NAME} finds it.`)
      }
      for (const name of view.catalogNames) {
        if (!live.has(name) && !view.declared.has(name)) lines.push(`- ${name} is no longer offered.`)
      }
    }
    if (lines.length === 0) return ''
    lines.sort(byName)
    const header = '## MCP tool changes\n\nThese MCP tool changes take full effect when the context is next compacted:'
    const budget = this.config.catalogMaxTokens * CHARS_PER_TOKEN
    let size = header.length
    let shown = 0
    for (const line of lines) {
      if (size + line.length + 1 > budget) break
      size += line.length + 1
      shown++
    }
    const rest = lines.length - shown
    return [header, '', ...lines.slice(0, shown), ...rest > 0 ? [`- ${rest} more changes.`] : []].join('\n')
  }

  /** Resolve one exact name: a public name, or a raw name that only one candidate server offers. */
  private exact(token: string, candidates: readonly LiveTool[]): LiveTool | undefined {
    const byPublic = candidates.find(tool => tool.definition.name === token)
    if (byPublic !== undefined) return byPublic
    const byRaw = candidates.filter(tool => tool.rawName === token)
    return byRaw.length === 1 ? byRaw[0] : undefined
  }

  /** Run one `tool_search` call for an Agent and add the selected tools to its view. */
  private search(query: string, server: string | undefined, page: number, agent: Agent | undefined): string {
    if (agent === undefined) throw new Error(`${TOOL_SEARCH_NAME} requires an agent`)
    this.agents.add(agent)
    const view = this.advance(agent)
    const live = this.visibleTo(agent)
    const servers = new Set([...live.values()].map(tool => tool.server))
    if (server !== undefined && !servers.has(server)) {
      const names = [...servers].sort(byName)
      throw new ToolArgsError([`server: no MCP server named "${server}" has deferred tools; servers: ${names.join(', ') || '(none)'}`])
    }
    const candidates = [...live.values()].filter(tool => server === undefined || tool.server === server)
    const text = query.trim()
    const tokens = text.split(/[\s,]+/).filter(token => token.length > 0)
    const exact = tokens.map(token => this.exact(token, candidates))
    if (tokens.length > 0 && exact.every(tool => tool !== undefined)) {
      return this.add(view, exact).join('\n')
    }
    let hits: LiveTool[]
    if (text === '') {
      if (server === undefined) throw new ToolArgsError(['query: pass words or tool names, or pass server to list its tools'])
      hits = candidates.sort((a, b) => byName(a.rawName, b.rawName))
    } else {
      const include = new Set(candidates.map(tool => tool.definition.name))
      // oxlint-disable-next-line typescript/no-non-null-assertion -- hits come from the live index
      hits = this.index().search(text, id => include.has(id)).map(hit => live.get(hit.id)!)
    }
    if (hits.length === 0) {
      return `No deferred MCP tool matches "${text}"${server === undefined ? '' : ` on MCP server ${server}`}.`
    }
    const pages = Math.ceil(hits.length / this.config.pageSize)
    if (page < 1) throw new ToolArgsError(['page: pages start at 1'])
    if (page > pages) throw new ToolArgsError([`page: the results have ${pages} page${pages === 1 ? '' : 's'}`])
    const start = (page - 1) * this.config.pageSize
    const shown = hits.slice(start, start + this.config.pageSize)
    const added = text !== '' && page === 1 ? this.add(view, hits.slice(0, this.config.loadLimit)) : []
    const range = `Matches ${start + 1}-${start + shown.length} of ${hits.length}${pages > 1 ? ` (page ${page} of ${pages})` : ''}.`
    return [
      ...added,
      `${range} Add a match to your tool list by calling ${TOOL_SEARCH_NAME} with its exact name.`,
      ...shown.map((tool) => {
        const mark = view.declared.has(tool.definition.name) ? ' (in your tool list)' : ''
        return tool.summary === '' ? `- ${tool.definition.name}${mark}` : `- ${tool.definition.name}${mark}: ${tool.summary}`
      }),
    ].join('\n')
  }

  /** Declare tools for an Agent's later steps and describe what changed. */
  private add(view: AgentView, tools: readonly LiveTool[]): string[] {
    const added: string[] = []
    const present: string[] = []
    for (const tool of new Set(tools)) {
      const { name } = tool.definition
      view.loaded.add(name)
      if (view.declared.has(name)) {
        present.push(name)
        continue
      }
      this.declare(view, tool)
      added.push(name)
    }
    return [
      ...added.length > 0 ? [`Added to your tool list: ${added.join(', ')}.`] : [],
      ...present.length > 0 ? [`Already in your tool list: ${present.join(', ')}.`] : [],
    ]
  }
}
