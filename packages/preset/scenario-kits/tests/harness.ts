/**
 * Shared composition for the scenario-kit suites: a real profile, a real Loader, the real settings forms, the real
 * prompt-preset store, and doubles of the Agent preset registry, the capability library, the Skill registry, the MCP
 * manager, and the Workspace registry.
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { boot, initProfile, readProfilePatches, type ProfileContext } from '@deepseek-ai/dsh-app-boot'
import ConfigEditor from '@deepseek-ai/dsh-config-editor'
import Settings from '@deepseek-ai/dsh-settings'
import { SessionId, buildSessionHeader, checkSessionLog } from '@deepseek-ai/dsh-session'
import type { Session, SessionHeaderMeta } from '@deepseek-ai/dsh-session'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { turnBoundaryProjectionDefinition } from '@deepseek-ai/dsh-agent/src/projection.ts'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import type { Agent, AgentRegistry } from '@deepseek-ai/dsh-agent'
import PromptPresetStore from '@deepseek-ai/dsh-prompt-presets'
import type { PromptPreset } from '@deepseek-ai/dsh-prompt-presets'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type AgentPresetRegistry from '@deepseek-ai/dsh-agent-preset-registry'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import type LlmService from '@deepseek-ai/dsh-llm'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type PermissionPresetService from '@deepseek-ai/dsh-permission-presets'
import { brandString } from '@deepseek-ai/dsh-brand'
import type CapabilityLibrary from '@deepseek-ai/dsh-capability-library'
import type { CapabilityRef, CapabilitySessionLayer, CapabilitySessionLayerProvider, EffectiveCapabilities, ProjectMcpDefinitionHash } from '@deepseek-ai/dsh-capability-library'
import type SkillRegistry from '@deepseek-ai/dsh-skill'
import type McpServerManager from '@deepseek-ai/dsh-mcp-manager'
import { WorkspaceId, type EnvironmentId, type EnvironmentStore, type Workspace } from '@deepseek-ai/dsh-workspace'
import type WorkspaceRegistry from '@deepseek-ai/dsh-workspace'
import ScenarioKitStore from '../src/index.ts'
import type { ScenarioKit } from '../src/index.ts'

const homes: string[] = []
const roots: Context[] = []

/** Dispose every root and remove every temp home a suite created. */
export async function cleanup(): Promise<void> {
  for (const root of roots.splice(0)) await root.fiber.dispose()
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
}

/** The raw entry config a bundle row carries. */
export interface RawConfig {
  kits?: Record<string, ScenarioKit>
  projectDefaults?: Record<string, string>
  alwaysOn?: { skills?: string[]; mcp?: string[] }
  maxKits?: number
  maxItems?: number
  maxStartTextLength?: number
  catalogWaitMs?: number
}

/** What the doubles supply. */
export interface Supplied {
  agentPresets?: string[]
  permissions?: string[]
  /** 供应商目录里的模型，以 `provider/model` 为键，值是可选的推理强度；`pending` 表示目录一直不回答。 */
  models?: Record<string, readonly string[]> | 'pending'
  promptTemplates?: Record<string, PromptPreset>
  skills?: string[]
  mcp?: string[]
  disabled?: CapabilityRef[]
  untrusted?: string[]
}

/** The capability library double's observations. */
export interface LibraryDouble {
  /** Every registered Session layer provider. */
  readonly providers: Set<CapabilitySessionLayerProvider>
  /** Every refresh, with the Session and the items to notify. */
  readonly refreshes: { session: Session; notify: readonly CapabilityRef[] }[]
  /** The Session layer one Session would get now. */
  layerOf: (session: Session) => CapabilitySessionLayer | undefined
}

/** One composed harness plus the handles a test drives it with. */
export interface Harness {
  readonly ctx: Context
  /** The store under test; reading it throws when the entry did not start. */
  readonly store: ScenarioKitStore
  /** Whether the store's entry started. */
  readonly started: boolean
  readonly home: string
  /** The project directory of the one registered Workspace. */
  readonly project: string
  readonly workspace: Workspace
  readonly patchPath: string
  readonly library: LibraryDouble
  /** Agent preset selections, by Session id; a Session listed in `locked` refuses. */
  readonly presetSelections: Map<string, string>
  readonly locked: Set<string>
  /** 各会话当前的权限预设，以会话 id 为键。 */
  readonly permissions: Map<string, string>
  /** Mint one fake Agent over a fresh Session in the project directory. */
  agent: (id?: string, meta?: SessionHeaderMeta) => Agent
}

/** The id the shipped bundle gives this package. */
export const ENTRY = 'scenario-kits'

