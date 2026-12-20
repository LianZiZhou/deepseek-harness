import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import AgentRegistry, { agentEvents, type Agent, type PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUnpublishedSession, MemorySessionDataService, registerScopedAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { ToolCallId, UserMessage } from '@deepseek-ai/dsh-llm'
import type McpServerManager from '@deepseek-ai/dsh-mcp-manager'
import type { McpManagedServerEntry } from '@deepseek-ai/dsh-mcp-manager'
import { SESSION_FORMAT_VERSION, type SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime, { type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { WorkspaceId, type Workspace } from '@deepseek-ai/dsh-workspace'
import type WorkspaceRegistry from '@deepseek-ai/dsh-workspace'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import CapabilityLibrary from '../src/index.ts'
import { mcpSource, skillDirectorySource } from '../src/sources.ts'

const tempDirs: string[] = []
afterEach(async () => {
  vi.useRealTimers()
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function tempDir(name: string): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), `dsh-capability-${name}-`)))
  tempDirs.push(dir)
  return dir
}

interface World {
  ctx: Context
  library: CapabilityLibrary
  workspace: Workspace
  root: string
}

/** A tool that answers with its own name. */
function tool(name: string): ToolDefinition {
  return {
    name,
    description: name,
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    execute: () => Promise.resolve(name),
  }
}

/** Boot the library over a memory private layer, one git project registered as a Workspace, and an MCP manager double. */
interface SetupOptions {
  pool?: MemoryMediaPool
  root?: string
  servers?: Record<string, Partial<McpManagedServerEntry>>
}

async function setup(options: SetupOptions = {}): Promise<World> {
  const root = options.root ?? await tempDir('project')
  await mkdir(join(root, '.git'), { recursive: true })
  const ctx = new Context()
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SkillRegistry)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(options.pool ?? new MemoryMediaPool()))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)

  const workspace = { id: WorkspaceId('w1'), path: root } as Workspace
  const registry: Pick<WorkspaceRegistry, 'list' | 'get'> = {
    list: () => [workspace],
    get: id => id === workspace.id ? workspace : undefined,
  }
  ctx.provide('workspaceRegistry', registry as WorkspaceRegistry)
  const servers = options.servers ?? { github: {}, linear: {} }
  const manager: Pick<McpServerManager, 'list' | 'entry'> = {
    list: () => Object.keys(servers).map(name => ({ name, configured: true, status: { state: 'disabled' } })),
    entry: name => servers[name] === undefined ? undefined : {
      transport: 'stdio', command: 'npx', args: ['-y', `@example/${name}@1.0.0`], env: {}, cwd: '', url: '', headers: {},
      enabled: true, startupTimeoutMs: 30_000, toolLoading: 'eager', ...servers[name],
    },
  }
  ctx.provide('mcpManager', manager as McpServerManager)
  await ctx.plugin(CapabilityLibrary, { usageRetentionDays: 30 })
  return { ctx, library: ctx.capabilityLibrary, workspace, root }
}

let sessionCounter = 0

/** Register a scoped Agent over a fresh Session whose directory is `cwd`. */
async function agentIn(ctx: Context, cwd: string): Promise<Agent> {
  sessionCounter += 1
  const id = brandString<SessionId>(`capability-session-${String(sessionCounter)}`)
  const session = await createUnpublishedSession(ctx, {
    id, seed: [], header: { version: SESSION_FORMAT_VERSION, id, createdAt: 0, cwd, isSeeded: false },
  })
  return registerScopedAgent(ctx, session)
}

async function preStep(ctx: Context, agent: Agent): Promise<PreStepDecision> {
  const messages: UserMessage[] = []
  return agentEvents(ctx, agent).waterfall(
    'agent/pre-step',
    { modelSelection: { provider: 'mock', model: 'mock' }, messages, turn: 1, step: 1, signal: new AbortController().signal },
    () => Promise.resolve({ kind: 'enter' as const, messages }),
  )
}

const skill = (name: string) => ({ kind: 'skill' as const, name })
const mcp = (name: string) => ({ kind: 'mcp' as const, name })

