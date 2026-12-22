/**
 * Reads the MCP servers that other agents on this computer have configured for the user, or that a pasted text
 * defines, and turns one into the draft of the library's server form. The files are only read.
 * @module @deepseek-ai/dsh-capability-library/src/agent-mcp
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { emptyDraft, type DraftRow, type ServerDraft } from '@deepseek-ai/dsh-mcp-manager/server-form'
import { parse as parseToml } from 'smol-toml'
import { z } from 'zod'
import { endpointLine, endpointName, secretLike, serverKey, type McpEndpoint } from './mcp-endpoint.ts'
import type { AgentMcpServer } from './types.ts'

/** One agent's user-wide configuration file and the object in it that holds the servers. */
interface AgentFile {
  readonly agent: string
  readonly path: readonly string[]
  readonly key: string
  readonly toml?: true
}

const text = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]).transform(String))
/** The fields agents use for a server. Each has its own spelling of the URL and the environment. */
const serverEntry = z.object({
  type: z.string().optional(),
  transport: z.string().optional(),
  command: z.union([z.string(), z.array(z.string())]).optional(),
  args: z.array(z.string()).optional(),
  env: text.optional(),
  environment: text.optional(),
  cwd: z.string().optional(),
  url: z.string().optional(),
  httpUrl: z.string().optional(),
  serverUrl: z.string().optional(),
  headers: text.optional(),
  http_headers: text.optional(),
  env_http_headers: z.record(z.string(), z.string()).optional(),
  bearer_token_env_var: z.string().optional(),
})
const serverMap = z.record(z.string(), z.unknown())

/** One server of another agent, with the values its file holds. */
export interface FoundMcpServer extends McpEndpoint {
  readonly agent: string
  readonly name: string
  readonly env: Readonly<Record<string, string>>
  readonly headers: Readonly<Record<string, string>>
  readonly cwd: string
  /** The server speaks a protocol the MCP manager does not. */
  readonly unsupported: boolean
}

/** Servers of other agents, and files that hold no readable configuration. */
export interface AgentMcpSearch {
  readonly servers: readonly FoundMcpServer[]
  readonly unreadable: readonly { readonly agent: string; readonly path: string }[]
}

/** Where desktop applications keep their data, from the home folder. */
function applicationData(platform: NodeJS.Platform): readonly string[] {
  if (platform === 'darwin') return ['Library', 'Application Support']
  return platform === 'win32' ? ['AppData', 'Roaming'] : ['.config']
}

function agentFiles(platform: NodeJS.Platform): readonly AgentFile[] {
  const application = applicationData(platform)
  return [
    { agent: 'Claude Code', path: ['.claude.json'], key: 'mcpServers' },
    { agent: 'Claude', path: [...application, 'Claude', 'claude_desktop_config.json'], key: 'mcpServers' },
    { agent: 'Codex', path: ['.codex', 'config.toml'], key: 'mcp_servers', toml: true },
    { agent: 'Cursor', path: ['.cursor', 'mcp.json'], key: 'mcpServers' },
    { agent: 'VS Code', path: [...application, 'Code', 'User', 'mcp.json'], key: 'servers' },
    { agent: 'Gemini CLI', path: ['.gemini', 'settings.json'], key: 'mcpServers' },
    { agent: 'Antigravity', path: ['.gemini', 'config', 'mcp_config.json'], key: 'mcpServers' },
    { agent: 'GitHub Copilot', path: ['.copilot', 'mcp-config.json'], key: 'mcpServers' },
    { agent: 'Windsurf', path: ['.codeium', 'windsurf', 'mcp_config.json'], key: 'mcpServers' },
    { agent: 'OpenCode', path: ['.config', 'opencode', 'opencode.json'], key: 'mcp' },
    { agent: 'Qwen Code', path: ['.qwen', 'settings.json'], key: 'mcpServers' },
    { agent: 'Kimi', path: ['.kimi', 'mcp.json'], key: 'mcpServers' },
    { agent: 'Kiro', path: ['.kiro', 'settings', 'mcp.json'], key: 'mcpServers' },
    { agent: 'Factory Droid', path: ['.factory', 'mcp.json'], key: 'mcpServers' },
    { agent: 'Zed', path: ['.config', 'zed', 'settings.json'], key: 'context_servers' },
  ]
}

