import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import AgentRegistry, { agentEvents, type Agent, type PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUnpublishedSession, MemorySessionDataService, registerScopedAgent, registerTestAgent, scopedAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { ToolCallId, UserMessage } from '@deepseek-ai/dsh-llm'
import type McpServerManager from '@deepseek-ai/dsh-mcp-manager'
import type { McpManagedServerEntry, McpServerRegistration } from '@deepseek-ai/dsh-mcp-manager'
import type { ApprovalOutcome, ApprovalService } from '@deepseek-ai/dsh-user-approval'
import type { SettingsForms, SettingsPathOp } from '@deepseek-ai/dsh-settings'
import type { SettingsNamespace } from '@deepseek-ai/dsh-settings/types'
import type { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import { emptyDraft } from '@deepseek-ai/dsh-mcp-manager/server-form'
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
import CapabilityLibrary, { type CapabilitySessionLayer } from '../src/index.ts'
import { mcpSource, skillDirectorySource } from '../src/sources.ts'
import { cloneSkill, commitSkill, git as gitIn } from './helpers/git-fixture.ts'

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
  /** Servers the library registered with the MCP manager double, by name. */
  registered: Map<string, McpServerRegistration>
  /** Directory holding the `dsh` and `agents` homes the library's own Skill discovery scans. */
  home: string
  /** The configured entries of the MCP manager double, which the settings double edits. */
  servers: Record<string, Partial<McpManagedServerEntry>>
  /** Path edits the settings double received, by namespace. */
  settingsWrites: { ns: string; ops: readonly SettingsPathOp[] }[]
  /** Secret values the credentials double holds, by reference. */
  secrets: Map<string, string>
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
  /** Answers of an approval service double; absent composes no approval service. */
  approve?: (request: Parameters<ApprovalService['request']>[0]) => Promise<ApprovalOutcome>
  config?: Partial<ConstructorParameters<typeof CapabilityLibrary>[1]>
  /** Compose no settings service, so configured MCP servers cannot be switched. */
  noSettings?: boolean
  /** Configured servers a layer below the user's Settings defines. */
  inheritedServers?: readonly string[]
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
  const registered = new Map<string, McpServerRegistration>()
  const manager: Pick<McpServerManager, 'list' | 'entry' | 'register' | 'settingsNamespace'> = {
    settingsNamespace: () => 'mcp-manager',
    list: () => [
      ...Object.keys(servers).map(name => ({ name, configured: true, status: { state: 'disabled' as const } })),
      ...[...registered.keys()].map(name => ({ name, configured: false, status: { state: 'connecting' as const, attempt: 0 } })),
    ],
    register: (name, entry) => {
      if (registered.has(name) || servers[name] !== undefined) throw new Error(`server "${name}" is already configured or registered`)
      registered.set(name, entry)
      return () => { registered.delete(name) }
    },
    entry: name => servers[name] === undefined ? undefined : {
      transport: 'stdio', command: 'npx', args: ['-y', `@example/${name}@1.0.0`], env: {}, cwd: '', url: '', headers: {},
      enabled: true, startupTimeoutMs: 30_000, toolLoading: 'eager', ...servers[name],
    },
  }
  ctx.provide('mcpManager', manager as McpServerManager)
  const settingsWrites: { ns: string; ops: readonly SettingsPathOp[] }[] = []
  const inherited = new Set(options.inheritedServers ?? [])
  let revision = 0
  const settings: Pick<SettingsForms, 'mutate' | 'describe'> = {
    describe: () => [{
      ns: brandString<SettingsNamespace>('mcp-manager'), revision, schema: {}, applies: 'live', autoGenerate: true,
      value: { servers: structuredClone(servers) },
      base: { servers: Object.fromEntries(Object.entries(servers).filter(([name]) => inherited.has(name))) },
    }],
    mutate: (ns, ops, expected) => {
      if (expected !== undefined && expected !== revision) return Promise.reject(new Error('changed since it was read'))
      revision += 1
      settingsWrites.push({ ns, ops })
      for (const op of ops) {
        const [root, name, field] = op.path
        if (root !== 'servers' || name === undefined) continue
        if (op.op === 'unset' && field === undefined) Reflect.deleteProperty(servers, name)
        else if (op.op === 'set' && field === undefined) servers[name] = op.value as Partial<McpManagedServerEntry>
        else if (op.op === 'set' && field !== undefined) servers[name] = { ...servers[name], [field]: op.value }
      }
      return Promise.resolve()
    },
  }
  if (options.noSettings !== true) ctx.provide('settings', settings as SettingsForms)
  const secrets = new Map<string, string>()
  const credentials: Pick<CredentialProvider, 'set' | 'unset' | 'deleteRecord'> = {
    set: (ref, value) => { secrets.set(ref, value); return Promise.resolve() },
    unset: (ref) => { secrets.delete(ref); return Promise.resolve() },
    deleteRecord: () => Promise.resolve(),
  }
  ctx.provide('credentials', credentials as CredentialProvider)
  if (options.approve !== undefined) ctx.provide('approval', { request: options.approve } as Pick<ApprovalService, 'request'> as ApprovalService)
  const home = await tempDir('home')
  const skillDiscovery = { enabled: true, customSkillDirs: [], watch: false, dshHome: join(home, 'dsh'), agentsHome: join(home, 'agents') }
  await ctx.plugin(CapabilityLibrary, {
    usageRetentionDays: 30, projectMcpIdleMs: 0, projectMcpTrustPrompt: true, skillDiscovery, ...options.config,
  })
  return { ctx, library: ctx.capabilityLibrary, workspace, root, registered, home, servers, settingsWrites, secrets }
}

let sessionCounter = 0

async function sessionIn(ctx: Context, cwd: string): Promise<Parameters<typeof registerScopedAgent>[1]> {
  sessionCounter += 1
  const id = brandString<SessionId>(`capability-session-${String(sessionCounter)}`)
  return createUnpublishedSession(ctx, {
    id, seed: [], header: { version: SESSION_FORMAT_VERSION, id, createdAt: 0, cwd, isSeeded: false },
  })
}

/** Register a scoped Agent over a fresh Session whose directory is `cwd`. */
async function agentIn(ctx: Context, cwd: string): Promise<Agent> {
  return registerScopedAgent(ctx, await sessionIn(ctx, cwd))
}

/** Register a scoped Agent with the disposer that ends it. */
async function endableAgentIn(ctx: Context, cwd: string): Promise<{ agent: Agent; end: () => Promise<void> }> {
  const agent = await scopedAgent(ctx, await sessionIn(ctx, cwd))
  const dispose = registerTestAgent(ctx, agent)
  await dispose
  return { agent, end: async () => { await dispose() } }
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
    await first.library.setGlobalEnabled({ items: [skill('beta')], enabled: false })
    await first.library.setProjectOverride({ workspaceId: first.workspace.id, items: [skill('alpha')], value: 'off', layer: 'private' })
    first.ctx.registry.delete(CapabilityLibrary)
    const second = await setup({ pool, root: first.root })
    const listed = await second.library.list({ workspaceId: second.workspace.id })
    expect(listed.items.find(item => item.name === 'beta')).toMatchObject({ present: false, globalEnabled: false, effective: false })
    expect(listed.items.find(item => item.name === 'alpha')).toMatchObject({ present: false, overrides: { private: 'off' }, effective: false })
  })

  it('lists Skills and MCP servers with their origins, project state, and call counts', async () => {
    const { ctx, library, workspace, root } = await setup({ servers: { github: {}, remote: { transport: 'streamable-http', command: '', args: [], url: 'https://mcp.example.com/v1/mcp' } } })
    ctx.skills.register({ name: 'runtime-skill', description: 'Runtime skill', source: 'runtime', content: 'body' })
    await library.setProjectOverride({ workspaceId: workspace.id, items: [mcp('github')], value: 'off', layer: 'shared' })
    const listed = await library.list({ workspaceId: workspace.id })
    expect(listed).toMatchObject({ workspaceId: workspace.id, projectRoot: root })
    expect(listed.items).toEqual([
      { kind: 'mcp', name: 'github', source: { kind: 'npm', package: '@example/github' }, scope: 'global', bundled: false, removable: false, present: true, globalSwitch: 'mcp-manager', globalEnabled: true, overrides: { shared: 'off' }, effective: false, calls: 0 },
      { kind: 'mcp', name: 'remote', source: { kind: 'url', url: 'https://mcp.example.com' }, scope: 'global', bundled: false, removable: false, present: true, globalSwitch: 'mcp-manager', globalEnabled: true, overrides: {}, effective: true, calls: 0 },
      { kind: 'skill', name: 'runtime-skill', description: 'Runtime skill', source: { kind: 'provider', provider: 'runtime' }, scope: 'global', bundled: true, removable: false, present: true, globalEnabled: true, overrides: {}, effective: true, calls: 0 },
    ])
    await expect(library.list({ days: 31 })).rejects.toMatchObject({ code: 'capability-library/invalid-days', details: { days: 31, max: 30 } })
  })

  it('lists user and project Skills through its own discovery while the global catalog stays unchanged', async () => {
    const { ctx, library, workspace, root, home } = await setup()
    const write = async (dir: string, name: string): Promise<void> => {
      await mkdir(join(dir, name), { recursive: true })
      await writeFile(join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} skill\n---\nbody\n`)
    }
    await write(join(home, 'dsh', 'skills'), 'user-made')
    await write(join(home, 'agents', 'skills'), 'shared-made')
    await write(join(root, '.dsh', 'skills'), 'project-made')

    const withProject = await library.list({ workspaceId: workspace.id })
    expect(withProject.items.filter(item => item.kind === 'skill').map(item => [item.name, item.scope, item.removable])).toEqual([
      ['project-made', 'project', true], ['shared-made', 'global', true], ['user-made', 'global', true],
    ])
    const withoutProject = await library.list({})
    expect(withoutProject.items.filter(item => item.kind === 'skill').map(item => item.name)).toEqual(['shared-made', 'user-made'])
    expect((await ctx.skills.list({ cwd: root })).map(item => item.name)).toEqual([])

    await expect(library.removeSkills({ names: ['user-made'] })).resolves.toEqual({ removed: ['user-made'], failures: [] })
    await expect(readFile(join(home, 'dsh', 'skills', 'user-made', 'SKILL.md'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('checks and fast-forwards user-installed Skills cloned from git and leaves other Skills alone', async () => {
    const { library, root, home } = await setup()
    const skills = join(home, 'dsh', 'skills')
    await mkdir(skills, { recursive: true })
    const { upstream } = await cloneSkill(await tempDir('remote'), join(skills, 'cloned'), 'cloned')
    await mkdir(join(skills, 'copied'))
    await writeFile(join(skills, 'copied', 'SKILL.md'), '---\nname: copied\ndescription: d\n---\nbody\n')
    await mkdir(join(root, '.dsh', 'skills', 'in-project'), { recursive: true })
    await writeFile(join(root, '.dsh', 'skills', 'in-project', 'SKILL.md'), '---\nname: in-project\ndescription: d\n---\nbody\n')

    await expect(library.checkSkillUpdates({})).resolves.toEqual({ skills: [
      { name: 'cloned', state: 'up-to-date' }, { name: 'copied', state: 'not-updatable', reason: 'not-checkout' },
    ] })
    await commitSkill(upstream, 'second', 'cloned')
    await gitIn(upstream, 'push', '-q', 'origin', 'main')
    await expect(library.checkSkillUpdates({ names: ['cloned', 'in-project'] })).resolves.toEqual({ skills: [
      { name: 'cloned', state: 'update-available' }, { name: 'in-project', state: 'not-updatable', reason: 'not-user-installed' },
    ] })

    await expect(library.updateSkills({ names: ['cloned', 'copied', 'gone'] })).resolves.toEqual({
      updated: ['cloned'],
      failures: [{ name: 'copied', state: 'not-updatable', reason: 'not-checkout' }, { name: 'gone', state: 'missing' }],
    })
    expect(await readFile(join(skills, 'cloned', 'SKILL.md'), 'utf8')).toContain('second')
    await expect(library.updateSkills({ names: ['Bad Name'] })).rejects.toMatchObject({ code: 'capability-library/invalid-name' })
  })

  it('lists no filesystem Skills when its own discovery is off', async () => {
    const { library, home } = await setup({ config: { skillDiscovery: { enabled: false, customSkillDirs: [], watch: false } } })
    await mkdir(join(home, 'dsh', 'skills', 'user-made'), { recursive: true })
    await writeFile(join(home, 'dsh', 'skills', 'user-made', 'SKILL.md'), '---\nname: user-made\ndescription: d\n---\nbody\n')
    expect((await library.list({})).items.filter(item => item.kind === 'skill')).toEqual([])
  })

  it('deletes user-installed Skill directories and refuses bundled and missing Skills', async () => {
    const { ctx, library } = await setup()
    const home = await tempDir('home')
    const root = join(home, '.dsh', 'skills')
    const candidate = async (name: string, source: string) => {
      const directory = join(root, name)
      await mkdir(directory, { recursive: true })
      await writeFile(join(directory, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name}\n---\nbody\n`)
      return {
        name, description: name, invocation: { modelInvocable: true, userInvocable: true }, source, provider: 'disk',
        rank: 100, locator: directory, path: join(directory, 'SKILL.md'), resourceBase: { kind: 'directory' as const, path: directory },
      }
    }
    const candidates = [await candidate('mine', 'user-dsh'), await candidate('shipped', 'bundled')]
    ctx.skills.registerProvider(() => ({ name: 'disk', list: () => Promise.resolve(candidates), get: () => Promise.resolve(undefined) }))
    await library.setGlobalEnabled({ items: [skill('mine')], enabled: false })
    const before = await library.list({})
    expect(before.items.filter(item => item.kind === 'skill').map(item => [item.name, item.removable])).toEqual([['mine', true], ['shipped', false]])

    await expect(library.removeSkills({ names: ['mine', 'shipped', 'absent', 'mine'] })).resolves.toEqual({
      removed: ['mine'],
      failures: [{ name: 'shipped', reason: 'not-removable' }, { name: 'absent', reason: 'missing' }],
    })
    await expect(readFile(join(root, 'mine', 'SKILL.md'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(join(root, 'shipped', 'SKILL.md'), 'utf8')).resolves.toContain('shipped')
    const after = await library.list({})
    expect(after.items.filter(item => item.kind === 'skill').map(item => item.name)).toEqual(['shipped'])
    await expect(library.removeSkills({ names: ['mine'] })).resolves.toEqual({ removed: [], failures: [{ name: 'mine', reason: 'missing' }] })
    await expect(library.removeSkills({ names: ['Not A Name'] })).rejects.toMatchObject({ code: 'capability-library/invalid-name' })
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

describe('MCP library-wide switches', () => {
  it('switches a configured server through its MCP manager entry and lists the entry\'s switch', async () => {
    const { library, servers, settingsWrites } = await setup()
    await library.setGlobalEnabled({ items: [mcp('github')], enabled: false })
    expect(settingsWrites).toEqual([{ ns: 'mcp-manager', ops: [{ op: 'set', path: ['servers', 'github', 'enabled'], value: false }] }])
    expect(servers.github?.enabled).toBe(false)
    servers.linear = { ...servers.linear, enabled: false }
    const listed = await library.list({})
    expect(listed.items.map(item => [item.name, item.globalSwitch, item.globalEnabled, item.effective])).toEqual([
      ['github', 'mcp-manager', false, false], ['linear', 'mcp-manager', false, false],
    ])
    await library.setGlobalEnabled({ items: [mcp('github'), mcp('linear')], enabled: true })
    expect(servers.github?.enabled).toBe(true)
    expect((await library.list({})).items.every(item => item.globalEnabled)).toBe(true)
  })

  it('keeps its own switch for a server that a plugin registers', async () => {
    const { ctx, library, settingsWrites } = await setup()
    const dispose = ctx.mcpManager.register('plugged', { transport: 'stdio', command: 'plugged-server', args: [], env: {} })
    await library.setGlobalEnabled({ items: [mcp('plugged')], enabled: false })
    expect(settingsWrites).toEqual([])
    expect((await library.list({})).items.find(item => item.name === 'plugged')).toMatchObject({ bundled: true, globalEnabled: false, effective: false })
    expect('globalSwitch' in ((await library.list({})).items.find(item => item.name === 'plugged') ?? {})).toBe(false)
    dispose()
  })

  it('refuses to switch a configured server without a settings service and writes nothing', async () => {
    const { library, servers } = await setup({ noSettings: true })
    await expect(library.setGlobalEnabled({ items: [skill('alpha'), mcp('github')], enabled: false }))
      .rejects.toMatchObject({ code: 'capability-library/mcp-settings-unavailable', details: { names: ['github'] } })
    expect(servers.github?.enabled).toBeUndefined()
    expect((await library.list({})).items.find(item => item.name === 'alpha')).toBeUndefined()
  })
})

describe('configured MCP servers', () => {
  it('adds a server through Settings with its secret stored as a credential reference, then edits and removes it', async () => {
    const { library, servers, secrets } = await setup()
    const listed = library.configuredMcp()
    if (!listed.available) throw new Error('settings expected')
    expect(listed.servers.map(server => [server.name, server.enabled, server.removable])).toEqual([['github', true, true], ['linear', true, true]])
    const draft = { ...emptyDraft(), name: 'docs', url: 'https://docs.example.com/mcp', auth: 'token' as const, token: 's3cret' }
    await library.saveMcpServer({ draft, revision: listed.revision, mode: 'add' })
    expect(servers.docs).toEqual({
      transport: 'streamable-http', url: 'https://docs.example.com/mcp', headers: { Authorization: 'Bearer ${credential:MCP_DOCS_TOKEN}' }, enabled: true,
    })
    expect(secrets.get('MCP_DOCS_TOKEN')).toBe('s3cret')
    await expect(library.saveMcpServer({ draft, revision: listed.revision, mode: 'add' }))
      .rejects.toMatchObject({ code: 'capability-library/mcp-conflict' })

    const current = library.configuredMcp()
    if (!current.available) throw new Error('settings expected')
    await expect(library.saveMcpServer({ draft: { ...draft, name: 'github' }, revision: current.revision, mode: 'add' }))
      .rejects.toMatchObject({ code: 'capability-library/invalid-mcp-server', details: { problems: ['name-taken'] } })
    await library.saveMcpServer({ draft: { ...draft, auth: 'none', token: '' }, revision: current.revision, mode: 'edit' })
    expect(servers.docs).toMatchObject({ headers: {} })
    expect(secrets.has('MCP_DOCS_TOKEN')).toBe(false)

    const latest = library.configuredMcp()
    if (!latest.available) throw new Error('settings expected')
    await library.removeMcpServer({ name: 'docs', revision: latest.revision })
    expect(servers.docs).toBeUndefined()
  })

  it('refuses to remove a server a lower configuration layer defines', async () => {
    const { library, servers } = await setup({ inheritedServers: ['github'] })
    const listed = library.configuredMcp()
    if (!listed.available) throw new Error('settings expected')
    expect(listed.servers.find(server => server.name === 'github')).toMatchObject({ inherited: true, removable: false })
    await expect(library.removeMcpServer({ name: 'github', revision: listed.revision }))
      .rejects.toMatchObject({ code: 'capability-library/mcp-refused' })
    expect(servers.github).toBeDefined()
  })

  it('reports configured servers unavailable without a settings service', async () => {
    const { library } = await setup({ noSettings: true })
    expect(library.configuredMcp()).toEqual({ available: false })
    await expect(library.removeMcpServer({ name: 'github', revision: 0 }))
      .rejects.toMatchObject({ code: 'capability-library/mcp-settings-unavailable' })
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

describe('Session layers', () => {
  it('adds listed items over the project set, or keeps only listed, kept, and project-provided items', async () => {
    const { ctx, library, workspace, root } = await setup()
    ctx.tools.register(tool('mcp__github__issues'))
    ctx.tools.register(tool('mcp__linear__issues'))
    await mkdir(join(root, '.dsh'), { recursive: true })
    await writeFile(join(root, '.dsh', 'mcp.json'), JSON.stringify({ version: 1, servers: { local: { transport: 'stdio', command: 'local-mcp' } } }))
    await library.setGlobalEnabled({ items: [skill('alpha')], enabled: false })
    await library.setProjectOverride({ workspaceId: workspace.id, items: [skill('gamma')], value: 'off', layer: 'private' })
    const layers = new Map<unknown, CapabilitySessionLayer>()
    const dispose = library.registerSessionLayer(session => layers.get(session))

    const adding = await agentIn(ctx, root)
    layers.set(adding.session, { skills: { mode: 'add', items: ['alpha'] } })
    await library.refreshSession(adding.session, [])
    const added = await library.effective(adding.session)
    expect(['alpha', 'beta', 'gamma'].map(name => added.enabled(skill(name)))).toEqual([true, true, false])

    const only = await agentIn(ctx, root)
    layers.set(only.session, { skills: { mode: 'only', items: ['beta'], keep: ['delta', 'gamma'] }, mcp: { mode: 'only', items: ['linear'] } })
    await library.refreshSession(only.session, [])
    const restricted = await library.effective(only.session)
    expect(['alpha', 'beta', 'gamma', 'delta', 'other'].map(name => restricted.enabled(skill(name)))).toEqual([false, true, false, true, false])
    expect(['github', 'linear', 'local'].map(name => restricted.enabled(mcp(name)))).toEqual([false, true, true])
    expect(ctx.tools.getAll(only).map(entry => entry.name)).toEqual(['mcp__linear__issues'])

    dispose()
    const plain = await agentIn(ctx, root)
    layers.set(plain.session, { skills: { mode: 'add', items: ['alpha'] } })
    await library.refreshSession(plain.session, [])
    expect((await library.effective(plain.session)).enabled(skill('alpha'))).toBe(false)
  })

  it('recomputes a fixed Session set on refresh, replaces its masks, and notifies only the named items', async () => {
    const { ctx, library, root } = await setup()
    ctx.tools.register(tool('mcp__github__issues'))
    let layer: { mcp: { mode: 'only'; items: string[] } } | undefined
    library.registerSessionLayer(() => layer)
    const agent = await agentIn(ctx, root)
    expect(ctx.tools.getAll(agent).map(entry => entry.name)).toEqual(['mcp__github__issues'])
    layer = { mcp: { mode: 'only', items: ['linear'] } }
    expect((await library.effective(agent.session)).enabled(mcp('github'))).toBe(true)

    await library.refreshSession(agent.session, [mcp('github'), mcp('linear'), mcp('github')])
    expect(ctx.tools.getAll(agent)).toEqual([])
    expect(await preStep(ctx, agent)).toMatchObject({ messages: [{ source: { changes: [{ kind: 'mcp', name: 'github', enabled: false }] } }] })

    layer = undefined
    await library.refreshSession(agent.session, [])
    expect(ctx.tools.getAll(agent).map(entry => entry.name)).toEqual(['mcp__github__issues'])
    expect(await preStep(ctx, agent)).toMatchObject({ messages: [] })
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

const githubServer = { transport: 'stdio', command: 'node', args: ['server.js'], env: { TOKEN: '${credential:REPO_TOKEN}' }, cwd: 'tools' }

async function writeProjectMcpFile(root: string, servers: Record<string, unknown>): Promise<string> {
  await mkdir(join(root, '.dsh'), { recursive: true })
  const path = join(root, '.dsh', 'mcp.json')
  await writeFile(path, JSON.stringify({ version: 1, servers }))
  return path
}

describe('project MCP servers', () => {
  it('lists an untrusted server without starting it, starts it once trusted, and stops it when revoked', async () => {
    const { ctx, library, workspace, root, registered } = await setup()
    await writeProjectMcpFile(root, { repo: githubServer })
    await agentIn(ctx, root)
    const before = await library.projectMcp({ workspaceId: workspace.id })
    expect(before).toMatchObject({ projectRoot: root, path: join(root, '.dsh', 'mcp.json'), importable: [] })
    expect(before.servers).toEqual([{ name: 'repo', definition: githubServer, hash: expect.stringMatching(/^sha256:[0-9a-f]{64}$/) as string, trust: 'untrusted', mounted: false }])
    expect(registered.size).toBe(0)

    await library.trustProjectMcp({ workspaceId: workspace.id, servers: [{ name: 'repo', hash: before.servers[0]!.hash }] })
    expect(registered.get('repo')).toEqual({ transport: 'stdio', command: 'node', args: ['server.js'], env: { TOKEN: '${credential:REPO_TOKEN}' }, cwd: join(root, 'tools') })
    expect((await library.projectMcp({ workspaceId: workspace.id })).servers[0]).toMatchObject({ trust: 'trusted', mounted: true })
    expect((await library.list({ workspaceId: workspace.id })).items.find(item => item.name === 'repo'))
      .toMatchObject({ kind: 'mcp', scope: 'project', bundled: false, present: true, source: { kind: 'command', command: 'node' }, effective: true })

    await library.revokeProjectMcp({ workspaceId: workspace.id, names: ['repo'] })
    expect(registered.size).toBe(0)
    expect((await library.projectMcp({ workspaceId: workspace.id })).servers[0]).toMatchObject({ trust: 'untrusted', mounted: false })
  })

  it('refuses a grant for a digest the file no longer holds, and needs trust again after a definition changes', async () => {
    const { ctx, library, workspace, root, registered } = await setup()
    await writeProjectMcpFile(root, { repo: githubServer })
    await agentIn(ctx, root)
    const { hash } = (await library.projectMcp({ workspaceId: workspace.id })).servers[0]!
    await library.trustProjectMcp({ workspaceId: workspace.id, servers: [{ name: 'repo', hash }] })
    await writeProjectMcpFile(root, { repo: { ...githubServer, args: ['other.js'] } })
    await expect(library.trustProjectMcp({ workspaceId: workspace.id, servers: [{ name: 'repo', hash }] }))
      .rejects.toMatchObject({ code: 'capability-library/stale-project-mcp', details: { name: 'repo' } })
    await expect(library.trustProjectMcp({ workspaceId: workspace.id, servers: [{ name: 'absent', hash }] }))
      .rejects.toMatchObject({ code: 'capability-library/unknown-project-mcp' })
    await agentIn(ctx, root)
    expect(registered.size).toBe(0)
    expect((await library.projectMcp({ workspaceId: workspace.id })).servers[0]).toMatchObject({ trust: 'changed', mounted: false })
  })

  it('asks through the approval service once per definition and trusts what the user allows', async () => {
    const answers: ApprovalOutcome[] = ['rejected', 'allowed-once']
    const approve = vi.fn((_request: Parameters<ApprovalService['request']>[0]) => Promise.resolve(answers.shift() ?? 'rejected'))
    const { ctx, library, workspace, root, registered } = await setup({ approve })
    const path = await writeProjectMcpFile(root, { declined: githubServer, accepted: { transport: 'streamable-http', url: 'https://mcp.example.com/mcp' } })
    const agent = await agentIn(ctx, root)
    await preStep(ctx, agent)
    await preStep(ctx, agent)
    expect(approve).toHaveBeenCalledTimes(2)
    expect(approve.mock.calls[0]?.[0]).toMatchObject({
      agent, toolName: 'project-mcp-trust', reason: `trust project MCP server "declined" from ${path}: node server.js`,
      displayReason: { en: expect.stringContaining('Trust MCP server "declined"') as string, zh: expect.stringContaining('「declined」') as string },
    })
    expect([...registered.keys()]).toEqual(['accepted'])
    expect((await library.projectMcp({ workspaceId: workspace.id })).servers.map(server => server.trust)).toEqual(['untrusted', 'trusted'])
  })

  it('asks nothing for a subagent Session', async () => {
    const approve = vi.fn(() => Promise.resolve<ApprovalOutcome>('allowed-once'))
    const { ctx, root } = await setup({ approve })
    await writeProjectMcpFile(root, { repo: githubServer })
    const id = brandString<SessionId>('capability-subagent')
    const session = await createUnpublishedSession(ctx, {
      id, seed: [], header: { version: SESSION_FORMAT_VERSION, id, createdAt: 0, cwd: root, isSeeded: false, delegationDepth: 1 },
    })
    await preStep(ctx, await registerScopedAgent(ctx, session))
    expect(approve).not.toHaveBeenCalled()
  })

  it('asks nothing when prompting is off', async () => {
    const approve = vi.fn(() => Promise.resolve<ApprovalOutcome>('allowed-once'))
    const { ctx, root, registered } = await setup({ approve, config: { projectMcpTrustPrompt: false } })
    await writeProjectMcpFile(root, { repo: githubServer })
    await preStep(ctx, await agentIn(ctx, root))
    expect(approve).not.toHaveBeenCalled()
    expect(registered.size).toBe(0)
  })

  it('hides a running project server from the Agents of other Sessions outside the project', async () => {
    const { ctx, library, workspace, root } = await setup()
    await writeProjectMcpFile(root, { repo: githubServer })
    const inside = await agentIn(ctx, root)
    const outside = await agentIn(ctx, await tempDir('outside'))
    const { hash } = (await library.projectMcp({ workspaceId: workspace.id })).servers[0]!
    await library.trustProjectMcp({ workspaceId: workspace.id, servers: [{ name: 'repo', hash }] })
    ctx.tools.register(tool('mcp__repo__search'))
    expect(ctx.tools.getAll(inside).map(entry => entry.name)).toEqual(['mcp__repo__search'])
    expect(ctx.tools.getAll(outside)).toEqual([])
    expect(ctx.tools.getAll(await agentIn(ctx, await tempDir('later')))).toEqual([])
  })

  it('does not start a server that the project switches off or whose name a global server holds', async () => {
    const { ctx, library, workspace, root, registered } = await setup()
    await writeProjectMcpFile(root, { repo: githubServer, github: githubServer })
    await library.setProjectOverride({ workspaceId: workspace.id, items: [mcp('repo')], value: 'off', layer: 'private' })
    await agentIn(ctx, root)
    const servers = (await library.projectMcp({ workspaceId: workspace.id })).servers
    await library.trustProjectMcp({ workspaceId: workspace.id, servers: servers.map(({ name, hash }) => ({ name, hash })) })
    expect(registered.size).toBe(0)
    expect((await library.projectMcp({ workspaceId: workspace.id })).servers.find(server => server.name === 'github')).toMatchObject({ conflict: 'global', mounted: false })
    await library.setProjectOverride({ workspaceId: workspace.id, items: [mcp('repo')], value: 'inherit', layer: 'private' })
    expect([...registered.keys()]).toEqual(['repo'])
    // A live Session keeps its set, so its server keeps running until the Session ends or the change applies now.
    await agentIn(ctx, root)
    await library.setProjectOverride({ workspaceId: workspace.id, items: [mcp('repo')], value: 'off', layer: 'private' })
    expect([...registered.keys()]).toEqual(['repo'])
    await library.setProjectOverride({ workspaceId: workspace.id, items: [mcp('repo')], value: 'off', layer: 'private', applyNow: true })
    expect(registered.size).toBe(0)
  })

  it('starts trusted servers only while the project has an Agent and stops them after the idle period', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { ctx, library, workspace, root, registered } = await setup({ config: { projectMcpIdleMs: 60_000 } })
    await writeProjectMcpFile(root, { repo: githubServer })
    const { hash } = (await library.projectMcp({ workspaceId: workspace.id })).servers[0]!
    await library.trustProjectMcp({ workspaceId: workspace.id, servers: [{ name: 'repo', hash }] })
    expect(registered.size).toBe(0)
    const first = await endableAgentIn(ctx, root)
    expect([...registered.keys()]).toEqual(['repo'])
    await first.end()
    await vi.advanceTimersByTimeAsync(59_000)
    expect(registered.size).toBe(1)
    const second = await endableAgentIn(ctx, root)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(registered.size).toBe(1)
    await second.end()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(registered.size).toBe(0)
  })

  it('stops every project server when the library unloads', async () => {
    const { ctx, library, workspace, root, registered } = await setup()
    await writeProjectMcpFile(root, { repo: githubServer })
    await agentIn(ctx, root)
    const { hash } = (await library.projectMcp({ workspaceId: workspace.id })).servers[0]!
    await library.trustProjectMcp({ workspaceId: workspace.id, servers: [{ name: 'repo', hash }] })
    expect(registered.size).toBe(1)
    ctx.registry.delete(CapabilityLibrary)
    await vi.waitFor(() => { expect(registered.size).toBe(0) })
  })

  it('imports convertible servers from .mcp.json untrusted and reports the rest', async () => {
    const { library, workspace, root } = await setup()
    await writeProjectMcpFile(root, { kept: githubServer })
    await writeFile(join(root, '.mcp.json'), JSON.stringify({ mcpServers: {
      kept: { command: 'other' },
      local: { command: 'npx', args: ['-y', '@example/local'], env: { MODE: 'dev' } },
      remote: { type: 'http', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer ${API_TOKEN}' } },
      stream: { type: 'sse', url: 'https://mcp.example.com/sse' },
    } }))
    expect((await library.projectMcp({ workspaceId: workspace.id })).importable).toEqual(['local', 'remote', 'stream'])
    expect(await library.importProjectMcp({ workspaceId: workspace.id })).toEqual({
      imported: ['local'],
      skipped: [
        { name: 'kept', reason: `${join(root, '.dsh', 'mcp.json')} already defines it` },
        { name: 'remote', reason: 'it uses environment variable expansion; replace each ${…} with a ${credential:REF} template' },
        { name: 'stream', reason: 'the sse transport is not supported; use stdio or http' },
      ],
    })
    expect(JSON.parse(await readFile(join(root, '.dsh', 'mcp.json'), 'utf8'))).toEqual({ version: 1, servers: {
      kept: githubServer,
      local: { transport: 'stdio', command: 'npx', args: ['-y', '@example/local'], env: { MODE: 'dev' } },
    } })
    expect((await library.projectMcp({ workspaceId: workspace.id })).servers.map(server => [server.name, server.trust]))
      .toEqual([['kept', 'untrusted'], ['local', 'untrusted']])
  })

  it('refuses an invalid project MCP file with its path', async () => {
    const { library, workspace, root } = await setup()
    const path = await writeProjectMcpFile(root, { repo: { transport: 'stdio', command: 'node', env: { HOME: '${HOME}' } } })
    await expect(library.projectMcp({ workspaceId: workspace.id }))
      .rejects.toMatchObject({ code: 'capability-library/invalid-project-mcp', details: { path, reason: 'servers.repo.env.HOME: only ${credential:REF} templates are accepted' } })
    await writeProjectMcpFile(root, { 'bad name': githubServer })
    await expect(library.list({ workspaceId: workspace.id })).rejects.toMatchObject({ code: 'capability-library/invalid-project-mcp' })
  })
})
