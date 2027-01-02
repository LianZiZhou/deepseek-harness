import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import AgentRegistry, { agentEvents, type Agent, type PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUnpublishedSession, MemorySessionDataService, registerScopedAgent, registerTestAgent, scopedAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { ToolCallId, UserMessage } from '@deepseek-ai/dsh-llm'
import type { McpOAuthAttemptId, McpOAuthAttemptView, McpPublishedTool } from '@deepseek-ai/dsh-mcp-client/types'
import type McpServerManager from '@deepseek-ai/dsh-mcp-manager'
import type { McpManagedServerEntry, McpServerRegistration } from '@deepseek-ai/dsh-mcp-manager'
import type { ApprovalOutcome, ApprovalService } from '@deepseek-ai/dsh-user-approval'
import type { SettingsForms, SettingsPathOp } from '@deepseek-ai/dsh-settings'
import type { SettingsNamespace } from '@deepseek-ai/dsh-settings/types'
import type { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import { emptyDraft } from '@deepseek-ai/dsh-mcp-manager/server-form'
import { SESSION_FORMAT_VERSION, type SessionId } from '@deepseek-ai/dsh-session'
import { createScope } from '@deepseek-ai/dsh-scope'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime, { type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { WorkspaceId, type EnvironmentId, type EnvironmentStore, type Workspace, type WorkspaceGroupId, type WorkspaceGroups, type WorkspaceGroupSummary } from '@deepseek-ai/dsh-workspace'
import type WorkspaceRegistry from '@deepseek-ai/dsh-workspace'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import CapabilityLibrary, {
  type CapabilityLayerChanges, type CapabilityLayerOrder, type CapabilityOverrides, type CapabilityPreviewItem, type CapabilitySessionLayer,
} from '../src/index.ts'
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

/** 在指定位置写入一个可发现的技能；目录名可以与技能名不同。 */
async function putSkill(directory: string, name: string): Promise<void> {
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'SKILL.md'), ['---', `name: ${name}`, `description: ${name} skill`, '---', 'body', ''].join('\n'))
}

interface World {
  ctx: Context
  library: CapabilityLibrary
  workspace: Workspace
  root: string
  /** Servers the library registered with the MCP manager double, by name. */
  registered: Map<string, McpServerRegistration>
  /** Tools the MCP manager double reports for each server's published generation, by server name. */
  published: Map<string, readonly McpPublishedTool[]>
  /** Directory holding the `dsh` and `agents` homes the library's own Skill discovery scans. */
  home: string
  /** The configured entries of the MCP manager double, which the settings double edits. */
  servers: Record<string, Partial<McpManagedServerEntry>>
  /** Path edits the settings double received, by namespace. */
  settingsWrites: { ns: string; ops: readonly SettingsPathOp[] }[]
  /** Secret values the credentials double holds, by reference. */
  secrets: Map<string, string>
  /** 分组服务替身的内容；没有组合分组服务时不起作用。 */
  groups: WorkspaceGroupSummary[]
  /** 已登记的工作区，可以增删。 */
  workspaces: Map<WorkspaceId, Workspace>
  /** 收到 `capability-library/changed` 的次数。 */
  changes: () => number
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
  /** 分组服务替身的初始内容；省略时不组合分组服务。 */
  groups?: readonly WorkspaceGroupSummary[]
  /** `w1` 之外的工作区的目录，按 id 排列。 */
  otherWorkspaces?: Readonly<Record<string, string>>
}

async function setup(options: SetupOptions = {}): Promise<World> {
  const root = options.root ?? await tempDir('project')
  await mkdir(join(root, '.git'), { recursive: true })
  const ctx = new Context()
  await ctx.use(MemorySessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SystemPrompt)
  await ctx.use(ToolRuntime)
  await ctx.use(NativeToolRegistry)
  await ctx.use(AgentRegistry)
  await ctx.use(SkillRegistry)
  await ctx.use(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(options.pool ?? new MemoryMediaPool()))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)

  const workspace = { id: WorkspaceId('w1'), defaultEnvironmentId: brandString<EnvironmentId>('env-w1') } as Workspace
  const directories = new Map<EnvironmentId, string>([[workspace.defaultEnvironmentId, root]])
  const workspaces = new Map<WorkspaceId, Workspace>([[workspace.id, workspace]])
  for (const [id, directory] of Object.entries(options.otherWorkspaces ?? {})) {
    const environment = brandString<EnvironmentId>(`env-${id}`)
    await mkdir(join(directory, '.git'), { recursive: true })
    directories.set(environment, directory)
    workspaces.set(WorkspaceId(id), { id: WorkspaceId(id), defaultEnvironmentId: environment } as Workspace)
  }
  const registry: Pick<WorkspaceRegistry, 'environments' | 'list' | 'get'> = {
    environments: { mainDirectory: id => directories.get(id) } as Pick<EnvironmentStore, 'mainDirectory'> as EnvironmentStore,
    list: () => [...workspaces.values()],
    get: id => workspaces.get(id),
  }
  ctx.provide('workspaceRegistry', registry as WorkspaceRegistry)
  const groups = [...options.groups ?? []]
  if (options.groups !== undefined) ctx.provide('workspaceGroups', { list: () => groups } as Pick<WorkspaceGroups, 'list'> as WorkspaceGroups)
  let changeCount = 0
  ctx.on('capability-library/changed', () => { changeCount += 1 })
  const servers = options.servers ?? { github: {}, linear: {} }
  const registered = new Map<string, McpServerRegistration>()
  const published = new Map<string, readonly McpPublishedTool[]>()
  const manager: Pick<McpServerManager, 'list' | 'entry' | 'register' | 'settingsNamespace' | 'tools'> = {
    tools: name => published.get(name) ?? [],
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
      ctx.emit('settings/document-updated', brandString<SettingsNamespace>(ns), revision)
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
  await ctx.use(CapabilityLibrary, {
    usageRetentionDays: 30, projectMcpIdleMs: 0, projectMcpTrustPrompt: true, skillDiscovery, ...options.config,
  })
  return {
    ctx, library: ctx.capabilityLibrary, workspace, root, registered, published, home, servers, settingsWrites, secrets, groups, workspaces,
    changes: () => changeCount,
  }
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
    first.ctx[Context.components].delete(CapabilityLibrary)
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
      { kind: 'mcp', name: 'github', source: { kind: 'npm', package: '@example/github' }, endpoint: 'npx -y @example/github@1.0.0', scope: 'global', bundled: false, removable: false, present: true, mcpStatus: 'disabled', globalSwitch: 'mcp-manager', globalEnabled: true, overrides: { shared: 'off' }, effective: false, calls: 0 },
      { kind: 'mcp', name: 'remote', source: { kind: 'url', url: 'https://mcp.example.com' }, endpoint: 'https://mcp.example.com/v1/mcp', scope: 'global', bundled: false, removable: false, present: true, mcpStatus: 'disabled', globalSwitch: 'mcp-manager', globalEnabled: true, overrides: {}, effective: true, calls: 0 },
      { kind: 'skill', name: 'runtime-skill', description: 'Runtime skill', source: { kind: 'provider', provider: 'runtime' }, skill: { origin: 'runtime', conflicts: [] }, scope: 'global', bundled: true, removable: false, present: true, globalEnabled: true, overrides: {}, effective: true, calls: 0 },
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

    await expect(library.checkSkillUpdates({})).resolves.toEqual({ added: [], skills: [
      { name: 'cloned', state: 'up-to-date' }, { name: 'copied', state: 'not-updatable', reason: 'not-checkout' },
    ] })
    await commitSkill(upstream, 'second', 'cloned')
    await gitIn(upstream, 'push', '-q', 'origin', 'main')
    await expect(library.checkSkillUpdates({ names: ['cloned', 'in-project'] })).resolves.toEqual({ added: [], skills: [
      { name: 'cloned', state: 'update-available' }, { name: 'in-project', state: 'not-updatable', reason: 'not-user-installed' },
    ] })

    await expect(library.updateSkills({ names: ['cloned', 'copied', 'gone'] })).resolves.toEqual({
      updated: ['cloned'],
      failures: [{ name: 'copied', state: 'not-updatable', reason: 'not-checkout' }, { name: 'gone', state: 'missing' }],
    })
    expect(await readFile(join(skills, 'cloned', 'SKILL.md'), 'utf8')).toContain('second')
    await expect(library.updateSkills({ names: ['Bad Name'] })).rejects.toMatchObject({ code: 'capability-library/invalid-name' })
  })

  it('skips a shadowed or replaced checkout and still updates the other selected checkout', async () => {
    const { library, home, workspace, root } = await setup()
    const userRoot = join(home, 'dsh', 'skills')
    await mkdir(userRoot, { recursive: true })
    for (const name of ['current', 'shadowed', 'replaced']) {
      const { upstream } = await cloneSkill(await tempDir('remote'), join(userRoot, name), name)
      await commitSkill(upstream, 'second', name)
      await gitIn(upstream, 'push', '-q', 'origin', 'main')
    }
    await putSkill(join(root, '.dsh', 'skills', 'project'), 'shadowed')
    const names = ['current', 'shadowed', 'replaced']
    const directories = { current: join(userRoot, 'current'), shadowed: join(userRoot, 'shadowed'), replaced: join(userRoot, 'old') }
    const request = { names, directories, workspaceId: workspace.id }
    expect((await library.checkSkillUpdates(request)).skills.map(item => item.state)).toEqual(['update-available', 'not-updatable', 'not-updatable'])
    expect(await library.updateSkills(request)).toEqual({
      updated: ['current'],
      failures: [{ name: 'shadowed', state: 'missing' }, { name: 'replaced', state: 'not-updatable', reason: 'not-user-installed' }],
    })
    expect(await readFile(join(userRoot, 'current', 'SKILL.md'), 'utf8')).toContain('second')
    for (const name of ['shadowed', 'replaced']) expect(await readFile(join(userRoot, name, 'SKILL.md'), 'utf8')).toContain('first')
  })

  it('lists no filesystem Skills when its own discovery is off', async () => {
    const { library, home } = await setup({ config: { skillDiscovery: { enabled: false, customSkillDirs: [], watch: false } } })
    await mkdir(join(home, 'dsh', 'skills', 'user-made'), { recursive: true })
    await writeFile(join(home, 'dsh', 'skills', 'user-made', 'SKILL.md'), '---\nname: user-made\ndescription: d\n---\nbody\n')
    expect((await library.list({})).items.filter(item => item.kind === 'skill')).toEqual([])
  })

  it('recycles only user-owned directories and leaves unrelated provider paths, bundled and missing Skills alone', async () => {
    const { ctx, library, home } = await setup()
    const root = join(home, 'dsh', 'skills')
    await putSkill(join(root, 'mine'), 'mine')
    const outside = join(home, 'elsewhere', 'skills', 'foreign')
    await putSkill(outside, 'foreign')
    ctx.skills.register({ name: 'shipped', description: 'Shipped', source: 'bundled', content: 'body' })
    ctx.skills.registerProvider(() => ({ name: 'disk', get: () => Promise.resolve(undefined), list: () => Promise.resolve([{
      name: 'foreign', description: 'foreign', invocation: { modelInvocable: true, userInvocable: true }, source: 'user-dsh', provider: 'disk',
      rank: 100, locator: outside, path: join(outside, 'SKILL.md'), resourceBase: { kind: 'directory' as const, path: outside },
    }]) }))
    await library.setGlobalEnabled({ items: [skill('mine')], enabled: false })
    await expect(library.removeSkills({ names: ['mine', 'shipped', 'absent', 'foreign', 'mine'] })).resolves.toEqual({
      removed: ['mine'],
      failures: [{ name: 'shipped', reason: 'not-removable' }, { name: 'absent', reason: 'missing' }, { name: 'foreign', reason: 'not-removable' }],
    })
    expect((await library.list({})).items.filter(item => item.kind === 'skill').map(item => item.name)).toEqual(['foreign', 'shipped'])
    await expect(readFile(join(outside, 'SKILL.md'), 'utf8')).resolves.toContain('foreign')
    await expect(library.removeSkills({ names: ['mine'] })).resolves.toEqual({ removed: [], failures: [{ name: 'mine', reason: 'missing' }] })
    await expect(library.removeSkills({ names: ['Not A Name'] })).rejects.toMatchObject({ code: 'capability-library/invalid-name' })
  })

  it('reports every same-name location and skips ambiguous or replaced Skill selections', async () => {
    const { library, workspace, root, home } = await setup()
    const personal = join(home, 'dsh', 'skills', 'one')
    const shared = join(home, 'agents', 'skills', 'two')
    const project = join(root, '.dsh', 'skills', 'third')
    for (const directory of [personal, shared, project]) await putSkill(directory, 'same')
    const request = { workspaceId: workspace.id, names: ['same'], directories: { same: project } }
    const row = (await library.list(request)).items.find(item => item.name === 'same')
    expect(row).toMatchObject({ scope: 'project', removable: false, skill: {
      origin: 'project-dsh', directory: project, conflicts: [join(personal, 'SKILL.md'), join(shared, 'SKILL.md')],
    } })
    await expect(library.removeSkills({ names: ['same'] })).resolves.toEqual({ removed: [], failures: [{ name: 'same', reason: 'not-removable' }] })
    await expect(library.setSkillSwitch({ ...request, change: { layer: 'global', enabled: false } })).resolves.toEqual({
      changed: [], skipped: [{ name: 'same', reason: 'conflict' }],
    })
    await rm(project, { recursive: true })
    await rm(personal, { recursive: true })
    await expect(library.removeSkills(request)).resolves.toEqual({ removed: [], failures: [{ name: 'same', reason: 'not-removable' }] })
    await expect(readFile(join(shared, 'SKILL.md'), 'utf8')).resolves.toContain('same')
  })

  it('reports committed layer changes and keeps private overrides above shared and global switches', async () => {
    const { library, workspace, home } = await setup()
    const directory = join(home, 'dsh', 'skills', 'one')
    await putSkill(directory, 'one')
    const request = { names: ['one', 'gone', 'one'], workspaceId: workspace.id, directories: { one: directory } }
    const off = { layer: 'global', enabled: false } as const
    await expect(library.setSkillSwitch({ ...request, change: off })).resolves.toEqual({ changed: ['one'], skipped: [{ name: 'gone', reason: 'missing' }] })
    await expect(library.setSkillSwitch({ names: ['one'], change: off })).resolves.toEqual({ changed: [], skipped: [{ name: 'one', reason: 'unchanged' }] })
    await library.setSkillSwitch({ ...request, change: { layer: 'shared', value: 'on' } })
    await library.setSkillSwitch({ ...request, change: { layer: 'private', value: 'off' } })
    const row = async () => (await library.list(request)).items.find(item => item.name === 'one')
    expect(await row()).toMatchObject({ globalEnabled: false, overrides: { private: 'off', shared: 'on' }, effective: false })
    await library.setSkillSwitch({ ...request, change: { layer: 'private', value: 'inherit' } })
    expect(await row()).toMatchObject({ globalEnabled: false, effective: true })
    await expect(library.setSkillSwitch({ names: ['one'], change: { layer: 'shared', value: 'off' } })).rejects.toMatchObject({ code: 'capability-library/project-required' })
  })

  it('restores the original directory after restart only when neither the Skill name nor its path is occupied', async () => {
    const { library, home, ctx } = await setup()
    const directory = join(home, 'agents', 'skills', 'folder')
    await putSkill(directory, 'named')
    await writeFile(join(directory, 'extra.txt'), 'preserved')
    const config = library.config
    await library.removeSkills({ names: ['named'] })
    await ctx.fiber.dispose()
    const restarted = (await setup({ config })).library
    const { skills } = await restarted.listSkillTrash({})
    expect(skills).toMatchObject([{ name: 'named', directory }])
    const id = skills[0]!.id
    const restore = () => restarted.restoreSkills({ ids: [id] })
    const conflict = { restored: [], failures: [{ id, reason: 'conflict' }] }
    await mkdir(directory)
    await expect(restore()).resolves.toEqual(conflict)
    await rm(directory, { recursive: true })
    const other = join(home, 'dsh', 'skills', 'other')
    await putSkill(other, 'named')
    await expect(restore()).resolves.toEqual(conflict)
    await rm(other, { recursive: true })
    await expect(restore()).resolves.toEqual({ restored: ['named'], failures: [] })
    expect(await readFile(join(directory, 'extra.txt'), 'utf8')).toBe('preserved')
    expect((await restarted.list({})).items.some(item => item.name === 'named')).toBe(true)
    expect(await restarted.listSkillTrash({})).toEqual({ skills: [] })
    await expect(restore()).resolves.toEqual({ restored: [], failures: [{ id, reason: 'missing' }] })
  })

  it('refuses to move a directory that another registered Skill uses for resources', async () => {
    const { library, ctx, home } = await setup()
    const directory = join(home, 'dsh', 'skills', 'shared')
    await putSkill(directory, 'primary')
    ctx.skills.register({ name: 'alias', description: 'Alias', source: 'runtime', content: 'body', resourceBase: { kind: 'directory', path: directory } })
    expect((await library.list({})).items.find(item => item.name === 'primary')?.removable).toBe(false)
    expect(await library.removeSkills({ names: ['primary'] })).toEqual({ removed: [], failures: [{ name: 'primary', reason: 'not-removable' }] })
    expect(await readFile(join(directory, 'SKILL.md'), 'utf8')).toContain('primary')
  })

  it('leaves shared Skill trees intact and moves only an independent project directory', async () => {
    const { library, root, workspace } = await setup()
    const parent = join(root, '.agents', 'skills', 'parent')
    const sibling = join(root, '.agents', 'skills', 'sibling')
    await putSkill(parent, 'parent')
    await putSkill(join(parent, 'sub'), 'nested')
    await putSkill(sibling, 'sibling')
    const project = { workspaceId: workspace.id }
    await expect(library.removeSkills({ ...project, names: ['parent', 'sibling'] })).resolves.toEqual({
      removed: ['sibling'], failures: [{ name: 'parent', reason: 'not-removable' }],
    })
    expect(await readFile(join(parent, 'sub', 'SKILL.md'), 'utf8')).toContain('nested')
    expect(await library.listSkillTrash({})).toEqual({ skills: [] })
    const { skills } = await library.listSkillTrash(project)
    expect(skills).toMatchObject([{ name: 'sibling', directory: sibling }])
    const ids = skills.map(skill => skill.id)
    expect((await library.restoreSkills({ ids })).restored).toEqual([])
    expect((await library.restoreSkills({ ...project, ids })).restored).toEqual(['sibling'])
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
    first.ctx[Context.components].delete(CapabilityLibrary)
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
    expect(result).toMatchObject({ isError: true })
    expect(JSON.stringify(result.content)).toContain('MCP server github is not available in this session')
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
    ctx[Context.components].delete(CapabilityLibrary)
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

  it('keeps the fixed set when the refresh is no longer wanted once the new one is computed', async () => {
    const { ctx, library, root } = await setup()
    const agent = await agentIn(ctx, root)
    await library.setGlobalEnabled({ items: [skill('alpha')], enabled: false })
    await library.refreshSession(agent.session, [], () => false)
    expect((await library.effective(agent.session)).enabled(skill('alpha'))).toBe(true)
    await library.refreshSession(agent.session, [], () => true)
    expect((await library.effective(agent.session)).enabled(skill('alpha'))).toBe(false)
  })

  it('drops a change the model was not told about yet when a silent refresh reverts it', async () => {
    const { ctx, library, workspace, root } = await setup()
    const agent = await agentIn(ctx, root)
    await library.setGlobalEnabled({ items: [skill('alpha'), skill('beta')], enabled: false, applyNow: true })
    await library.setProjectOverride({ workspaceId: workspace.id, items: [skill('alpha')], value: 'on', layer: 'private' })
    await library.refreshSession(agent.session, [])
    expect(await preStep(ctx, agent)).toMatchObject({ messages: [{ source: { changes: [{ kind: 'skill', name: 'beta', enabled: false }] } }] })
  })
})