describe('capability library', () => {
  it('resolves an item from the private override, then the shared override, then the library-wide switch', async () => {
    const { ctx, library, workspace, root } = await setup()
    await library.setGlobalEnabled({ items: [skill('alpha'), skill('beta'), skill('gamma')], enabled: false })
    await library.setProjectOverride({ workspaceId: workspace.id, items: [skill('alpha'), skill('beta')], value: 'on', layer: 'shared' })
    await library.setProjectOverride({ workspaceId: workspace.id, items: [skill('beta')], value: 'off', layer: 'private' })
    const effective = await library.effective((await agentIn(ctx, join(root))).session)
    expect(effective.workspaceId).toBe(workspace.id)
    expect(['alpha', 'beta', 'gamma', 'delta'].map(name => effective.enabled(skill(name)))).toEqual([true, false, false, true])

    const elsewhere = await library.effective((await agentIn(ctx, await tempDir('outside'))).session)
    expect(elsewhere.workspaceId).toBeUndefined()
    expect(elsewhere.enabled(skill('alpha'))).toBe(false)
  })

  it('applies a Workspace to a Session in a subdirectory of it', async () => {
    const { ctx, library, workspace, root } = await setup()
    await mkdir(join(root, 'src'))
    expect((await library.effective((await agentIn(ctx, join(root, 'src'))).session)).workspaceId).toBe(workspace.id)
  })

  it('writes the shared layer as a sorted JSON file and deletes it once every override is inherited again', async () => {
    const { library, workspace, root } = await setup()
    await library.setProjectOverride({ workspaceId: workspace.id, items: [skill('zeta'), mcp('github'), skill('alpha')], value: 'off', layer: 'shared' })
    const path = join(root, '.dsh', 'capabilities.json')
    expect(await readFile(path, 'utf8')).toBe(`${JSON.stringify({ version: 1, skills: { alpha: 'off', zeta: 'off' }, mcp: { github: 'off' } }, null, 2)}\n`)
    await library.setProjectOverride({ workspaceId: workspace.id, items: [skill('zeta'), mcp('github'), skill('alpha')], value: 'inherit', layer: 'shared' })
    await expect(readFile(path, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('refuses an invalid shared layer file with its path and keeps it unchanged', async () => {
    const { ctx, library, workspace, root } = await setup()
    await mkdir(join(root, '.dsh'))
    const path = join(root, '.dsh', 'capabilities.json')
    await writeFile(path, JSON.stringify({ version: 1, skills: { alpha: 'maybe' } }))
    await expect(library.list({ workspaceId: workspace.id })).rejects.toMatchObject({ code: 'capability-library/invalid-shared-layer', details: { path } })
    await expect(library.setProjectOverride({ workspaceId: workspace.id, items: [skill('alpha')], value: 'on', layer: 'shared' }))
      .rejects.toMatchObject({ code: 'capability-library/invalid-shared-layer' })
    await expect(agentIn(ctx, root)).rejects.toThrow(/capabilities\.json is invalid: skills\.alpha/)
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ version: 1, skills: { alpha: 'maybe' } })
  })

  it('refuses invalid item names and unknown Workspaces before writing', async () => {
    const { library, workspace } = await setup()
    await expect(library.setGlobalEnabled({ items: [skill('Bad Name')], enabled: false }))
      .rejects.toMatchObject({ code: 'capability-library/invalid-name', details: { kind: 'skill', name: 'Bad Name' } })
    await expect(library.setProjectOverride({ workspaceId: workspace.id, items: [mcp('a.b')], value: 'off', layer: 'private' }))
      .rejects.toMatchObject({ code: 'capability-library/invalid-name' })
    await expect(library.setProjectOverride({ workspaceId: WorkspaceId('missing'), items: [skill('alpha')], value: 'off', layer: 'private' }))
      .rejects.toMatchObject({ code: 'capability-library/unknown-workspace' })
    expect((await library.list({})).items.map(item => item.name)).toEqual(['github', 'linear'])
  })

  it('keeps the private layer across a restart', async () => {
    const pool = new MemoryMediaPool()
    const first = await setup({ pool })
    await first.library.setGlobalEnabled({ items: [mcp('github')], enabled: false })
    await first.library.setProjectOverride({ workspaceId: first.workspace.id, items: [skill('alpha')], value: 'off', layer: 'private' })
    first.ctx.registry.delete(CapabilityLibrary)
    const second = await setup({ pool, root: first.root })
    const listed = await second.library.list({ workspaceId: second.workspace.id })
    expect(listed.items.find(item => item.name === 'github')).toMatchObject({ globalEnabled: false, effective: false })
    expect(listed.items.find(item => item.name === 'alpha')).toMatchObject({ present: false, overrides: { private: 'off' }, effective: false })
  })

  it('lists Skills and MCP servers with their origins, project state, and call counts', async () => {
    const { ctx, library, workspace, root } = await setup({ servers: { github: {}, remote: { transport: 'streamable-http', command: '', args: [], url: 'https://mcp.example.com/v1/mcp' } } })
    ctx.skills.register({ name: 'runtime-skill', description: 'Runtime skill', source: 'runtime', content: 'body' })
    await library.setProjectOverride({ workspaceId: workspace.id, items: [mcp('github')], value: 'off', layer: 'shared' })
    const listed = await library.list({ workspaceId: workspace.id })
    expect(listed).toMatchObject({ workspaceId: workspace.id, projectRoot: root })
    expect(listed.items).toEqual([
      { kind: 'mcp', name: 'github', source: { kind: 'npm', package: '@example/github' }, scope: 'global', bundled: false, present: true, globalEnabled: true, overrides: { shared: 'off' }, effective: false, calls: 0 },
      { kind: 'mcp', name: 'remote', source: { kind: 'url', url: 'https://mcp.example.com' }, scope: 'global', bundled: false, present: true, globalEnabled: true, overrides: {}, effective: true, calls: 0 },
      { kind: 'skill', name: 'runtime-skill', description: 'Runtime skill', source: { kind: 'provider', provider: 'runtime' }, scope: 'global', bundled: true, present: true, globalEnabled: true, overrides: {}, effective: true, calls: 0 },
    ])
    await expect(library.list({ days: 31 })).rejects.toMatchObject({ code: 'capability-library/invalid-days', details: { days: 31, max: 30 } })
  })

  it('counts skill loads and MCP tool calls by UTC day and sums the requested window', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-01T12:00:00Z'))
    const { ctx, library, root } = await setup({ servers: { github: {}, github__extra: {} } })
    for (const name of ['skill', 'mcp__github__issues', 'mcp__github__extra__search', 'plain']) ctx.tools.register(tool(name))
    const agent = await agentIn(ctx, root)
    const call = async (name: string, args: unknown = {}): Promise<void> => {
      await executeToolFixture(ctx, { signal: new AbortController().signal, callId: brandString<ToolCallId>(`call-${name}`), name, arguments: args, agent })
    }
    await call('skill', { name: 'alpha' })
    await call('mcp__github__issues')
    vi.setSystemTime(new Date('2026-12-08T12:00:00Z'))
    await call('mcp__github__issues')
    await call('mcp__github__extra__search')
    await call('plain')
    await vi.waitFor(() => { expect(library.callCounts({ days: 30 }).length).toBe(3) })
    expect(library.callCounts({ days: 30 })).toEqual([
      { kind: 'mcp', name: 'github', calls: 2 },
      { kind: 'mcp', name: 'github__extra', calls: 1 },
      { kind: 'skill', name: 'alpha', calls: 1 },
    ])
    expect(library.callCounts({})).toEqual([{ kind: 'mcp', name: 'github', calls: 1 }, { kind: 'mcp', name: 'github__extra', calls: 1 }])
    expect(() => library.callCounts({ days: 0 })).toThrow(/days must be an integer from 1 to 30/)
  })

  it('deletes call counts older than the retention when it opens', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const pool = new MemoryMediaPool()
    vi.setSystemTime(new Date('2026-11-01T12:00:00Z'))
    const first = await setup({ pool })
    first.ctx.tools.register(tool('mcp__github__issues'))
    await executeToolFixture(first.ctx, {
      signal: new AbortController().signal, callId: brandString<ToolCallId>('old'), name: 'mcp__github__issues', arguments: {},
      agent: await agentIn(first.ctx, first.root),
    })
    await vi.waitFor(() => { expect(first.library.callCounts({})).toHaveLength(1) })
    first.ctx.registry.delete(CapabilityLibrary)
    vi.setSystemTime(new Date('2026-12-15T12:00:00Z'))
    const second = await setup({ pool, root: first.root })
    vi.setSystemTime(new Date('2026-11-01T12:00:00Z'))
    expect(second.library.callCounts({})).toEqual([])
  })
})