/**
 * Compose the store inside a real profile.
 * @param config - the bundle layer's config for the store's entry.
 * @param supplied - what the doubles report as present.
 * @param options - `settings: false` composes no settings service; `ready: false` starts no referent audit.
 * @returns the composed harness.
 */
export async function harness(config: RawConfig = {}, supplied: Supplied = {}, options: { settings?: boolean } = {}): Promise<Harness> {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-scenario-kits-')))
  homes.push(home)
  const project = join(home, 'project')
  mkdirSync(join(project, '.git'), { recursive: true })
  const dir = join(home, 'profiles', 'test')
  initProfile(dir, ['test-bundle'])
  const bundle = join(dir, 'node_modules', 'test-bundle')
  mkdirSync(bundle, { recursive: true })
  writeFileSync(join(home, 'package.json'), '{"name":"test-installation"}\n')
  writeFileSync(join(bundle, 'package.json'), JSON.stringify({
    name: 'test-bundle', version: '1.0.0', dsh: { bundle: { patch: 'cordis.patch.yml' } },
  }))
  writeFileSync(join(bundle, 'cordis.patch.yml'), JSON.stringify([{ insert: [
    { id: 'session-data', name: 'cordis:sessionData' },
    { id: 'session', name: 'cordis:sessions' },
    { id: 'session-projection', name: 'cordis:projections' },
    { id: 'system-prompt', name: 'cordis:prompt' },
    ...options.settings === false ? [] : [
      { id: 'config-editor', name: 'cordis:editor' },
      { id: 'settings', name: 'cordis:settings' },
    ],
    { id: 'prompt-presets', name: 'cordis:presets', config: { presets: supplied.promptTemplates ?? {} } },
    { id: ENTRY, name: 'cordis:kits', config },
  ] }]))
  writeFileSync(join(dir, 'cordis.yml'), '[]\n')
  const profile: ProfileContext = {
    name: 'test', startedBundles: ['test-bundle'], dir, patchPath: join(dir, 'cordis.patch.yml'),
    installAnchor: join(home, 'package.json'), cwd: home, home, overlayPaths: [], telemetryDisabledEnv: undefined,
  }

  const workspace = { id: WorkspaceId('w1'), defaultEnvironmentId: brandString<EnvironmentId>('env-w1') } as Workspace
  const presetSelections = new Map<string, string>()
  const permissions = new Map<string, string>()
  const locked = new Set<string>()
  const providers = new Set<CapabilitySessionLayerProvider>()
  const refreshes: LibraryDouble['refreshes'] = []
  const library = {
    providers,
    refreshes,
    layerOf: (session: Session) => [...providers].map(provider => provider(session)).find(layer => layer !== undefined),
  }

  const ctx = await boot('test', join(dir, 'cordis.yml'), readProfilePatches('test', profile), (root) => {
    root.provide('profileContext', profile)
    root.provide('appReady', { onReady: (listener: () => void) => { listener(); return () => {} } })
    root.provide('workspaceRegistry', {
      environments: { mainDirectory: () => project } as Pick<EnvironmentStore, 'mainDirectory'> as EnvironmentStore,
      list: () => [workspace],
      get: (id: WorkspaceId) => id === workspace.id ? workspace : undefined,
    } as Pick<WorkspaceRegistry, 'environments' | 'list' | 'get'> as WorkspaceRegistry)
    root.provide('skills', {
      list: () => Promise.resolve((supplied.skills ?? []).map(name => ({ name }))),
    } as Pick<SkillRegistry, 'list'> as SkillRegistry)
    root.provide('mcpManager', {
      list: () => (supplied.mcp ?? []).map(name => ({ name })),
    } as Pick<McpServerManager, 'list'> as McpServerManager)
    root.provide('agentPresets', {
      list: () => Promise.resolve((supplied.agentPresets ?? []).map(id => ({ id }))),
      presetForSession: (session: Session) => presetSelections.get(String(session.id)) ?? null,
      select: (agent: Agent, id: string) => {
        if (locked.has(String(agent.session.id))) {
          return Promise.reject(new RemoteError('agent-preset/locked', 'This session has already started', { sessionId: agent.id, agentPreset: id }))
        }
        presetSelections.set(String(agent.session.id), id)
        return Promise.resolve(id)
      },
    } as Pick<AgentPresetRegistry, 'list' | 'presetForSession' | 'select'> as AgentPresetRegistry)
    root.provide('permissionPresets', {
      names: supplied.permissions ?? [],
      current: (session: Session) => permissions.get(String(session.id)) ?? 'ask',
      set: (session: Session, preset: string) => {
        if (preset === 'refused') throw new Error('this preset cannot be selected now')
        permissions.set(String(session.id), preset)
      },
    } as Pick<PermissionPresetService, 'names' | 'current' | 'set'> as PermissionPresetService)
    const { models = {} } = supplied
    const effortsOf = (provider: string, model: string): Promise<readonly string[] | undefined> =>
      models === 'pending' ? new Promise(() => {}) : Promise.resolve(models[`${provider}/${model}`])
    root.provide('llm', {
      isModelInCatalog: async (provider: string, model: string) => await effortsOf(provider, model) !== undefined,
      resolveModelInfo: async (provider: string, model: string) => {
        const efforts = await effortsOf(provider, model)
        if (efforts === undefined) throw new Error(`no model "${model}"`)
        const levels = efforts.map(id => ({ id: brandString<ReasoningEffortId>(id), name: id }))
        return { provider, id: model, name: model, reasoning: { efforts: levels } }
      },
    } as Pick<LlmService, 'isModelInCatalog' | 'resolveModelInfo'> as LlmService)
    const library: Pick<CapabilityLibrary, 'registerSessionLayer' | 'refreshSession' | 'effective' | 'projectMcp' | 'list'> = {
      list: () => Promise.resolve({
        installTargets: [], remoteIcons: false, autoUpdate: false,
        items: (supplied.disabled ?? []).map(ref => ({
          ...ref, source: { kind: 'provider', provider: 'fixture' }, scope: 'global', bundled: true, removable: false,
          present: true, globalEnabled: false, overrides: {}, effective: false, calls: 0,
        })),
      }),
      registerSessionLayer: (provider: CapabilitySessionLayerProvider) => {
        providers.add(provider)
        return () => { providers.delete(provider) }
      },
      refreshSession: (session: Session, notify: readonly CapabilityRef[]) => {
        refreshes.push({ session, notify })
        return Promise.resolve()
      },
      effective: (session: Session) => Promise.resolve<EffectiveCapabilities>({
        ...session.header.cwd?.startsWith(project) === true ? { workspaceId: workspace.id } : {},
        enabled: () => true,
      }),
      projectMcp: () => Promise.resolve({
        workspaceId: workspace.id,
        projectRoot: project,
        path: join(project, '.dsh', 'mcp.json'),
        servers: (supplied.untrusted ?? []).map(name => ({
          name, trust: 'untrusted', mounted: false, hash: brandString<ProjectMcpDefinitionHash>(`sha256:${'0'.repeat(64)}`),
          definition: { transport: 'stdio', command: 'fixture', args: [], env: {} },
        })),
        importPath: join(project, '.mcp.json'),
        importable: [],
      }),
    }
    root.provide('capabilityLibrary', library as CapabilityLibrary)
    Object.assign(root.loader.builtins, {
      sessionData: PersistedSessionDataService,
      sessions: SessionStore,
      projections: SessionProjectionRegistry,
      prompt: SystemPrompt,
      editor: ConfigEditor,
      settings: Settings,
      presets: PromptPresetStore,
      kits: ScenarioKitStore,
    })
  })
  roots.push(ctx)
  const turnBoundary = await ctx.sessionProjections.register(turnBoundaryProjectionDefinition)
  ctx.provide('agents', { turnBoundaryOf: (session: Session) => turnBoundary.stateOf(session) } as Pick<AgentRegistry, 'turnBoundaryOf'> as AgentRegistry)

  let minted = 0
  const agent = (id?: string, meta?: SessionHeaderMeta): Agent => {
    const sessionId = SessionId(id ?? `agent-${String(++minted)}`)
    const data = new ArraySessionData(checkSessionLog(sessionId, buildSessionHeader(sessionId, { cwd: project, ...meta }), undefined, undefined, 'snapshot'), ctx.sessionData)
    const session = ctx.sessions.prepare(data, { mode: 'create' })
    ctx.sessions.enter(session)
    ctx.sessions.announce(session)
    let selected: ModelSelection = { provider: 'test', model: 'test-model' }
    const model: Agent['model'] = { current: () => selected, select: (selection) => { selected = { ...selection } } }
    return { id: session.id, session, options: {}, model } as Pick<Agent, 'id' | 'session' | 'options' | 'model'> as Agent
  }
  const started = ctx.get('scenarioKits') !== undefined
  return {
    ctx, get store() { return ctx.scenarioKits }, started, home, project, workspace, patchPath: profile.patchPath,
    library, presetSelections, locked, permissions, agent,
  }
}

/**
 * Open a turn on a Session so it stops counting as blank.
 * @param session - the Session to advance.
 */
export function startTurn(session: Session): void {
  session.append('turn/start', { turn: 1 })
}