describe('previewSession', () => {
  it('names the layer that decides each item, and agrees with a Session created under the same layers', async () => {
    const { ctx, library, workspace, root, home } = await setup({ servers: { github: { enabled: false }, linear: {}, listed: {} } })
    for (const name of ['alpha', 'beta', 'delta', 'gamma', 'other']) await putSkill(join(home, 'agents', 'skills', name), name)
    ctx.skills.register({ name: 'in-project', description: 'In project', source: 'project-dsh', content: 'body' })
    await writeProjectMcpFile(root, { repo: githubServer })
    await library.setGlobalEnabled({ items: [skill('alpha')], enabled: false })
    await library.setProjectOverride({ workspaceId: workspace.id, items: [skill('beta')], value: 'off', layer: 'shared' })
    await library.setProjectOverride({ workspaceId: workspace.id, items: [skill('delta')], value: 'off', layer: 'private' })
    const request = { workspaceId: workspace.id }
    const results = (items: readonly CapabilityPreviewItem[]) => items.map(({ name, enabled, decidedBy }) => [name, enabled, decidedBy])

    expect(results(await library.previewSession({ ...request, layers: [] }))).toEqual([
      ['github', false, { by: 'library' }],
      ['linear', true, { by: 'default' }],
      ['listed', true, { by: 'default' }],
      ['repo', true, { by: 'project-file' }],
      ['alpha', false, { by: 'library' }],
      ['beta', false, { by: 'shared' }],
      ['delta', false, { by: 'private' }],
      ['gamma', true, { by: 'default' }],
      ['in-project', true, { by: 'project-file' }],
      ['other', true, { by: 'default' }],
    ])

    const layers: CapabilitySessionLayer[] = [
      { skills: { mode: 'only', items: ['alpha'], keep: ['gamma'] }, mcp: { mode: 'only', items: ['listed'] } },
      { skills: { mode: 'add', items: ['beta'] } },
    ]
    const preview = await library.previewSession({ ...request, layers })
    expect(results(preview)).toEqual([
      ['github', false, { by: 'session-layer', index: 0 }],
      ['linear', false, { by: 'session-layer', index: 0 }],
      ['listed', true, { by: 'session-layer', index: 0 }],
      ['repo', true, { by: 'project-file' }],
      ['alpha', true, { by: 'session-layer', index: 0 }],
      ['beta', true, { by: 'session-layer', index: 1 }],
      ['delta', false, { by: 'session-layer', index: 0 }],
      ['gamma', true, { by: 'default' }],
      ['in-project', true, { by: 'project-file' }],
      ['other', false, { by: 'session-layer', index: 0 }],
    ])
    expect(preview.find(({ name }) => name === 'github')).toMatchObject({
      kind: 'mcp', scope: 'global', present: true, mcpStatus: 'disabled', globalEnabled: false, effective: false,
      enabled: false, decidedBy: { by: 'session-layer', index: 0 }, overridden: [],
    })
    expect(preview.flatMap(({ name, overridden }) => overridden.length === 0 ? [] : [[name, overridden]])).toEqual([
      ['alpha', [{ by: 'library' }]],
      ['beta', [{ by: 'shared' }, { by: 'session-layer', index: 0 }]],
    ])

    for (const layer of layers) library.registerSessionLayer(() => layer)
    const effective = await library.effective((await agentIn(ctx, root)).session)
    expect(preview.map(item => effective.enabled(item))).toEqual(preview.map(({ enabled }) => enabled))
  })

  it('covers a Session outside every Workspace and refuses an unknown one', async () => {
    const { library, workspace } = await setup({ servers: { github: {} } })
    await library.setProjectOverride({ workspaceId: workspace.id, items: [mcp('github')], value: 'off', layer: 'private' })
    expect(await library.previewSession({ layers: [] })).toMatchObject([{ name: 'github', enabled: true, decidedBy: { by: 'default' } }])
    await expect(library.previewSession({ workspaceId: WorkspaceId('gone'), layers: [] })).rejects.toMatchObject({ code: 'capability-library/unknown-workspace' })
  })
})

