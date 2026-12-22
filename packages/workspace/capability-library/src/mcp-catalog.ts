/**
 * The MCP servers the library offers: featured servers checked by hand, a shipped list of popular ones, and the
 * search of the official MCP registry. Ranking and the conversion of registry records follow magpie's
 * `internal/library/market.go` (MIT, Copyright (c) 2026 yetone), which also compiled both shipped lists.
 * @module @deepseek-ai/dsh-capability-library/src/mcp-catalog
 */

import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { serverKey } from './mcp-endpoint.ts'
import { launchLine, PLACEHOLDER, registryPackage, registryRemote, type RegistryVariable } from './mcp-launch.ts'
import { readWeb, WebReadError } from './web-source.ts'
import type { McpCatalogEntry, McpCatalogInput, McpCatalogValue } from './types.ts'

/** Where the registry is and how long a search may take. */
export interface McpCatalogOptions {
  /** The registry's origin. */
  readonly url: string
  readonly timeoutMs: number
  readonly signal: AbortSignal
}

const registryServer = z.object({
  name: z.string().min(1),
  title: z.string().optional(),
  description: z.string().optional(),
  websiteUrl: z.string().optional(),
  repository: z.object({ url: z.string().optional() }).optional(),
  icons: z.array(z.object({ src: z.string() })).optional(),
  remotes: z.array(registryRemote).optional(),
  packages: z.array(registryPackage).optional(),
  stars: z.number().optional(),
})
type RegistryServer = z.infer<typeof registryServer>

const REGISTRY_META = 'io.modelcontextprotocol.registry/official'
/** A search page; records are validated one by one so that a malformed one does not hide the others. */
const registryPage = z.object({
  servers: z.array(z.object({
    server: z.unknown(),
    _meta: z.record(z.string(), z.object({ status: z.string().optional() })).optional(),
  })),
})

const featuredServer = z.object({
  id: z.string(), title: z.string(), publisher: z.string(), icon: z.string(), homepage: z.string(), description: z.string(),
  translations: z.record(z.string(), z.string()), signIn: z.boolean().default(false),
  launch: z.discriminatedUnion('transport', [
    z.object({ transport: z.literal('stdio'), command: z.string(), args: z.array(z.string()), env: z.record(z.string(), z.string()).default({}) }),
    z.object({ transport: z.literal('streamable-http'), url: z.string(), headers: z.record(z.string(), z.string()).default({}) }),
  ]),
  inputs: z.array(z.object({
    key: z.string(), where: z.enum(['env', 'header', 'arg']), label: z.string(), description: z.string().optional(),
    placeholder: z.string().optional(), format: z.string().optional(),
    secret: z.boolean().default(false), required: z.boolean().default(false),
  })).default([]),
})

/** The registry searches names only, one page at a time. */
const REGISTRY_LIMIT = 100
const MAX_REGISTRY_BYTES = 8 << 20

/** Lists and searches MCP servers. */
export class McpCatalog {
  private shipped: Promise<readonly McpCatalogEntry[]> | undefined

  /** @param options - the registry and its deadline. */
  constructor(private readonly options: McpCatalogOptions) {}

