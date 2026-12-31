/**
 * A project's own MCP servers: reading `<projectRoot>/.dsh/mcp.json`, the definition digest that trust is granted
 * to, converting a Claude Code `.mcp.json` for import, and the MCP manager entry a trusted server registers.
 * @module @deepseek-ai/dsh-capability-library/src/project-mcp
 */

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import { SERVER_NAME_PATTERN } from '@deepseek-ai/dsh-mcp-client'
import type { McpServerRegistration } from '@deepseek-ai/dsh-mcp-manager'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { claudeMcpFile, PROJECT_MCP_VERSION, projectMcpFile } from './spec.ts'
import { codeOf, sorted, writeJsonFile } from './shared-layer.ts'
import type { ProjectMcpDefinitionHash, ProjectMcpServerDefinition } from './types.ts'

/** Path of a project's MCP server file below its root. */
export const PROJECT_MCP_PATH = ['.dsh', 'mcp.json'] as const

/** Path of a Claude Code project MCP file below its root, which an import reads. */
export const CLAUDE_MCP_PATH = ['.mcp.json'] as const

/** A well-formed `${credential:REF}` template token. */
const CREDENTIAL_TOKEN = /^\$\{credential:[A-Za-z_][A-Za-z0-9_]*\}$/
/** Any `${…}` occurrence, well-formed or not. */
const TEMPLATE_OCCURRENCE = /\$\{[^}]*\}/g

/** One parsed server: its definition and the digest of its canonical form. */
export interface ProjectMcpServer {
  readonly definition: ProjectMcpServerDefinition
  readonly hash: ProjectMcpDefinitionHash
}

/**
 * The project MCP file of a project root.
 * @param projectRoot - absolute project root.
 * @returns the absolute file path.
 */
export function projectMcpPath(projectRoot: string): string {
  return join(projectRoot, ...PROJECT_MCP_PATH)
}

/**
 * The Claude Code MCP file of a project root.
 * @param projectRoot - absolute project root.
 * @returns the absolute file path.
 */
export function claudeMcpPath(projectRoot: string): string {
  return join(projectRoot, ...CLAUDE_MCP_PATH)
}

/**
 * Read a project's MCP servers. A missing file defines none.
 * @param path - the project MCP file.
 * @returns servers by name, in file order.
 * @throws RemoteError `capability-library/invalid-project-mcp` when the file is unreadable, not JSON, fails its schema,
 * names an invalid `serverName`, or holds a `${…}` occurrence that is not a credential template.
 */
export async function readProjectMcp(path: string): Promise<Map<string, ProjectMcpServer>> {
  const json = await readJson(path)
  if (json === undefined) return new Map()
  const parsed = projectMcpFile.safeParse(json)
  if (!parsed.success) throw invalid(path, parsed.error.issues.map(issue => `${issue.path.join('.') || '(root)'}: ${issue.message}`).join('; '))
  const servers = new Map<string, ProjectMcpServer>()
  for (const [name, server] of Object.entries(parsed.data.servers)) {
    if (!SERVER_NAME_PATTERN.test(name)) throw invalid(path, `"${name}" is not a valid MCP server name`)
    const definition: ProjectMcpServerDefinition = server.transport === 'stdio'
      ? { transport: 'stdio', command: server.command, args: server.args, env: server.env, ...server.cwd === undefined ? {} : { cwd: server.cwd } }
      : { transport: 'streamable-http', url: server.url, headers: server.headers }
    const misplaced = templateValues(definition).find(([, value]) => !templatesValid(value))
    if (misplaced !== undefined) {
      throw invalid(path, `servers.${name}.${misplaced[0]}: only \${credential:REF} templates are accepted`)
    }
    servers.set(name, { definition, hash: definitionHash(definition) })
  }
  return servers
}

/**
 * The digest trust is granted to: SHA-256 of the definition's JSON with keys in code-point order.
 * @param definition - one server definition.
 * @returns the digest in `sha256:<hex>` form.
 */
export function definitionHash(definition: ProjectMcpServerDefinition): ProjectMcpDefinitionHash {
  return brandString<ProjectMcpDefinitionHash>(`sha256:${createHash('sha256').update(canonicalJson(definition)).digest('hex')}`)
}

/**
 * The MCP manager entry of a trusted server. A stdio server runs in its `cwd` resolved against the project root, or
 * in the project root.
 * @param definition - the server definition.
 * @param projectRoot - absolute project root.
 * @returns the registration the manager validates and mounts.
 */
export function managerEntry(definition: ProjectMcpServerDefinition, projectRoot: string): McpServerRegistration {
  if (definition.transport === 'stdio') {
    return {
      transport: 'stdio',
      command: definition.command,
      args: [...definition.args],
      env: { ...definition.env },
      cwd: resolve(projectRoot, definition.cwd ?? '.'),
    }
  }
  return { transport: 'streamable-http', url: definition.url, headers: { ...definition.headers } }
}