describe('workspace group layers', () => {
  const G1 = brandString<WorkspaceGroupId>('g1')
  const inGroup = (id: string, ...members: string[]): WorkspaceGroupSummary => ({
    id: brandString<WorkspaceGroupId>(id), title: `Group ${id}`, workspaceIds: members.map(member => WorkspaceId(member)),
  })
  const only = (skills: CapabilityOverrides['skills'], servers: CapabilityOverrides['mcp'] = {}): CapabilityOverrides => ({ skills, mcp: servers })
  /** 在读取到的版本上保存。 */
  const save = async (library: CapabilityLibrary, changes: CapabilityLayerChanges) =>
    library.saveLayers({ ...changes, expectedRevision: (await library.layers()).revision })
  /** 用新的分组替换全部分组，像分组的配置刚被保存那样通知。 */
  const regroup = ({ ctx, groups }: World, ...next: WorkspaceGroupSummary[]): void => {
    groups.splice(0, groups.length, ...next)
    ctx.emit('settings/document-updated', brandString<SettingsNamespace>('ui-workspace-grouping'), 1)
  }
  /** 项目的 MCP 服务器 `repo` 已获得信任，并有一个会话在运行。 */
  const trustedRepo = async (world: World): Promise<void> => {
    const { ctx, library, workspace, root } = world
    await writeProjectMcpFile(root, { repo: githubServer })
    const { hash } = (await library.projectMcp({ workspaceId: workspace.id })).servers[0]!
    await library.trustProjectMcp({ workspaceId: workspace.id, servers: [{ name: 'repo', hash }] })
    await agentIn(ctx, root)
  }

  it.each([
    {
      order: undefined,
      expected: {
        alpha: [true, { by: 'group', groupId: G1 }, [{ by: 'library' }]],
        beta: [false, { by: 'shared' }, [{ by: 'group', groupId: G1 }]],
        gamma: [false, { by: 'private' }, [{ by: 'group', groupId: G1 }]],
        delta: [true, { by: 'private' }, [{ by: 'library' }, { by: 'group', groupId: G1 }, { by: 'shared' }]],
        same: [false, { by: 'private' }, []],
        github: [false, { by: 'group', groupId: G1 }, []],
        linear: [true, { by: 'shared' }, [{ by: 'group', groupId: G1 }]],
      },
    },
    {
      order: 'group-first' as const,
      expected: {
        alpha: [true, { by: 'group', groupId: G1 }, [{ by: 'library' }]],
        beta: [true, { by: 'group', groupId: G1 }, [{ by: 'shared' }]],
        gamma: [true, { by: 'group', groupId: G1 }, [{ by: 'private' }]],
        delta: [false, { by: 'group', groupId: G1 }, [{ by: 'private' }]],
        same: [false, { by: 'group', groupId: G1 }, []],
        github: [false, { by: 'group', groupId: G1 }, []],
        linear: [false, { by: 'group', groupId: G1 }, [{ by: 'shared' }]],
      },
    },
  ])('resolves every item with the group layer under order $order as a new Session does', async ({ order, expected }) => {
    const { ctx, library, workspace, root } = await setup({ groups: [inGroup('g1', 'w1')] })
    if (order !== undefined) library.registerLayerOrder(() => order)
    await library.setGlobalEnabled({ items: [skill('alpha'), skill('delta')], enabled: false })
    await save(library, {
      groups: { g1: only({ alpha: 'on', beta: 'on', gamma: 'on', delta: 'off', same: 'off' }, { github: 'off', linear: 'off' }) },
      workspaces: { w1: only({ gamma: 'off', delta: 'on', same: 'off' }) },
    })
    await library.setProjectOverride({ workspaceId: workspace.id, items: [skill('beta'), skill('delta')], value: 'off', layer: 'shared' })
    await library.setProjectOverride({ workspaceId: workspace.id, items: [mcp('linear')], value: 'on', layer: 'shared' })

    const preview = await library.previewSession({ workspaceId: workspace.id, layers: [] })
    expect(Object.fromEntries(preview.map(({ name, enabled, decidedBy, overridden }) => [name, [enabled, decidedBy, overridden]])))
      .toEqual(expected)
    const { session } = await agentIn(ctx, root)
    const effective = await library.effective(session)
    expect(preview.map(item => effective.enabled(item))).toEqual(preview.map(({ enabled }) => enabled))
    const outside = await library.effective((await agentIn(ctx, await tempDir('outside'))).session)
    expect(['alpha', 'beta'].map(name => outside.enabled(skill(name)))).toEqual([false, true])
  })

  it('lists the group of a project with its override, including items only the group names', async () => {
    const { library, workspace } = await setup({ groups: [inGroup('g1', 'w1')] })
    await save(library, { groups: { g1: only({ absent: 'off' }, { github: 'off' }) }, workspaces: { w1: only({}, { github: 'on' }) } })
    const listed = await library.list({ workspaceId: workspace.id })
    expect(listed.group).toEqual({ id: G1, title: 'Group g1', aboveProject: false })
    expect(listed.items.map(({ name, present, overrides, effective }) => [name, present, overrides, effective])).toEqual([
      ['github', true, { group: 'off', private: 'on' }, true],
      ['linear', true, {}, true],
      ['absent', false, { group: 'off' }, false],
    ])
    library.registerLayerOrder(() => 'group-first')
    const above = await library.list({ workspaceId: workspace.id })
    expect(above.group?.aboveProject).toBe(true)
    expect(above.items.find(({ name }) => name === 'github')).toMatchObject({ overrides: { group: 'off', private: 'on' }, effective: false })
    expect(await library.list({})).not.toHaveProperty('group')
  })

  it('hides the tools of an MCP server the group switches off', async () => {
    const { ctx, library, root } = await setup({ groups: [inGroup('g1', 'w1')] })
    ctx.tools.register(tool('mcp__plugin__search'))
    await save(library, { groups: { g1: only({}, { plugin: 'off' }) } })
    expect(ctx.tools.getAll(await agentIn(ctx, root))).toEqual([])
  })

  it('saves several groups and projects at once, and deletes a layer that becomes empty', async () => {
    const pool = new MemoryMediaPool()
    const { library, changes } = await setup({ pool, groups: [inGroup('g1', 'w1'), inGroup('g2', 'w2')], otherWorkspaces: { w2: await tempDir('second') } })
    const before = await library.layers()
    expect(before).toMatchObject({ groups: {}, workspaces: {} })
    const saved = await library.saveLayers({
      expectedRevision: before.revision,
      groups: { g1: only({ alpha: 'off' }), g2: only({}, { github: 'on' }) },
      workspaces: { w1: only({ alpha: 'on' }), w2: only({ beta: 'off' }) },
    })
    expect(saved).toMatchObject({
      groups: { g1: only({ alpha: 'off' }), g2: only({}, { github: 'on' }) },
      workspaces: { w1: only({ alpha: 'on' }), w2: only({ beta: 'off' }) },
    })
    expect(saved.revision).not.toBe(before.revision)
    expect(changes()).toBe(1)

    const cleared = await library.saveLayers({ expectedRevision: saved.revision, groups: { g1: only({}) }, workspaces: { w2: only({}) } })
    expect(cleared.groups).toEqual({ g2: only({}, { github: 'on' }) })
    expect(cleared.workspaces).toEqual({ w1: only({ alpha: 'on' }) })
    const tables = pool.media.get('capability_library')?.tables
    expect([[...tables?.get('groups')?.keys() ?? []], [...tables?.get('projects')?.keys() ?? []]]).toEqual([['g2'], ['w1']])

    expect(await library.saveLayers({ expectedRevision: cleared.revision, groups: { g1: only({}), g2: only({}, { github: 'on' }) } })).toEqual(cleared)
    expect(changes()).toBe(2)
  })

  it('refuses a stale save, also after another writer changed a project layer', async () => {
    const { library, workspace } = await setup({ groups: [inGroup('g1', 'w1')] })
    const { revision } = await library.layers()
    await library.setProjectOverride({ workspaceId: workspace.id, items: [skill('alpha')], value: 'off', layer: 'private' })
    const current = await library.layers()
    await expect(library.saveLayers({ expectedRevision: revision, groups: { g1: only({ beta: 'off' }) } }))
      .rejects.toMatchObject({ code: 'capability-library/layers-conflict', details: { revision: current.revision } })
    const [first, second] = await Promise.allSettled([
      library.saveLayers({ expectedRevision: current.revision, groups: { g1: only({ beta: 'off' }) } }),
      library.saveLayers({ expectedRevision: current.revision, groups: { g1: only({ gamma: 'off' }) } }),
    ])
    expect([first.status, second.status]).toEqual(['fulfilled', 'rejected'])
    expect(await library.layers()).toMatchObject({ groups: { g1: only({ beta: 'off' }) }, workspaces: { w1: only({ alpha: 'off' }) } })
  })

  it('writes nothing when any part of a save is refused or the storage fails', async () => {
    const pool = new MemoryMediaPool()
    const { library, changes } = await setup({ pool, groups: [inGroup('g1', 'w1')] })
    const before = await save(library, { groups: { g1: only({ alpha: 'off' }) } })
    const valid = { groups: { g1: only({ beta: 'off' }) } }
    await expect(save(library, { groups: { ...valid.groups, gone: only({}) } }))
      .rejects.toMatchObject({ code: 'capability-library/unknown-group', details: { groupId: 'gone' } })
    await expect(save(library, { ...valid, workspaces: { gone: only({}) } })).rejects.toMatchObject({ code: 'capability-library/unknown-workspace' })
    await expect(save(library, { ...valid, workspaces: { w1: only({ 'Bad Name': 'on' }) } }))
      .rejects.toMatchObject({ code: 'capability-library/invalid-name', details: { kind: 'skill', name: 'Bad Name' } })
    pool.failNextWrites = 1
    await expect(save(library, { ...valid, workspaces: { w1: only({ alpha: 'on' }) } })).rejects.toThrow(/injected/)
    expect(await library.layers()).toEqual(before)
    expect(changes()).toBe(1)
  })

  it('keeps group layers and the revision across a restart', async () => {
    const pool = new MemoryMediaPool()
    const groups = [inGroup('g1', 'w1')]
    const first = await setup({ pool, groups })
    const saved = await save(first.library, { groups: { g1: only({ alpha: 'off' }) }, workspaces: { w1: only({ beta: 'off' }) } })
    first.ctx[Context.components].delete(CapabilityLibrary)
    const second = await setup({ pool, groups, root: first.root })
    expect(await second.library.layers()).toEqual(saved)
    expect((await second.library.effective((await agentIn(second.ctx, second.root)).session)).enabled(skill('alpha'))).toBe(false)
  })

  it('follows membership changes for new Sessions, keeps open Sessions, and ignores the layer of a deleted group', async () => {
    const pool = new MemoryMediaPool()
    const world = await setup({ pool, groups: [inGroup('g1'), inGroup('g2', 'w1')] })
    const { ctx, library, root, changes } = world
    const alpha = async () => (await library.effective((await agentIn(ctx, root)).session)).enabled(skill('alpha'))
    const { revision } = await save(library, { groups: { g1: only({ alpha: 'off' }) } })
    const open = await agentIn(ctx, root)
    expect((await library.effective(open.session)).enabled(skill('alpha'))).toBe(true)

    regroup(world, inGroup('g1', 'w1'), inGroup('g2'))
    expect(changes()).toBe(2)
    expect(await alpha()).toBe(false)
    expect((await library.effective(open.session)).enabled(skill('alpha'))).toBe(true)
    regroup(world, inGroup('g1', 'w1'), inGroup('g2'))
    expect(changes()).toBe(2)

    regroup(world, inGroup('g2'))
    expect(changes()).toBe(3)
    expect(await alpha()).toBe(true)
    expect(await library.layers()).toEqual({ revision, groups: {}, workspaces: {} })
    await expect(save(library, { groups: { g1: only({}) } })).rejects.toMatchObject({ code: 'capability-library/unknown-group' })
    expect(pool.media.get('capability_library')?.tables.get('groups')?.get('g1')).toEqual(only({ alpha: 'off' }))
  })

  it('ignores group layers without a group service and follows the service as it comes and goes', async () => {
    const pool = new MemoryMediaPool()
    const first = await setup({ pool, groups: [inGroup('g1', 'w1')] })
    await save(first.library, { groups: { g1: only({ alpha: 'off' }) } })
    first.ctx[Context.components].delete(CapabilityLibrary)

    const { ctx, library, workspace, changes } = await setup({ pool, root: first.root })
    const alpha = async () => (await library.previewSession({ workspaceId: workspace.id, layers: [] })).find(({ name }) => name === 'alpha')?.enabled
    expect(await alpha()).toBeUndefined()
    expect((await library.layers()).groups).toEqual({})
    const provider = { name: 'groups', provide: ['workspaceGroups'], apply: (child: Context) => {
      child.provide('workspaceGroups', { list: () => [inGroup('g1', 'w1')] } as Pick<WorkspaceGroups, 'list'> as WorkspaceGroups)
    } }
    await ctx.use(provider)
    await vi.waitFor(() => { expect(changes()).toBe(1) })
    expect(await alpha()).toBe(false)
    ctx[Context.components].delete(provider)
    await vi.waitFor(() => { expect(changes()).toBe(2) })
    expect(await alpha()).toBeUndefined()
  })

  it('takes the order from one registration and follows a refresh, for new Sessions only', async () => {
    const { ctx, library, root, changes } = await setup({ groups: [inGroup('g1', 'w1')] })
    await save(library, { groups: { g1: only({ alpha: 'off' }) }, workspaces: { w1: only({ alpha: 'on' }) } })
    const alpha = async () => (await library.effective((await agentIn(ctx, root)).session)).enabled(skill('alpha'))
    let order: CapabilityLayerOrder = 'project-first'
    const dispose = library.registerLayerOrder(() => order)
    expect(() => library.registerLayerOrder(() => 'group-first')).toThrow(/already supplies the layer order/)
    const open = await agentIn(ctx, root)
    expect(changes()).toBe(1)

    order = 'group-first'
    await library.refreshLayers()
    expect(changes()).toBe(2)
    expect(await alpha()).toBe(false)
    expect((await library.effective(open.session)).enabled(skill('alpha'))).toBe(true)

    dispose()
    expect(changes()).toBe(3)
    expect(await alpha()).toBe(true)
    library.registerLayerOrder(() => 'project-first')
    expect(changes()).toBe(3)
  })

  it('starts and stops the project MCP servers of open projects when the group layer, its members, or the order changes', async () => {
    const world = await setup({ groups: [inGroup('g1', 'w1')] })
    const { ctx, library, workspace, registered } = world
    const saveGroup = (value: 'on' | 'off') => save(library, { groups: { g1: only({}, { repo: value }) } })
    const running = () => [...registered.keys()]
    await saveGroup('off')
    await trustedRepo(world)
    expect(running()).toEqual([])
    expect((await library.projectMcp({ workspaceId: workspace.id })).servers[0]).toMatchObject({ trust: 'trusted', mounted: false })
    await saveGroup('on')
    expect(running()).toEqual(['repo'])
    // 已打开的会话不使用这个服务器，所以分组关闭它之后就停止。
    await saveGroup('off')
    expect(running()).toEqual([])

    regroup(world, inGroup('g1'))
    await vi.waitFor(() => { expect(running()).toEqual(['repo']) })
    regroup(world, inGroup('g1', 'w1'))
    await vi.waitFor(() => { expect(running()).toEqual([]) })

    await library.setProjectOverride({ workspaceId: workspace.id, items: [mcp('repo')], value: 'on', layer: 'private' })
    expect(running()).toEqual(['repo'])
    const dispose = library.registerLayerOrder(() => 'group-first')
    await vi.waitFor(() => { expect(running()).toEqual([]) })
    dispose()
    await vi.waitFor(() => { expect(running()).toEqual(['repo']) })
    expect(ctx.agents.list()).toHaveLength(1)
  })

  it('never trusts a project MCP server because the group switches it on', async () => {
    const { ctx, library, workspace, root, registered } = await setup({ groups: [inGroup('g1', 'w1')] })
    await writeProjectMcpFile(root, { repo: githubServer })
    await agentIn(ctx, root)
    await save(library, { groups: { g1: only({}, { repo: 'on' }) } })
    expect(registered.size).toBe(0)
    expect((await library.projectMcp({ workspaceId: workspace.id })).servers[0]).toMatchObject({ trust: 'untrusted', mounted: false })
  })

  it('announces library-wide and shared-file switches once each', async () => {
    const { library, workspace, changes } = await setup({ groups: [inGroup('g1', 'w1')] })
    await library.setGlobalEnabled({ items: [skill('alpha')], enabled: false })
    expect(changes()).toBe(1)
    await library.setGlobalEnabled({ items: [mcp('github')], enabled: false })
    expect(changes()).toBe(2)
    await library.setProjectOverride({ workspaceId: workspace.id, items: [skill('alpha')], value: 'on', layer: 'shared' })
    expect(changes()).toBe(3)
    await library.setProjectOverride({ workspaceId: workspace.id, items: [skill('alpha')], value: 'on', layer: 'private' })
    expect(changes()).toBe(4)
  })

  it('previews staged layers and a staged order exactly as saving them would, and stores nothing', async () => {
    const { ctx, library, workspace, root } = await setup({ groups: [inGroup('g1', 'w1')] })
    const saved = await save(library, { groups: { g1: only({ alpha: 'on' }) }, workspaces: { w1: only({ alpha: 'off', beta: 'off' }) } })
    const changes = { groups: { g1: only({ alpha: 'off', gamma: 'off' }, { github: 'off' }) }, workspaces: { w1: only({ alpha: 'on', gamma: 'on' }) } }
    const layers: CapabilitySessionLayer[] = [{ mcp: { mode: 'only', items: ['github'] } }]
    const staged = await library.previewSession({ workspaceId: workspace.id, layers, changes, order: 'group-first' })
    expect(await library.layers()).toEqual(saved)
    expect(staged.map(({ name, overrides, enabled, decidedBy }) => [name, overrides, enabled, decidedBy])).toEqual([
      ['github', { group: 'off' }, true, { by: 'session-layer', index: 0 }],
      ['linear', {}, false, { by: 'session-layer', index: 0 }],
      ['alpha', { group: 'off', private: 'on' }, false, { by: 'group', groupId: G1 }],
      ['gamma', { group: 'off', private: 'on' }, false, { by: 'group', groupId: G1 }],
    ])
    for (const refused of [{ groups: { gone: only({}) } }, { workspaces: { gone: only({}) } }, { groups: { g1: only({ 'Bad Name': 'on' }) } }] satisfies CapabilityLayerChanges[]) {
      await expect(library.previewSession({ workspaceId: workspace.id, layers, changes: refused })).rejects.toMatchObject({
        code: expect.stringMatching(/^capability-library\/(unknown-group|unknown-workspace|invalid-name)$/) as string,
      })
    }

    await save(library, changes)
    library.registerLayerOrder(() => 'group-first')
    library.registerSessionLayer(() => layers[0])
    expect(await library.previewSession({ workspaceId: workspace.id, layers })).toEqual(staged)
    const effective = await library.effective((await agentIn(ctx, root)).session)
    expect(staged.map(item => effective.enabled(item))).toEqual(staged.map(({ enabled }) => enabled))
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

  it('strips embedded credentials and query data from the displayed git origin', async () => {
    const root = await tempDir('remote')
    await mkdir(join(root, '.git'))
    await writeFile(join(root, '.git', 'config'), '[remote "origin"]\n  url = https://user:secret@example.com/skills.git?token=private\n')
    expect(await skillDirectorySource(root)).toEqual({ kind: 'git', root, url: 'https://example.com/skills.git' })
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
    expect((await library.projectMcp({ workspaceId: workspace.id })).servers[0]).toMatchObject({ trust: 'trusted', mounted: true, mcpStatus: 'connecting' })
    expect((await library.list({ workspaceId: workspace.id })).items.find(item => item.name === 'repo'))
      .toMatchObject({ kind: 'mcp', scope: 'project', mcpStatus: 'connecting', bundled: false, present: true, source: { kind: 'command', command: 'node' }, effective: true })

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
    ctx[Context.components].delete(CapabilityLibrary)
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

describe('library management', () => {
  it('hides switched-off MCP tools from new Sessions and lists them with the server\'s other tools', async () => {
    const { ctx, library, root, changes, published } = await setup({ servers: { github: {}, 'github__x': {} } })
    const definitions = ['mcp__github__search', 'mcp__github__delete', 'mcp__github__x__other'].map(tool)
    for (const definition of definitions) ctx.tools.register(definition)
    published.set('github', definitions.slice(0, 2))
    const before = await agentIn(ctx, root)
    await library.setMcpTools({ server: 'github', tools: ['delete', 'gone'], enabled: false })
    expect(library.mcpTools({ server: 'github' })).toEqual([
      { name: 'delete', description: 'mcp__github__delete', enabled: false }, { name: 'gone', description: '', enabled: false },
      { name: 'search', description: 'mcp__github__search', enabled: true },
    ])
    const names = (agent: Agent): string[] => ctx.tools.getAll(agent).map(({ name }) => name).filter(name => name.startsWith('mcp__')).sort()
    expect(names(before)).toEqual(['mcp__github__delete', 'mcp__github__search', 'mcp__github__x__other'])
    expect(changes()).toBe(1)
    await library.refreshSession(before.session, [])
    expect(names(before)).toEqual(['mcp__github__search', 'mcp__github__x__other'])
    expect(names(await agentIn(ctx, root))).toEqual(['mcp__github__search', 'mcp__github__x__other'])
    await library.setMcpTools({ server: 'github', tools: ['delete', 'gone'], enabled: true })
    expect(names(await agentIn(ctx, root))).toHaveLength(3)
  })

  it('lists and switches the published tools of a server whose tools the unscoped registry does not show', async () => {
    const { ctx, library, published } = await setup({ servers: { github: {} } })
    published.set('github', [{ name: 'mcp__github__search', description: 'Search.' }, { name: 'mcp__github__delete', description: 'Delete.' }])
    expect(ctx.tools.getAll()).toEqual([])
    await library.setMcpTools({ server: 'github', tools: ['delete'], enabled: false })
    expect(library.mcpTools({ server: 'github' })).toEqual([
      { name: 'delete', description: 'Delete.', enabled: false }, { name: 'search', description: 'Search.', enabled: true },
    ])
    published.delete('github')
    expect(library.mcpTools({ server: 'github' })).toEqual([{ name: 'delete', description: '', enabled: false }])
  })

  it('refuses calls of a switched-off tool an on-demand server loaded into the Agent\'s own scope', async () => {
    const { ctx, library, root } = await setup({ servers: { github: {} } })
    await library.setMcpTools({ server: 'github', tools: ['delete'], enabled: false })
    const agent = await agentIn(ctx, root)
    const loaded = createScope(ctx, agent)
    for (const name of ['mcp__github__search', 'mcp__github__delete']) loaded.ctx.get('tools')!.register(tool(name))
    const call = (name: string) => executeToolFixture(ctx, {
      signal: new AbortController().signal, callId: brandString<ToolCallId>(name), name, arguments: {}, agent,
    })
    expect(await call('mcp__github__search')).toMatchObject({ isError: false })
    const refused = await call('mcp__github__delete')
    expect(refused).toMatchObject({ isError: true })
    expect(JSON.stringify(refused.content)).toContain('The user switched off mcp__github__delete')
    await library.setMcpTools({ server: 'github', tools: ['delete'], enabled: true })
    await library.refreshSession(agent.session, [])
    expect(await call('mcp__github__delete')).toMatchObject({ isError: false })

    await library.setGlobalEnabled({ items: [{ kind: 'mcp', name: 'github' }], enabled: false })
    await library.refreshSession(agent.session, [])
    const offline = await call('mcp__github__search')
    expect(offline).toMatchObject({ isError: true })
    expect(JSON.stringify(offline.content)).toContain('MCP server github is not available in this session')
  })

  it('returns the sign-in page of a server once the manager knows it, and reports a sign-in that ends without one', async () => {
    const { ctx, library } = await setup()
    const { signal } = new AbortController()
    let authorization: McpOAuthAttemptView = { id: brandString<McpOAuthAttemptId>('attempt'), phase: 'starting' }
    const publish = async (next: Partial<McpOAuthAttemptView>): Promise<void> => {
      authorization = { ...authorization, ...next }
      await ctx.parallel('mcp-manager/status', 'linear', { state: 'connecting', attempt: 0 })
    }
    Object.assign(ctx.mcpManager, {
      list: () => [{ name: 'linear', configured: true, status: { state: 'connecting', attempt: 0 }, authorization }],
      startAuthorization: (name: string) => (name === 'linear' ? Promise.resolve(authorization) : Promise.reject(new Error('OAuth is not configured for this server'))),
    })
    const page = library.signInMcpServer({ name: 'linear' }, signal)
    await publish({ phase: 'waiting-browser', authorizationUrl: 'https://linear.example/authorize' })
    await expect(page).resolves.toEqual({ url: 'https://linear.example/authorize' })

    authorization = { id: authorization.id, phase: 'starting' }
    const refused = expect(library.signInMcpServer({ name: 'linear' }, signal)).rejects.toMatchObject({
      code: 'capability-library/mcp-refused', message: expect.stringContaining('registration refused') as string,
    })
    await publish({ phase: 'failed', lastError: 'registration refused' })
    await refused
    await expect(library.signInMcpServer({ name: 'github' }, signal)).rejects.toMatchObject({ code: 'capability-library/mcp-refused' })
    authorization = { id: authorization.id, phase: 'starting' }
    const ended = new AbortController()
    const abandoned = expect(library.signInMcpServer({ name: 'linear' }, ended.signal)).rejects.toMatchObject({ code: 'capability-library/mcp-refused' })
    ended.abort()
    await abandoned
  })

  it('stores a chosen icon and refuses other data', async () => {
    const { library } = await setup()
    const image = `data:image/png;base64,${Buffer.from('png').toString('base64')}`
    await library.setItemIcon({ ...mcp('github'), image })
    expect((await library.list({})).items.find(item => item.name === 'github')?.icon).toBe(image)
    for (const other of ['https://example.com/a.png', 'data:image/svg+xml;base64,PHN2Zz4=', `data:image/png;base64,${'A'.repeat(200_000)}`]) {
      await expect(library.setItemIcon({ ...mcp('github'), image: other })).rejects.toMatchObject({ code: 'capability-library/invalid-icon' })
    }
    await library.setItemIcon({ ...mcp('github'), image: null })
    expect((await library.list({})).items.find(item => item.name === 'github')?.icon).toBeUndefined()
  })

  it('reports calls by hour and day, and servers without a call for 30 days', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 10, 1, 12) })
    const { ctx, library } = await setup({ servers: { github: {}, linear: {}, off: { enabled: false } } })
    ctx.tools.register(tool('mcp__github__search'))
    await expect(library.usageHistory()).resolves.toEqual({ days: 30, items: [], unusedServers: [] })
    vi.setSystemTime(Date.UTC(2026, 11, 1, 12))
    await executeToolFixture(ctx, {
      signal: new AbortController().signal, callId: brandString<ToolCallId>('call'), name: 'mcp__github__search', arguments: {},
    })
    const usage = await library.usageHistory()
    expect(usage.unusedServers).toEqual(['linear'])
    expect(usage.items).toMatchObject([{ kind: 'mcp', name: 'github', lastUsedAt: Date.UTC(2026, 11, 1, 12) }])
    expect([usage.items[0]?.hours.at(-1), usage.items[0]?.days.at(-1)]).toEqual([1, 1])
  })

  it('imports MCP servers of another agent one after another and removes several at once', async () => {
    const agentHome = await tempDir('agents')
    await writeFile(join(agentHome, '.claude.json'), JSON.stringify({ mcpServers: {
      github: { command: 'node', args: ['mine.js'], env: { API_KEY: 'value' } }, docs: { type: 'http', url: 'https://docs.example/mcp' },
      old: { type: 'sse', url: 'https://old.example/sse' },
    } }))
    const { library, servers, secrets } = await setup({ config: { agentFolders: { enabled: true, home: agentHome } } })
    const names = (await library.agentMcp()).servers.map(({ agent, name }) => ({ agent, name }))
    await expect(library.importAgentMcp({ servers: names, revision: 0 })).resolves.toEqual({
      changed: ['github-2', 'docs'],
      failures: [{ name: 'old', message: 'it uses server-sent events, which the MCP manager does not support' }],
    })
    expect(servers['github-2']).toMatchObject({ command: 'node', env: { API_KEY: '${credential:MCP_GITHUB_2_ENV_API_KEY}' }, enabled: true })
    expect(secrets.get('MCP_GITHUB_2_ENV_API_KEY')).toBe('value')
    expect((await library.agentMcp()).servers.map(({ existing }) => existing?.name)).toEqual(['github-2', 'docs', undefined])

    await expect(library.removeMcpServers({ names: ['docs'], revision: 0 })).rejects.toMatchObject({ code: 'capability-library/mcp-conflict' })
    const listed = library.configuredMcp()
    await expect(library.removeMcpServers({ names: ['docs', 'github-2', 'none'], revision: listed.available ? listed.revision : -1 })).resolves.toMatchObject({
      changed: ['docs', 'github-2'], failures: [{ name: 'none' }],
    })
    expect(Object.keys(servers)).toEqual(['github', 'linear'])
  })

  it('adds servers from pasted README configuration and asks for the values it leaves open', async () => {
    const { library, servers, secrets } = await setup()
    const text = `
      // from the README
      { "mcpServers": {
        "github": { "command": "npx", "args": ["-y", "@example/github"], "env": { "GITHUB_TOKEN": "<YOUR_TOKEN>", "GITHUB_HOST": "example.com" } },
        "docs": { "url": "https://docs.example/mcp", "headers": { "X-Api-Key": "abc-value" } },
      } }`
    const read = library.readMcpConfig({ text })
    expect(read.servers).toMatchObject([
      {
        name: 'github', endpoint: 'npx -y @example/github', needs: ['GITHUB_TOKEN'],
        draft: { name: 'github-2', env: [{ key: 'GITHUB_HOST', value: 'example.com', secret: false }, { key: 'GITHUB_TOKEN', value: '', secret: true }] },
      },
      { name: 'docs', needs: [], draft: { name: 'docs', url: 'https://docs.example/mcp' } },
    ])
    await expect(library.importMcpConfig({ text, names: ['github', 'docs', 'none'], revision: 0 })).resolves.toEqual({
      changed: ['docs'],
      failures: [{ name: 'github', message: 'GITHUB_TOKEN needs a value' }, { name: 'none', message: 'the text does not define this server' }],
    })
    expect(servers.docs).toMatchObject({ url: 'https://docs.example/mcp', headers: { 'X-Api-Key': '${credential:MCP_DOCS_HEADER_X_API_KEY}' } })
    expect(secrets.get('MCP_DOCS_HEADER_X_API_KEY')).toBe('abc-value')
  })

  it.each([
    ['one entry without the outer braces', '"files": { "command": "npx", "args": ["-y", "@example/files"] }', 'files'],
    ['the fields of one server', '{ "command": "uvx", "args": ["mcp-server-sqlite"] }', 'sqlite'],
    ['a remote server without a name', '{ "url": "https://mcp.linear.app/mcp" }', 'linear'],
    ['VS Code settings', '{ "mcp": { "servers": { "one": { "type": "http", "url": "https://one.example/mcp" } } } }', 'one'],
    ['Codex TOML', '[mcp_servers.two]\ncommand = "node"\nargs = ["two.js"]', 'two'],
  ])('reads %s', async (_form, text, name) => {
    const { library } = await setup()
    expect(library.readMcpConfig({ text }).servers.map(server => server.name)).toEqual([name])
  })

  it.each(['npm install something', '{ "name": "package" }', '[]'])('refuses pasted text without a server: %s', async (text) => {
    const { library } = await setup()
    expect(() => library.readMcpConfig({ text })).toThrow(expect.objectContaining({ code: 'capability-library/invalid-mcp-config' }))
  })

  it('adopts another agent\'s Skill, shows it in detail, and creates new ones where the user picks', async () => {
    const agentHome = await tempDir('agents')
    await putSkill(join(agentHome, '.claude', 'skills', 'review'), 'review')
    const { library, home, workspace, root } = await setup({ config: { agentFolders: { enabled: true, home: agentHome } } })
    const { probe } = await library.agentSkills()
    expect(probe.skills).toMatchObject([{ name: 'review', agent: 'Claude Code', path: join(agentHome, '.claude', 'skills', 'review') }])
    await library.installSkills({ id: probe.id, paths: probe.skills.map(({ path }) => path), target: 'user-agents' })
    await expect(library.skillDetail({ name: 'review' })).resolves.toMatchObject({
      directory: join(home, 'agents', 'skills', 'review'), body: 'body\n', files: [{ path: 'SKILL.md' }], findings: [],
    })
    expect((await library.agentSkills()).probe.skills[0]?.existing).toMatchObject({ sameSource: true })

    await library.createSkill({ name: 'fresh', description: 'New', instructions: 'Do it.', target: 'project-dsh', workspaceId: workspace.id })
    expect(await readFile(join(root, '.dsh', 'skills', 'fresh', 'SKILL.md'), 'utf8')).toContain('Do it.')
    await expect(library.createSkill({ name: 'fresh', description: 'New', instructions: '', target: 'project-dsh' }))
      .rejects.toMatchObject({ code: 'capability-library/project-required' })
    await expect(library.skillDetail({ name: 'absent' })).rejects.toMatchObject({ code: 'capability-library/unknown-skill' })
  })

  it('refuses the public catalogs when they are switched off', async () => {
    const discover = { ...CapabilityLibrary.Config({}).discover, enabled: false, remoteIcons: false }
    const { library } = await setup({ config: { discover } })
    expect((await library.list({})).remoteIcons).toBe(false)
    await expect(library.discoverSkills({ query: '' })).rejects.toMatchObject({ code: 'capability-library/discover-disabled' })
    await expect(library.discoverMcp({ query: '' })).rejects.toMatchObject({ code: 'capability-library/discover-disabled' })
  })
})