/**
 * Read every known agent's configured servers.
 * @param home - the user's home directory.
 * @param platform - the operating system, which decides where desktop applications keep their settings.
 * @returns the servers in agent and file order. A missing file holds none.
 */
export async function findAgentMcp(home: string, platform: NodeJS.Platform = process.platform): Promise<AgentMcpSearch> {
  const servers: FoundMcpServer[] = []
  const unreadable: { agent: string; path: string }[] = []
  for (const file of agentFiles(platform)) {
    const path = join(home, ...file.path)
    let content: string
    try {
      content = await readFile(path, 'utf8')
    } catch (_absent) {
      // The agent is not installed or has no configuration of its own.
      continue
    }
    try {
      servers.push(...readServers(file, content))
    } catch (_invalid) {
      // The parser's message can quote the file, which holds secrets; the caller shows only the path.
      unreadable.push({ agent: file.agent, path })
    }
  }
  return { servers, unreadable }
}

function readServers(file: AgentFile, content: string): FoundMcpServer[] {
  if (content.trim() === '') return []
  const root = z.record(z.string(), z.unknown()).parse(file.toml === true ? parseToml(content) : parsedJson(content))
  return Object.entries(serverMap.parse(root[file.key] ?? {})).flatMap(([name, raw]) => {
    const entry = serverEntry.safeParse(raw)
    const server = entry.success ? readServer(file.agent, name, entry.data) : undefined
    return server === undefined ? [] : [server]
  })
}

function readServer(agent: string, name: string, entry: z.infer<typeof serverEntry>): FoundMcpServer | undefined {
  const [command = '', ...lead] = typeof entry.command === 'string' ? [entry.command] : entry.command ?? []
  const shared = { agent, name, cwd: entry.cwd ?? '', env: entry.env ?? entry.environment ?? {} }
  if (command !== '') {
    return { ...shared, transport: 'stdio', command, args: [...lead, ...entry.args ?? []], url: '', headers: {}, unsupported: false }
  }
  const url = entry.httpUrl ?? entry.serverUrl ?? entry.url
  if (url === undefined) return undefined
  const kind = (entry.type ?? entry.transport ?? '').toLowerCase()
  // Gemini CLI and its forks name a Streamable HTTP endpoint `httpUrl` and reserve `url` for the older protocol.
  const sse = kind === 'sse' || entry.httpUrl === undefined && ['Gemini CLI', 'Qwen Code'].includes(agent) && kind !== 'http'
  const headers = {
    ...entry.headers, ...entry.http_headers,
    ...Object.fromEntries(Object.entries(entry.env_http_headers ?? {}).map(([header, variable]) => [header, `\${${variable}}`])),
    ...entry.bearer_token_env_var === undefined ? {} : { Authorization: `Bearer \${${entry.bearer_token_env_var}}` },
  }
  return { ...shared, transport: 'streamable-http', command: '', args: [], url, env: {}, headers, unsupported: sse || /\/sse\/?$/.test(url) }
}

/** Objects that hold the servers by name in the files agents read and READMEs quote. */
const SERVER_KEYS = ['mcpServers', 'mcp_servers', 'servers', 'context_servers', 'mcp']

/** A pasted text that defines no MCP server. */
export class McpConfigTextError extends /* plain-error: contained in the library, which reports a coded error or a reason. */ Error {}

/**
 * Read the servers a pasted text defines: a whole configuration file, its map of servers, one named entry without the
 * braces around it, or the fields of a single server, in JSON or in Codex's TOML.
 * @param content - the text.
 * @returns the servers in the text's order; one without a name is named after its program or host.
 * @throws {McpConfigTextError} when the text defines none.
 */