/**
 * One line that names what a server runs: its command and arguments, or its endpoint.
 * @param definition - the server definition.
 * @returns the summary.
 */
export function definitionSummary(definition: ProjectMcpServerDefinition): string {
  return definition.transport === 'stdio' ? [definition.command, ...definition.args].join(' ') : definition.url
}

/** A Claude Code server converted for `.dsh/mcp.json`, or the reason it cannot be. */
export type ClaudeConversion =
  | { readonly kind: 'converted'; readonly definition: ProjectMcpServerDefinition }
  | { readonly kind: 'skipped'; readonly reason: string }

/**
 * Read a Claude Code `.mcp.json` and convert each server. A missing file holds none.
 * @param path - the Claude Code file.
 * @returns conversions by server name, in file order.
 * @throws RemoteError `capability-library/invalid-project-mcp` when the file is unreadable, not JSON, or lacks a
 * `mcpServers` object.
 */
export async function readClaudeMcp(path: string): Promise<Map<string, ClaudeConversion>> {
  const json = await readJson(path)
  if (json === undefined) return new Map()
  const parsed = claudeMcpFile.safeParse(json)
  if (!parsed.success) throw invalid(path, parsed.error.issues.map(issue => `${issue.path.join('.') || '(root)'}: ${issue.message}`).join('; '))
  const conversions = new Map<string, ClaudeConversion>()
  for (const [name, server] of Object.entries(parsed.data.mcpServers)) {
    conversions.set(name, convertClaude(name, server))
  }
  return conversions
}

function convertClaude(name: string, server: {
  type?: string | undefined
  command?: string | undefined
  args?: string[] | undefined
  env?: Record<string, string> | undefined
  url?: string | undefined
  headers?: Record<string, string> | undefined
}): ClaudeConversion {
  if (!SERVER_NAME_PATTERN.test(name)) return { kind: 'skipped', reason: 'the name is not a valid MCP server name' }
  const type = server.type ?? (server.command === undefined ? 'http' : 'stdio')
  let definition: ProjectMcpServerDefinition
  if (type === 'stdio') {
    if (server.command === undefined || server.command === '') return { kind: 'skipped', reason: 'a stdio server needs a command' }
    definition = { transport: 'stdio', command: server.command, args: server.args ?? [], env: server.env ?? {} }
  } else if (type === 'http') {
    if (server.url === undefined || !URL.canParse(server.url) || !/^https?:$/.test(new URL(server.url).protocol)) {
      return { kind: 'skipped', reason: 'an HTTP server needs an http or https URL' }
    }
    definition = { transport: 'streamable-http', url: server.url, headers: server.headers ?? {} }
  } else {
    return { kind: 'skipped', reason: `the ${type} transport is not supported; use stdio or http` }
  }
  if (templateValues(definition).some(([, value]) => !templatesValid(value))) {
    return { kind: 'skipped', reason: 'it uses environment variable expansion; replace each ${…} with a ${credential:REF} template' }
  }
  return { kind: 'converted', definition }
}

/**
 * Write a project's MCP servers through a temporary sibling and a rename, with server names sorted.
 * @param path - the project MCP file.
 * @param servers - every server the file holds afterwards.
 */
export async function writeProjectMcp(path: string, servers: ReadonlyMap<string, ProjectMcpServerDefinition>): Promise<void> {
  await writeJsonFile(path, { version: PROJECT_MCP_VERSION, servers: sorted(Object.fromEntries(servers)) })
}

/** Every string a template may appear in, with its field path. */
function templateValues(definition: ProjectMcpServerDefinition): [string, string][] {
  if (definition.transport === 'stdio') {
    return [
      ['command', definition.command],
      ...definition.args.map((value, index): [string, string] => [`args.${String(index)}`, value]),
      ...Object.entries(definition.env).map(([key, value]): [string, string] => [`env.${key}`, value]),
      ...definition.cwd === undefined ? [] : [['cwd', definition.cwd] as [string, string]],
    ]
  }
  return [['url', definition.url], ...Object.entries(definition.headers).map(([key, value]): [string, string] => [`headers.${key}`, value])]
}

function templatesValid(value: string): boolean {
  return [...value.matchAll(TEMPLATE_OCCURRENCE)].every(match => CREDENTIAL_TOKEN.test(match[0]))
}

/**
 * JSON with object keys in code-point order at every depth.
 * @param value - a JSON value.
 * @returns the same text for equal values.
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

async function readJson(path: string): Promise<unknown> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return undefined
    throw invalid(path, `cannot read the file: ${String(error)}`)
  }
  try {
    return JSON.parse(text)
  } catch (error) {
    throw invalid(path, `the file is not JSON: ${(error as SyntaxError).message}`)
  }
}

function invalid(path: string, reason: string): RemoteError {
  return new RemoteError(
    'capability-library/invalid-project-mcp',
    `capability-library: ${path} is invalid: ${reason}. Fix or delete the file.`,
    { path, reason },
  )
}
