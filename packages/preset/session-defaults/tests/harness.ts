/** 真实的 Agent 循环、权限预设和默认模型，加上可以由测试改动的会话模式、工作区和分组。 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle, ModelSelection } from '@deepseek-ai/dsh-agent'
import AgentDefaultModelConfig from '@deepseek-ai/dsh-agent-default-model'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { agentPresetProjectionDefinition, type AgentPresetRegistry } from '@deepseek-ai/dsh-agent-preset-registry'
import { brandString } from '@deepseek-ai/dsh-brand'
import CapabilityLibrary from '@deepseek-ai/dsh-capability-library'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { LlmModelInfo, LlmResolvedModelInfo, ReasoningEffortId, StreamChunk } from '@deepseek-ai/dsh-llm'
import PermissionPresetService from '@deepseek-ai/dsh-permission-presets'
import PromptPresetStore, { type PromptPreset } from '@deepseek-ai/dsh-prompt-presets'
import ScenarioKitStore, { type ScenarioKit } from '@deepseek-ai/dsh-scenario-kits'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import type { EnvironmentId, Workspace, WorkspaceGroupId, WorkspaceGroups, WorkspaceId, WorkspaceRegistry } from '@deepseek-ai/dsh-workspace'
import SessionDefaultsService from '@deepseek-ai/dsh-session-defaults'
import type { AppliedDefaults, SessionDefaultsSettings } from '@deepseek-ai/dsh-session-defaults'
import { liveConfig } from '../../../settings/settings/tests/live-config.ts'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'

/** 供应商 `acme` 的模型目录；`resolveModel` 给出 low、high 两档推理强度，默认 low。 */
export class Catalog extends LlmAdapter {
  models = ['small', 'large', 'plain']
  failure: Error | undefined
  /** 每次读取目录或模型信息时等待它。 */
  gate: Promise<void> | undefined