export function readMcpConfigText(content: string): readonly FoundMcpServer[] {
  const root = parsedText(content.trim())
  if (root === undefined) throw new McpConfigTextError('the text is neither JSON nor TOML')
  const servers = serversIn(root)
  if (servers.length === 0) throw new McpConfigTextError('the text defines no MCP server')
  return servers
}

function parsedJson(content: string): unknown {
  const value: unknown = JSON.parse(plainJson(content))
  return value
}

function parsedText(content: string): Readonly<Record<string, unknown>> | undefined {
  // A README often quotes one `"name": { … }` entry without the braces around it.
  const readings = [() => parsedJson(content), () => parsedJson(`{${content}}`), () => parseToml(content)]
  for (const read of readings) {
    let value: unknown
    try {
      value = read()
    } catch (_otherSyntax) {
      // The text is in one of the other forms, or in none.
      continue
    }
    const root = serverMap.safeParse(value)
    if (root.success) return root.data
  }
  return undefined
}

function serversIn(root: Readonly<Record<string, unknown>>): readonly FoundMcpServer[] {
  const single = serverEntry.safeParse(root)
  if (single.success) {
    const server = readServer('', '', single.data)
    if (server !== undefined) return [{ ...server, name: endpointName(server) }]
  }
  for (const key of SERVER_KEYS) {
    const nested = serverMap.safeParse(root[key])
    if (nested.success) return serversIn(nested.data)
  }
  return Object.entries(root).flatMap(([name, raw]) => {
    const entry = serverEntry.safeParse(raw)
    const server = entry.success ? readServer('', name, entry.data) : undefined
    return server === undefined ? [] : [server]
  })
}

/** JSON without the comments and trailing commas that editors accept in their settings files. */
function plainJson(content: string): string {
  return content.replace(/^\uFEFF/, '')
    .replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_match, quoted: string | undefined) => quoted ?? '')
    .replace(/("(?:[^"\\]|\\.)*")|,(?=\s*[}\]])/g, (_match, quoted: string | undefined) => quoted ?? '')
}

/** Stand-ins that READMEs write where the user's own value goes. */
const PLACEHOLDER = /^(?:<[^>]*>|\[[^\]]*\]|\{[^}]*\}|x{3,}|.*\*{3,}.*|\.{3}|…|your\b.*|(?:[A-Z]+_)*YOUR_.*)$/i

/** Whether a value stands for one the text does not hold. */
function unfilled(value: string): boolean {
  return PLACEHOLDER.test(value) || value.search(VARIABLE) !== -1
}

/**
 * List the values of a pasted server that only the user can enter.
 * @param server - the server.
 * @param env - variables that a value may name.
 * @returns the variables and headers that hold a stand-in or name a variable that is not set.
 */
export function neededMcpValues(server: FoundMcpServer, env: Readonly<Record<string, string | undefined>>): readonly string[] {
  return Object.entries({ ...server.env, ...server.headers }).filter(([, value]) => (
    PLACEHOLDER.test(value.replace(/^Bearer\s+/i, ''))
    || [...value.matchAll(VARIABLE)].some(([, variable = '', fallback]) => env[variable] === undefined && fallback === undefined)
  )).map(([key]) => key)
}

/**
 * Turn a pasted server into a form draft for the user to complete. Values that name a variable or that only stand for
 * the user's own are left empty and marked as secret, so the form asks for them.
 * @param server - the server.
 * @param name - the `serverName` to propose.
 * @returns the draft.
 */
export function pastedMcpDraft(server: FoundMcpServer, name: string): ServerDraft {
  const emptied = (values: Readonly<Record<string, string>>): Record<string, string> =>
    Object.fromEntries(Object.entries(values).filter(([, value]) => !unfilled(value.replace(/^Bearer\s+/i, ''))))
  const draft = agentMcpDraft({ ...server, env: emptied(server.env), headers: emptied(server.headers) }, name)
  const missing = (values: Readonly<Record<string, string>>): DraftRow[] =>
    Object.keys(values).filter(key => !(key in emptied(values))).map(key => ({ key, value: '', secret: true }))
  const headers = missing(server.headers)
  const token = headers.find(({ key }) => key.toLowerCase() === 'authorization' && /^Bearer\s/i.test(server.headers[key] ?? ''))
  return {
    ...draft, env: [...draft.env, ...missing(server.env)], headers: [...draft.headers, ...headers.filter(row => row !== token)],
    ...token === undefined ? {} : { auth: 'token' },
  }
}