  /**
   * List featured and popular servers, or those a query matches with what the registry finds for it.
   * @param query - words of a name, publisher, package, or description; empty lists every shipped server.
   * @returns the servers, best match first, with the message of a refused registry search.
   */
  async search(query: string): Promise<McpCatalogValue> {
    const shipped = await (this.shipped ??= readShipped())
    const wanted = query.trim().toLowerCase()
    if (wanted === '') return { servers: shipped }
    const matching = shipped.flatMap((server) => {
      const score = shippedScore(server, wanted)
      return score === 0 ? [] : [{ server, score }]
    }).sort((left, right) => right.score - left.score).map(({ server }) => server)
    if (wanted.length < 2) return { servers: matching }
    try {
      const seen = new Set(matching.map(keyOf))
      const found = (await this.searchRegistry(wanted)).filter((server) => {
        const key = keyOf(server)
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      // A registry server with the wanted name goes before a shipped one that only mentions it.
      const merged = [...matching, ...found].map(server => ({ server, rank: matchRank(server, wanted) }))
      return { servers: merged.sort((left, right) => right.rank - left.rank).map(({ server }) => server) }
    } catch (error) {
      if (!(error instanceof WebReadError)) throw error
      return { servers: matching, failure: error.message }
    }
  }

  private async searchRegistry(query: string): Promise<McpCatalogEntry[]> {
    const parameters = new URLSearchParams({ search: query, limit: String(REGISTRY_LIMIT), version: 'latest' })
    const { timeoutMs, signal } = this.options
    const url = `${this.options.url.replace(/\/+$/, '')}/v0/servers?${parameters.toString()}`
    const text = await readWeb(url, 'application/json', { timeoutMs, signal, maxBytes: MAX_REGISTRY_BYTES })
    let rows: z.infer<typeof registryPage>['servers']
    try {
      rows = registryPage.parse(JSON.parse(text)).servers
    } catch (_unknownFormat) {
      // The registry's address may lead to a sign-in page of the network.
      throw new WebReadError('the MCP registry answered in an unknown format')
    }
    return rows.filter(row => (row._meta?.[REGISTRY_META]?.status ?? 'active') === 'active').flatMap((row) => {
      const server = registryServer.safeParse(row.server)
      const entry = server.success ? catalogEntry(server.data) : undefined
      return entry === undefined || !server.success ? [] : [{ entry, score: registryScore(server.data, entry, query) }]
    }).sort((left, right) => right.score - left.score).map(({ entry }) => entry)
  }
}

async function readShipped(): Promise<McpCatalogEntry[]> {
  const read = async (file: string): Promise<unknown> => JSON.parse(await readFile(new URL(`../data/${file}`, import.meta.url), 'utf8'))
  const featured = z.array(featuredServer).parse(await read('mcp-featured.json')).map(({ inputs, ...server }): McpCatalogEntry => ({
    ...server, name: server.id, featured: true,
    inputs: inputs.map(({ description, placeholder, format, ...input }) => ({
      ...input,
      ...description === undefined ? {} : { description },
      ...placeholder === undefined ? {} : { placeholder },
      ...format === undefined ? {} : { format },
    })),
  }))
  const seen = new Set(featured.map(keyOf))
  const names = new Set(featured.map(server => server.name))
  const popular = z.array(registryServer).parse(await read('mcp-popular.json')).flatMap((server) => {
    const entry = catalogEntry(server)
    if (entry === undefined || seen.has(keyOf(entry)) || names.has(entry.name)) return []
    seen.add(keyOf(entry))
    return [entry]
  })
  return [...featured, ...popular]
}

function keyOf(server: McpCatalogEntry): string {
  return catalogServerKey(server.launch)
}

/**
 * Key a catalog server like a configured one.
 * @param launch - what the entry starts or reaches.
 * @returns the key {@link serverKey} gives the configured server.
 */
export function catalogServerKey(launch: McpCatalogEntry['launch']): string {
  return serverKey(launch.transport === 'stdio' ? { ...launch, url: '' } : { ...launch, command: '', args: [] })
}

/** A registry record as an entry the library can add, or `undefined` when it offers no transport the manager speaks. */
function catalogEntry(server: RegistryServer): McpCatalogEntry | undefined {
  const repository = server.repository?.url ?? ''
  const owner = /^https:\/\/github\.com\/([\w.-]+)/.exec(repository)?.[1] ?? /^io\.github\.([^/]+)\//.exec(server.name)?.[1]
  const name = shortName(server.name)
  const icon = server.icons?.find(({ src }) => src.startsWith('https://'))?.src ?? (owner === undefined ? undefined : `https://github.com/${owner}.png?size=96`)
  const homepage = [server.websiteUrl, repository].find(url => url?.startsWith('https://'))
  const shared = {
    id: server.name, name, title: server.title ?? name, description: server.description ?? '', featured: false, signIn: false,
    publisher: owner ?? server.name.split('/', 1)[0]?.split('.').reverse().join('.') ?? '',
    ...icon === undefined ? {} : { icon }, ...homepage === undefined ? {} : { homepage },
    ...server.stars === undefined ? {} : { stars: server.stars },
  }
  const remote = server.remotes?.find(({ type, url }) => type === 'streamable-http' && url.startsWith('https://') && !url.includes('{'))
  if (remote !== undefined) {
    const headers: Record<string, string> = {}
    const inputs: McpCatalogInput[] = []
    for (const header of remote.headers ?? []) {
      if (header.value !== undefined && header.value !== '' && !PLACEHOLDER.test(header.value)) headers[header.name] = header.value
      else if (header.isRequired === true || header.isSecret === true) inputs.push(inputOf(header, 'header'))
    }
    return { ...shared, launch: { transport: 'streamable-http', url: remote.url, headers }, inputs }
  }
  for (const type of ['npm', 'pypi', 'oci']) {
    for (const pack of server.packages ?? []) {
      if (pack.registryType !== type || (pack.transport?.type ?? 'stdio') !== 'stdio') continue
      const line = launchLine(pack)
      if (line === undefined) continue
      const variables = (pack.environmentVariables ?? []).filter(row => row.isRequired === true || row.isSecret === true).map(row => inputOf(row, 'env'))
      return { ...shared, launch: { transport: 'stdio', command: line.command, args: line.args, env: {} }, inputs: [...variables, ...line.inputs] }
    }
  }
  return undefined
}

function inputOf(row: RegistryVariable, where: 'env' | 'header'): McpCatalogInput {
  return {
    key: row.name, where, label: row.name, secret: row.isSecret === true, required: row.isRequired === true,
    ...row.description === undefined ? {} : { description: row.description },
    ...row.value === undefined || row.value === '' ? {} : { format: row.value.replace(new RegExp(PLACEHOLDER, 'g'), '{}') },
  }
}

/** The last part of a registry name without the words every server's name carries. */
function shortName(name: string): string {
  const last = name.slice(name.lastIndexOf('/') + 1).toLowerCase()
  const bare = last.replace(/^(?:mcp-server-|server-|mcp-)/, '').replace(/(?:-mcp-server|-mcp|-server|_mcp|\.mcp)$/, '')
  return (bare === '' ? last : bare).replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|[-_]+$/g, '').slice(0, 32) || 'server'
}

/** How well a shipped server matches: a whole field, its start, one of its words, then any part of it. */
function shippedScore(server: McpCatalogEntry, query: string): number {
  const { launch } = server
  const fields = [server.name, server.title, server.id, server.publisher ?? '', launch.transport === 'stdio' ? launch.args.join(' ') : launch.url]
  const score = Math.max(...fields.map((field) => {
    const text = field.toLowerCase()
    if (text === query) return 10_000
    if (text.startsWith(query)) return 8_000
    if (hasWord(text, query)) return 7_000
    return text.includes(query) ? 6_000 : 0
  }), ...[server.description, ...Object.values(server.translations ?? {})].map((description) => {
    const text = description.toLowerCase()
    if (hasWord(text, query)) return 1_000
    // A short Latin query is part of many longer words; other scripts write no word edges to look for.
    return (query.length > 3 || /[^\u0000-\u007F]/.test(query)) && text.includes(query) ? 500 : 0
  }))
  return score > 0 && server.featured ? score + 1 : score
}

/** The kind of field a query matches, which orders shipped and registry servers together. */
function matchRank(server: McpCatalogEntry, query: string): number {
  // These entries wrap another publisher's server.
  return server.id.startsWith('ai.smithery/') ? 0 : Math.floor(shippedScore(server, query) / 1_000)
}

function hasWord(text: string, query: string): boolean {
  for (let at = text.indexOf(query); at !== -1; at = text.indexOf(query, at + query.length)) {
    if (!/[\p{L}\p{N}]$/u.test(text.slice(0, at)) && !/^[\p{L}\p{N}]/u.test(text.slice(at + query.length))) return true
  }
  return false
}

/** How well a registry record matches; one that wraps another publisher's server goes last. */
function registryScore(server: RegistryServer, entry: McpCatalogEntry, query: string): number {
  const short = server.name.slice(server.name.lastIndexOf('/') + 1).toLowerCase()
  const title = (server.title ?? '').toLowerCase()
  const named = short.includes(query) ? 40 : 0
  return (entry.name === query || title === query || short === query ? 100 : named)
    + (title.includes(query) ? 20 : 0) + ((server.description ?? '').toLowerCase().includes(query) ? 10 : 0)
    + (server.icons === undefined || server.icons.length === 0 ? 0 : 8) + (server.repository?.url === undefined ? 0 : 5)
    - (server.name.startsWith('ai.smithery/') ? 60 : 0)
}
