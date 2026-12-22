import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { McpCatalog } from '../src/mcp-catalog.ts'
import { launchLine } from '../src/mcp-launch.ts'
import { SkillCatalog } from '../src/skill-catalog.ts'

let server: Server
let url: string
let cache: string
let pages: Record<string, string>
let requests: string[]
const { signal } = new AbortController()

beforeEach(async () => {
  cache = await mkdtemp(join(tmpdir(), 'dsh-catalogs-'))
  pages = {}
  requests = []
  server = createServer((request, response) => {
    requests.push(request.url ?? '')
    const page = pages[(request.url ?? '').split('?', 1)[0] ?? '']
    response.writeHead(page === undefined ? 404 : 200)
    response.end(page)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Expected a TCP address')
  url = `http://127.0.0.1:${String(address.port)}`
})

afterEach(async () => {
  server.closeAllConnections()
  server.close()
  await rm(cache, { recursive: true, force: true })
})

/** A catalog page with its list inside a JavaScript string, as the site renders it. */
const listPage = (skills: object[]): string => `<script>push("a:{\\"x\\":1,\\"initialSkills\\":${JSON.stringify(skills).replace(/[\\"]/g, '\\$&')},\\"y\\":[]}")</script>`
const entry = (source: string, skillId: string, installs: number, more: object = {}) => ({
  source, skillId, name: skillId, installs, ...more,
})

describe('Skill catalog', () => {
  const catalog = (cacheMs = 60_000) => new SkillCatalog({ url, cache, cacheMs, timeoutMs: 5_000, signal })

  it('lists one Skill of each repository first, then trending Skills without their recent count', async () => {
    pages['/'] = listPage([entry('a/one', 'x', 9, { isOfficial: true }), entry('a/one', 'y "quoted"', 8), entry('b/two', 'z', 7), { source: 'not-a-repo', skillId: 'q', name: 'q' }])
    pages['/trending'] = listPage([entry('b/two', 'z', 3), entry('c/three', 'w', 2)])
    await expect(catalog().search('')).resolves.toEqual({ skills: [
      { id: 'a/one/x', source: 'a/one', skill: 'x', name: 'x', official: true, installs: 9 },
      { id: 'b/two/z', source: 'b/two', skill: 'z', name: 'z', official: false, installs: 7 },
      { id: 'c/three/w', source: 'c/three', skill: 'w', name: 'w', official: false },
      { id: 'a/one/y "quoted"', source: 'a/one', skill: 'y "quoted"', name: 'y "quoted"', official: false, installs: 8 },
    ] })
  })

  it('adds search results to the known Skills that match', async () => {
    pages['/'] = listPage([entry('a/one', 'pdf-tools', 9), entry('b/two', 'z', 7)])
    pages['/api/search'] = JSON.stringify({ skills: [entry('a/one', 'pdf-tools', 9), entry('d/four', 'pdf', 1)] })
    const found = await catalog().search('PDF')
    expect(found.skills.map(skill => skill.id)).toEqual(['a/one/pdf-tools', 'd/four/pdf'])
    expect(requests.at(-1)).toBe('/api/search?q=pdf&limit=200')
  })

  it('keeps listing cached Skills when the site stops answering, and says so', async () => {
    pages['/'] = listPage([entry('a/one', 'x', 9)])
    await catalog().search('')
    pages = {}
    const later = await catalog(0).search('')
    expect(later.skills.map(skill => skill.id)).toEqual(['a/one/x'])
    expect(later.failure).toContain('status 404')
    await expect(catalog().search('a/one')).resolves.toMatchObject({ skills: [{ id: 'a/one/x' }], failure: expect.stringContaining('404') as string })
  })

  it('reads descriptions once and leaves out the sentence the site writes for every Skill', async () => {
    pages['/a/one/x'] = '<meta name="description" content="Reads &amp; writes &quot;PDF&quot; files"/>'
    pages['/a/one/y'] = '<meta name="description" content="Install the y skill for a/one"/>'
    const first = catalog()
    await expect(first.describe(['a/one/x', 'a/one/y', 'a/one/gone', '../etc'])).resolves.toEqual({ 'a/one/x': 'Reads & writes "PDF" files' })
    const count = requests.length
    await expect(catalog().describe(['a/one/x', 'a/one/y'])).resolves.toEqual({ 'a/one/x': 'Reads & writes "PDF" files' })
    expect(requests).toHaveLength(count)
  })
})

describe('MCP catalog', () => {
  const catalog = () => new McpCatalog({ url, timeoutMs: 5_000, signal })

  it('lists shipped servers without contacting the registry, each once', async () => {
    const { servers } = await catalog().search('')
    expect(requests).toEqual([])
    expect(servers[0]).toMatchObject({ id: 'context7', featured: true, launch: { transport: 'streamable-http' } })
    expect(servers.length).toBeGreaterThan(200)
    expect(new Set(servers.map(server => server.id)).size).toBe(servers.length)
    for (const server of servers) {
      expect(server.name).toMatch(/^[A-Za-z0-9_-]{1,32}$/)
      expect(server.icon ?? 'https://').toMatch(/^https:\/\//)
    }
  })

  it('ranks shipped matches first and converts registry records the manager can start', async () => {
    pages['/v0/servers'] = JSON.stringify({ servers: [
      { server: { name: 'ai.smithery/linear', description: 'wrapper', remotes: [{ type: 'streamable-http', url: 'https://smithery.example/linear' }] } },
      { server: { name: 'com.example/linear-tools', title: 'Linear tools', remotes: [{ type: 'streamable-http', url: 'https://linear.example/mcp', headers: [{ name: 'Authorization', value: 'Bearer {token}', isRequired: true, isSecret: true }] }] } },
      { server: { name: 'com.example/old-linear', remotes: [{ type: 'sse', url: 'https://linear.example/sse' }] } },
      { server: { name: 'com.example/gone-linear', remotes: [{ type: 'streamable-http', url: 'https://gone.example/mcp' }] }, _meta: { 'io.modelcontextprotocol.registry/official': { status: 'deleted' } } },
      { server: { name: 'app.linear/linear', remotes: [{ type: 'streamable-http', url: 'https://mcp.linear.app/mcp/' }] } },
      { server: 'malformed' },
    ] })
    const { servers } = await catalog().search('linear')
    expect(servers[0]).toMatchObject({ id: 'linear', signIn: true })
    const live = servers.filter(server => server.id.includes('example') || server.id.includes('smithery') || server.id.includes('app.linear'))
    expect(live.map(server => server.id)).toEqual(['com.example/linear-tools', 'ai.smithery/linear'])
    expect(live[0]).toMatchObject({
      name: 'linear-tools', title: 'Linear tools', publisher: 'example.com', featured: false,
      launch: { transport: 'streamable-http', url: 'https://linear.example/mcp', headers: {} },
      inputs: [{ key: 'Authorization', where: 'header', secret: true, required: true, format: 'Bearer {}' }],
    })
  })

  it('puts a registry server with the wanted name before shipped servers that only mention it', async () => {
    pages['/v0/servers'] = JSON.stringify({ servers: [{ server: { name: 'com.example/markdown', remotes: [{ type: 'streamable-http', url: 'https://markdown.example/mcp' }] } }] })
    const { servers } = await catalog().search('markdown')
    const ids = servers.map(server => server.id)
    expect(ids.indexOf('com.example/markdown')).toBeLessThan(ids.indexOf('fetch'))
    expect(ids).toContain('fetch')
  })

  it('keeps shipped matches when the registry cannot be read', async () => {
    const found = await catalog().search('playwright')
    expect(found.servers[0]).toMatchObject({ id: 'playwright' })
    expect(found.failure).toContain('status 404')
    pages['/v0/servers'] = '<html>sign in</html>'
    await expect(catalog().search('playwright')).resolves.toMatchObject({ failure: 'the MCP registry answered in an unknown format' })
  })

  it('finds a featured server by its translated description', async () => {
    pages['/v0/servers'] = JSON.stringify({ servers: [] })
    const { servers } = await catalog().search('知识图谱')
    expect(servers.map(server => server.id)).toEqual(['memory'])
    const shipped = JSON.parse(await readFile(new URL('../data/mcp-featured.json', import.meta.url), 'utf8')) as { id: string; translations: { zh: string } }[]
    expect(shipped.every(({ translations }) => translations.zh !== '')).toBe(true)
  })
})

describe('MCP launch lines', () => {
  const named = (name: string, value: string) => ({ type: 'named', name, value })
  const positional = (value: string) => ({ type: 'positional', value })
  it.each([
    ['a plain npm package', { registryType: 'npm', identifier: '@a/server', packageArguments: [positional('mcp')] }, 'npx -y @a/server mcp'],
    ['an executable with another name', { registryType: 'npm', identifier: '@a/server', bins: ['a-mcp', 'a-cli'] }, 'npx -y --package @a/server a-mcp'],
    ['a whole npx line', { registryType: 'npm', identifier: '@a/server', runtimeArguments: [positional('-y'), positional('@a/server')] }, 'npx -y @a/server'],
    ['a plain Python package', { registryType: 'pypi', identifier: 'a-server', packageArguments: [named('--port', '1')] }, 'uvx a-server --port 1'],
    ['a Python executable with another name', { registryType: 'pypi', identifier: 'a-tool', bins: ['a-mcp'] }, 'uvx --from a-tool a-mcp'],
    ['a Python module', { registryType: 'pypi', identifier: 'a-tool', runtimeArguments: [named('-m', 'a.server')] }, 'uvx --from a-tool python -m a.server'],
    ['a container', { registryType: 'oci', identifier: 'ghcr.io/a/b:1', environmentVariables: [{ name: 'KEY', isSecret: true }] }, 'docker run -i --rm -e KEY ghcr.io/a/b:1'],
  ])('starts %s', (_what, pack, expected) => {
    const line = launchLine(pack)
    expect([line?.command, ...line?.args ?? []].join(' ')).toBe(expected)
  })

  it('refuses a line it cannot complete and container options that reach this computer', () => {
    expect(launchLine({ registryType: 'npm', identifier: 'a', bins: ['x', 'y'] })).toBeUndefined()
    expect(launchLine({ registryType: 'npm', identifier: 'a', packageArguments: [{ type: 'named', name: '--key', isRequired: true }] })).toBeUndefined()
    expect(launchLine({ registryType: 'oci', identifier: 'a', runtimeArguments: [{ ...named('-v', '/:/host'), isRequired: true }] })).toBeUndefined()
    expect(launchLine({ registryType: 'oci', identifier: 'a', runtimeArguments: [positional('--privileged')] })?.args).toEqual(['run', '-i', '--rm', 'a'])
    expect(launchLine({ registryType: 'npm', identifier: 'a', packageArguments: [{ type: 'positional', valueHint: 'folder', isRequired: true }] })?.inputs)
      .toEqual([{ key: 'arg0', where: 'arg', label: 'folder', secret: false, required: true }])
  })
})