/**
 * List a found server without its secrets.
 * @param server - the server.
 * @param configured - names of configured servers by {@link serverKey}.
 * @param taken - every name a server already holds.
 * @returns the view.
 */
export function agentMcpView(server: FoundMcpServer, configured: ReadonlyMap<string, string>, taken: ReadonlySet<string>): AgentMcpServer {
  const same = configured.get(serverKey(server))
  const existing = same !== undefined || taken.has(server.name) ? { name: same ?? server.name, same: same !== undefined } : undefined
  return {
    agent: server.agent, name: server.name, transport: server.transport, endpoint: endpointLine(server),
    ...server.unsupported ? { unsupported: true } : {}, ...existing === undefined ? {} : { existing },
  }
}

/** `${NAME}`, `${env:NAME}`, or `${NAME:-default}`, as agents write a variable in a value. */
const VARIABLE = /\$\{(?:env:)?([\w:]+?)(?::-([^}]*))?\}/g

/** A value that names an environment variable the library's process does not have. */
export class MissingVariableError extends /* plain-error: contained in the library, which reports a coded error or a reason. */ Error {
  /** @param variable - the variable. */
  constructor(readonly variable: string) {
    super(`it uses the environment variable ${variable}, which is not set`)
  }
}

/**
 * Turn a found server into a form draft. Values that look like secrets become secret rows, which the save stores in
 * the credentials service.
 * @param server - the server.
 * @param name - the `serverName` to save it under.
 * @param env - variables that `${NAME}` and `${env:NAME}` in a value stand for; without it, values stay as written.
 * @returns the draft.
 * @throws {MissingVariableError} when a value names a variable that is not set and has no default.
 */
export function agentMcpDraft(server: FoundMcpServer, name: string, env?: Readonly<Record<string, string | undefined>>): ServerDraft {
  const expand = (value: string): string => {
    if (env === undefined) return value
    return value.replace(VARIABLE, (_match, variable: string, fallback: string | undefined) => {
      const found = env[variable] ?? fallback
      if (found === undefined) throw new MissingVariableError(variable)
      return found
    })
  }
  const rows = (values: Readonly<Record<string, string>>): DraftRow[] => Object.entries(values).map(([key, raw]) => {
    const value = expand(raw)
    return { key, value, secret: secretLike(key, value) }
  })
  if (server.transport === 'stdio') {
    return {
      ...emptyDraft(), name, transport: 'stdio', command: expand(server.command), args: server.args.map(expand),
      env: rows(server.env), cwd: expand(server.cwd),
    }
  }
  const authorization = Object.entries(server.headers).find(([key]) => key.toLowerCase() === 'authorization')
  const bearer = authorization === undefined ? null : /^Bearer\s+(\S+)$/i.exec(expand(authorization[1]))
  const headers = Object.fromEntries(Object.entries(server.headers).filter(([key]) => bearer === null || key !== authorization?.[0]))
  return {
    ...emptyDraft(), name, url: expand(server.url), headers: rows(headers),
    ...bearer?.[1] === undefined ? {} : { auth: 'token', token: bearer[1] },
  }
}

/**
 * Make a name the MCP manager accepts and nothing holds.
 * @param name - the preferred name.
 * @param taken - names in use.
 * @returns the name, shortened, with other characters replaced, and with a number when taken.
 */
export function freeServerName(name: string, taken: ReadonlySet<string>): string {
  const fold = (value: string): string => value.toUpperCase().replace(/[^A-Z0-9]/g, '_')
  const used = new Set([...taken].map(fold))
  const base = name.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28) || 'server'
  if (!used.has(fold(base))) return base
  let suffix = 2
  while (used.has(fold(`${base}-${String(suffix)}`))) suffix++
  return `${base}-${String(suffix)}`
}