describe('Session capability sets', () => {
  it('hides the tools of a disabled MCP server from the Agent, including tools registered later', async () => {
    const { ctx, library, root } = await setup()
    ctx.tools.register(tool('mcp__github__issues'))
    ctx.tools.register(tool('mcp__linear__issues'))
    await library.setGlobalEnabled({ items: [mcp('github')], enabled: false })
    const agent = await agentIn(ctx, root)
    ctx.tools.register(tool('mcp__github__later'))
    expect(ctx.tools.getAll(agent).map(entry => entry.name)).toEqual(['mcp__linear__issues'])
    const result = await executeToolFixture(ctx, {
      signal: new AbortController().signal, callId: brandString<ToolCallId>('hidden'), name: 'mcp__github__issues', arguments: {}, agent,
    })
    expect(JSON.stringify(result.content)).toContain('unknown tool')
  })

  it('keeps a live Session on its set until a write applies now, then notifies its model once', async () => {
    const { ctx, library, workspace, root } = await setup()
    ctx.tools.register(tool('mcp__github__issues'))
    const agent = await agentIn(ctx, root)
    await library.setProjectOverride({ workspaceId: workspace.id, items: [mcp('github')], value: 'off', layer: 'private' })
    expect(ctx.tools.getAll(agent).map(entry => entry.name)).toEqual(['mcp__github__issues'])
    expect(await preStep(ctx, agent)).toMatchObject({ messages: [] })

    await library.setProjectOverride({ workspaceId: workspace.id, items: [mcp('github'), skill('alpha')], value: 'off', layer: 'private', applyNow: true })
    expect(ctx.tools.getAll(agent).map(entry => entry.name)).toEqual([])
    const notified = await preStep(ctx, agent)
    if (notified.kind !== 'enter') throw new Error('expected enter')
    expect(notified.messages).toHaveLength(1)
    expect(notified.messages[0]?.source).toEqual({ kind: 'capability-change', form: 'notice', changes: [{ kind: 'mcp', name: 'github', enabled: false }, { kind: 'skill', name: 'alpha', enabled: false }] })
    expect(notified.messages[0]?.content).toEqual([{ type: 'text', text: [
      '<system-reminder>',
      'The user changed which skills and MCP servers this session can use.',
      'No longer available: MCP server `github`, skill `alpha`.',
      'Tools of an MCP server that is no longer available cannot be called. Use only skills in the latest skill catalog.',
      '</system-reminder>',
    ].join('\n') }])
    expect(await preStep(ctx, agent)).toMatchObject({ messages: [] })

    await library.setProjectOverride({ workspaceId: workspace.id, items: [mcp('github')], value: 'inherit', layer: 'private', applyNow: true })
    expect(ctx.tools.getAll(agent).map(entry => entry.name)).toEqual(['mcp__github__issues'])
    const restored = await preStep(ctx, agent)
    expect(restored).toMatchObject({ messages: [{ source: { changes: [{ kind: 'mcp', name: 'github', enabled: true }] } }] })
  })

  it('leaves Sessions of other projects unchanged when a project write applies now', async () => {
    const { ctx, library, workspace } = await setup()
    const outside = await agentIn(ctx, await tempDir('outside'))
    await library.effective(outside.session)
    await library.setProjectOverride({ workspaceId: workspace.id, items: [skill('alpha')], value: 'off', layer: 'private', applyNow: true })
    expect((await library.effective(outside.session)).enabled(skill('alpha'))).toBe(true)
    expect(await preStep(ctx, outside)).toMatchObject({ messages: [] })
  })

  it('lifts every Agent mask when the library unloads', async () => {
    const { ctx, library, root } = await setup()
    ctx.tools.register(tool('mcp__github__issues'))
    await library.setGlobalEnabled({ items: [mcp('github')], enabled: false })
    const agent = await agentIn(ctx, root)
    expect(ctx.tools.getAll(agent)).toEqual([])
    ctx.registry.delete(CapabilityLibrary)
    await vi.waitFor(() => { expect(ctx.tools.getAll(agent).map(entry => entry.name)).toEqual(['mcp__github__issues']) })
  })
})