  override async listModels(provider: string): Promise<LlmModelInfo[]> {
    await this.gate
    if (this.failure !== undefined) throw this.failure
    return this.models.map(id => ({ provider, id, name: id }))
  }

  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    await this.gate
    if (this.failure !== undefined) throw this.failure
    return {
      provider, id: model, name: model, context: { contextWindow: 100_000 },
      ...model === 'plain' ? {} : {
        reasoning: {
          efforts: ['low', 'high'].map(id => ({ id: brandString<ReasoningEffortId>(id), name: id })),
          defaultEffort: brandString<ReasoningEffortId>('low'),
        },
      },
    }
  }

  async *stream(): AsyncIterable<StreamChunk> {
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

/**
 * 写出一个模型选择。
 * @param model - 供应商 `acme` 的模型。
 * @param effort - 推理强度。
 * @returns 该选择。
 */
export function pick(model: string, effort?: string): ModelSelection {
  return { provider: 'acme', model, ...effort === undefined ? {} : { reasoningEffort: brandString<ReasoningEffortId>(effort) } }
}

/** 让已经触发的通知和内存里的更新运行完。读磁盘的更新可能还没有结束，会话的更新用 `harness` 返回的 `idle` 等待。 */
export async function settled(): Promise<void> {
  for (let round = 0; round < 20; round += 1) await new Promise<void>((resolve) => { setImmediate(resolve) })
}

/** 套件和提示词预设的内容。 */
export interface Composed {
  readonly kits?: Record<string, ScenarioKit>
  /** scenario-kits 自己保存的各工作区的默认套件。 */
  readonly projectDefaults?: Record<string, string>
  readonly promptPresets?: Record<string, PromptPreset>
  readonly defaultPromptPreset?: string
}

/** 每次都能使用的技能。 */
const SKILLS = ['git', 'office']

/** 装配真实的提示词预设、能力库和场景套件。 */
async function composeKits(ctx: Context, home: string, composed: Composed, media: MemoryMediaPool) {
  const { kits = {}, projectDefaults = {}, promptPresets = {}, defaultPromptPreset = '' } = composed
  for (const name of SKILLS) {
    mkdirSync(join(home, 'agents', 'skills', name), { recursive: true })
    writeFileSync(join(home, 'agents', 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} skill\n---\nbody\n`)
  }
  await ctx.use(SkillRegistry)
  await ctx.use(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(media))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  await ctx.use(CapabilityLibrary, {
    skillDiscovery: { enabled: true, customSkillDirs: [], watch: false, dshHome: join(home, 'dsh'), agentsHome: join(home, 'agents') },
  })
  const promptPresetStore = await liveConfig(ctx, PromptPresetStore, { presets: promptPresets, default: defaultPromptPreset })
  const kitStore = await liveConfig(ctx, ScenarioKitStore, { kits, projectDefaults })
  return { promptPresetStore, kitStore }
}

/**
 * 装配服务和它依赖的服务。
 * @param settings - 用户保存的各层。
 * @param options - `home` 复用另一次装配的目录，用来模拟重启；`before` 在服务启动之前运行，用来提前创建会话；
 * `catalogWaitMs` 是服务等待模型目录的上限；`composed` 另外装配真实的提示词预设、能力库和场景套件；
 * `media` 是能力库的存储，复用它也用来模拟重启。
 * @returns 装配结果。
 */
export async function harness(
  settings: Partial<SessionDefaultsSettings> = {},
  options: {
    home?: string
    before?: (ctx: Context) => Promise<void>
    catalogWaitMs?: number
    composed?: Composed | undefined
    media?: MemoryMediaPool
  } = {},
) {
  const { media = new MemoryMediaPool() } = options
  const home = options.home ?? realpathSync(mkdtempSync(join(tmpdir(), 'dsh-session-defaults-')))
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    rmSync(home, { recursive: true, force: true })
  })
  const project = join(home, 'project')
  mkdirSync(join(project, 'nested'), { recursive: true })
  mkdirSync(join(project, '.git'), { recursive: true })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.use(LocalFileSystem, { cwd: home })
  await ctx.use(JsonlSessionPersistence, { root: join(home, 'sessions'), compression: 'none' })
  const catalog = new Catalog()
  ctx.llm.registerAdapter(['acme'], catalog)
  await mountAgentLoopTestHarness(ctx)
  const refuse = (): never => { throw new Error('these tests run no shell command') }
  ctx.provide('shell', { sandboxMode: 'workspace-write', resolve: refuse, run: refuse, start: refuse })
  ctx.provide('approval', { config: { policy: 'ask' } })
  const permission = await liveConfig(ctx, PermissionPresetService)
  const defaultModel = await liveConfig(ctx, AgentDefaultModelConfig, { provider: 'acme', model: 'small' })

  const modes = { default: 'agent', known: ['agent', 'chat', 'plan', 'faulty'] }
  const modeOf = await ctx.sessionProjections.register(agentPresetProjectionDefinition)
  const select = (agent: Agent, id: string): Promise<string> => {
    agent.session.append('agent-preset/selected', { agentPreset: id })
    return Promise.resolve(id)
  }
  ctx.provide('agentPresets', {
    get defaultId() { return modes.default },
    list: () => Promise.resolve(modes.known.map(id => ({ id }))),
    resolve: (id: string) => {
      if (!modes.known.includes(id)) return Promise.reject(new Error(`Unknown agent preset: ${id}`))
      return Promise.resolve({ id, ...id === 'faulty' ? { broken: 'a plugin is missing' } : {} })
    },
    presetForSession: (session: Session) => modeOf.stateOf(session),
    select,
  } as Pick<AgentPresetRegistry, 'defaultId' | 'list' | 'presetForSession' | 'resolve' | 'select'> as AgentPresetRegistry)

  const workspaces = [
    { id: 'home', directory: home },
    { id: 'project', directory: project },
  ].map(({ id, directory }) => ({
    directory,
    workspace: { id: brandString<WorkspaceId>(id), defaultEnvironmentId: brandString<EnvironmentId>(directory) } as Workspace,
  }))
  const owners = new Map<string, Workspace>()
  ctx.provide('workspaceRegistry', {
    environments: { mainDirectory: (id: EnvironmentId) => String(id) } as WorkspaceRegistry['environments'],
    list: () => workspaces.map(({ workspace }) => workspace),
    get: id => workspaces.find(({ workspace }) => workspace.id === id)?.workspace,
    resolveBySession: (id: SessionId) => owners.get(id),
  } as Pick<WorkspaceRegistry, 'environments' | 'get' | 'list' | 'resolveBySession'> as WorkspaceRegistry)
  const groups: { id: string; workspaceIds: string[] }[] = []
  ctx.provide('workspaceGroups', {
    list: () => groups.map(({ id, workspaceIds }) => ({
      id: brandString<WorkspaceGroupId>(id), title: id, workspaceIds: workspaceIds.map(member => brandString<WorkspaceId>(member)),
    })),
  } as Pick<WorkspaceGroups, 'list'> as WorkspaceGroups)

  const { promptPresetStore, kitStore } = options.composed === undefined ? {} : await composeKits(ctx, home, options.composed, media)
  await options.before?.(ctx)
  const warn = vi.spyOn(ctx.logger, 'warn')
  const changed = vi.fn<() => void>()
  ctx.on('session-defaults/changed', changed)
  const { catalogWaitMs } = options
  const live = await liveConfig(ctx, SessionDefaultsService, { ...settings, ...catalogWaitMs === undefined ? {} : { catalogWaitMs } })
  const agentOptions = {
    get provider() { return ctx.agentDefaultModel.currentSelection().provider },
    get model() { return ctx.agentDefaultModel.currentSelection().model },
    get reasoningEffort() { return ctx.agentDefaultModel.currentSelection().reasoningEffort },
  }
  /** 等到没有会话还在更新。没有登记到工作区的会话要解析目录，检查套件时会读取技能目录，所需的时间都不固定。 */
  const updates = ctx.sessionDefaults['queues']
  const idle = async (): Promise<void> => {
    do await settled()
    while (updates.size > 0)
  }
  await idle()
  return {
    ctx, home, project, catalog, modes, owners, groups, warn, changed, live, permission, defaultModel, promptPresetStore, kitStore, idle,
    /** 在服务已经运行之后才装配提示词预设、能力库和场景套件。 */
    async compose(composed: Composed): Promise<void> {
      await composeKits(ctx, home, composed, media)
      await idle()
    },
    /** 写入项目文件中的默认套件。 */
    shareKit(kit: string): void {
      mkdirSync(join(project, '.dsh'), { recursive: true })
      writeFileSync(join(project, '.dsh', 'scenario-kit.json'), JSON.stringify({ version: 1, default: kit }))
    },
    /** 在会话里选择套件，像界面那样。 */
    async pickKit({ agent }: AgentHandle, kit: string | null) {
      const result = await ctx.scenarioKits.apply(agent, kit)
      await idle()
      return result
    },
    /** 像会话接口那样创建会话：没有指定模式时询问扩展点，得到的模式不能使用时用默认模式，没有指定模型时跟随默认模型。 */
    async create(id: string, request: { cwd?: string; agentPreset?: string; agentOptions?: ModelSelection; origin?: 'subagent' } = {}): Promise<AgentHandle> {
      const cwd = request.cwd ?? project
      const chosen = request.agentPreset ?? await ctx.waterfall('agent-preset/new-session', { cwd }, () => Promise.resolve(undefined))
      const agentPreset = chosen === undefined || chosen === 'faulty' || !modes.known.includes(chosen) ? modes.default : chosen
      return ctx.agents.create({
        sessionId: brandString<SessionId>(id),
        agentOptions: request.agentOptions ?? agentOptions,
        meta: { cwd, agentPreset, ...request.origin === undefined ? {} : { origin: request.origin } },
      })
    },
    /** 重新打开保存过的会话。 */
    resume: (id: string): Promise<AgentHandle> => ctx.agents.resume({ resumeSessionId: brandString<SessionId>(id), agentOptions }),
    /** 保存新的设置，并等待空白会话更新。 */
    async save(patch: Partial<SessionDefaultsSettings>): Promise<void> {
      await live.replace({ ...live.entry.options.config as object, ...patch })
      await idle()
    },
    /** 会话当前的模式、权限和模型。 */
    stateOf: ({ agent }: AgentHandle) => ({
      mode: modeOf.stateOf(agent.session), permission: ctx.permissionPresets.current(agent.session), model: agent.model.current(),
    }),
    /** 会话记录过的套件，按先后排列。 */
    kitsOf: ({ agent }: AgentHandle) => agent.session.snapshotEvents()
      .flatMap(event => event.type === 'scenario-kit/applied' ? [`${event.data.origin ?? 'none'}:${event.data.kit ?? ''}`] : []),
    /** 会话运行的提示词预设。 */
    promptPresetsOf: ({ agent }: AgentHandle) => agent.session.snapshotEvents()
      .flatMap(event => event.type === 'prompt-preset/active' ? [event.data.active] : []).at(-1),
  }
}

/**
 * 读出会话记录过的全部默认值。
 * @param handle - 会话。
 * @returns 按先后排列的记录。
 */
export function recordsOf({ agent }: AgentHandle): AppliedDefaults[] {
  return agent.session.snapshotEvents().flatMap(event => event.type === 'session-defaults/applied' ? [event.data] : [])
}