describe('item origins', () => {
  it('names the npm package an MCP launcher runs, an endpoint origin, or the executable', () => {
    const entry = { transport: 'stdio' as const, command: '/usr/bin/npx', args: ['-y', '@scope/server@2'], url: '' }
    expect(mcpSource(entry)).toEqual({ kind: 'npm', package: '@scope/server' })
    expect(mcpSource({ ...entry, command: 'pnpm', args: ['dlx', 'plain-server@latest'] })).toEqual({ kind: 'npm', package: 'plain-server' })
    expect(mcpSource({ ...entry, command: 'C:\\tools\\server.exe', args: [] })).toEqual({ kind: 'command', command: 'C:\\tools\\server' })
    expect(mcpSource({ transport: 'streamable-http', command: '', args: [], url: 'https://host.example:8443/mcp' })).toEqual({ kind: 'url', url: 'https://host.example:8443' })
  })

  it('names the package, repository remote, or directory that holds a Skill', async () => {
    const root = await tempDir('origins')
    const packaged = join(root, 'node_modules', '@scope', 'skills', 'skills', 'pdf')
    await mkdir(packaged, { recursive: true })
    expect(await skillDirectorySource(packaged)).toEqual({ kind: 'npm', package: '@scope/skills' })

    const repo = join(root, 'repo')
    await mkdir(join(repo, '.git'), { recursive: true })
    await mkdir(join(repo, 'skills', 'docx'), { recursive: true })
    await writeFile(join(repo, '.git', 'config'), '[core]\n\tbare = false\n[remote "origin"]\n\turl = https://example.com/skills.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n')
    expect(await skillDirectorySource(join(repo, 'skills', 'docx'))).toEqual({ kind: 'git', root: repo, url: 'https://example.com/skills.git' })

    const worktree = join(root, 'worktree')
    await mkdir(worktree)
    await mkdir(join(repo, '.git', 'worktrees', 'wt'), { recursive: true })
    await writeFile(join(repo, '.git', 'worktrees', 'wt', 'commondir'), '../..\n')
    await writeFile(join(worktree, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'wt')}\n`)
    expect(await skillDirectorySource(worktree)).toEqual({ kind: 'git', root: worktree, url: 'https://example.com/skills.git' })
  })
})
