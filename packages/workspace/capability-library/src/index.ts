/**
 * The capability library (`ctx.capabilityLibrary`): library-wide switches and per-project overrides for Skills and
 * MCP servers, the capability set each Session uses, per-Agent MCP tool visibility, and daily call counts.
 * @see [Understand the implementation](../README.md#understand-the-implementation)
 * @module @deepseek-ai/dsh-capability-library
 */

import { sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { createScope, type Scope } from '@deepseek-ai/dsh-scope'
import { isSkillName, type SkillSummary } from '@deepseek-ai/dsh-skill'
import { SERVER_NAME_PATTERN } from '@deepseek-ai/dsh-mcp-client'
import type { Session } from '@deepseek-ai/dsh-session'
import type { Domain, KvTable } from '@deepseek-ai/dsh-storage-domain'
import { realpathNormalize, type Workspace, type WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { capabilityLibraryDomainSpec, type StoredGlobalState, type StoredOverrides, type StoredUsageDay } from './spec.ts'
import { findProjectRoot, readSharedLayer, sharedLayerPath, writeSharedLayer } from './shared-layer.ts'
import { mcpSource, skillDirectorySource } from './sources.ts'
import type {
  CapabilityCallCount,
  CapabilityCallCountRequest,
  CapabilityGlobalRequest,
  CapabilityItemView,
  CapabilityKind,
  CapabilityListRequest,
  CapabilityListValue,
  CapabilityOverrideRequest,
  CapabilityRef,
  CapabilitySource,
  EffectiveCapabilities,
} from './types.ts'
// Side-effect type imports: declare the optional services this library reads through `ctx.get`.
import type {} from '@deepseek-ai/dsh-mcp-manager'
import type {} from '@deepseek-ai/dsh-working-directory'

export type * from './types.ts'
export { capabilityLibraryDomainSpec } from './spec.ts'
export { SHARED_LAYER_PATH } from './shared-layer.ts'

/** Days of call counts a listing or count request sums when it names none. */
const DEFAULT_COUNT_DAYS = 7
const DAY_MS = 86_400_000

/** Capability library configuration. */
export interface Config {
  /** Days of daily call counts kept in the private layer; older days are deleted. */
  usageRetentionDays: number
}

/** One item's change in a Session that a write applied immediately. */
export interface CapabilityChange extends CapabilityRef {
  readonly enabled: boolean
}

/** Durable source of the notice that tells a model about an immediately applied change. */
export interface CapabilityChangeSource {
  readonly kind: 'capability-change'
  readonly form: 'notice'
  /** Items whose availability changed, in request order. */
  readonly changes: readonly CapabilityChange[]
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'capability-change': CapabilityChangeSource
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Skill and MCP server switches, project overrides, and the capability set of each Session. */
    capabilityLibrary: CapabilityLibrary
  }
}

/** The stored layers that decide one Session's set. */
interface Layers {
  readonly global: StoredGlobalState
  readonly private?: StoredOverrides
  readonly shared?: StoredOverrides
}

/** One Session's fixed set and any changes its model has not been told about. */
interface Pinned {
  readonly effective: Effective
  pending: CapabilityChange[]
}

/** A fixed capability set computed from copied layers. */
class Effective implements EffectiveCapabilities {
  readonly workspaceId?: WorkspaceId

  /**
   * @param layers - copied layers; later writes do not reach this set.
   * @param workspaceId - the Workspace whose overrides apply.
   */
  constructor(private readonly layers: Layers, workspaceId: WorkspaceId | undefined) {
    if (workspaceId !== undefined) this.workspaceId = workspaceId
  }

  enabled(ref: CapabilityRef): boolean {
    return resolveEnabled(this.layers, ref)
  }

  /** MCP server names this set excludes, from every name a layer stores. */
  disabledServers(): string[] {
    const names = new Set([
      ...Object.keys(this.layers.global.mcp),
      ...Object.keys(this.layers.private?.mcp ?? {}),
      ...Object.keys(this.layers.shared?.mcp ?? {}),
    ])
    return [...names].filter(name => !this.enabled({ kind: 'mcp', name })).sort()
  }
}

/** Resolve one item: a private override, else a shared override, else the library-wide switch, else enabled. */
function resolveEnabled(layers: Layers, ref: CapabilityRef): boolean {
  const key = mapKey(ref.kind)
  const override = layers.private?.[key][ref.name] ?? layers.shared?.[key][ref.name]
  if (override !== undefined) return override === 'on'
  return layers.global[key][ref.name]?.enabled ?? true
}

function mapKey(kind: CapabilityKind): 'skills' | 'mcp' {
  return kind === 'skill' ? 'skills' : 'mcp'
}

/**
 * The capability library service. Every write is serialized; reads see the layers as the last completed write left
 * them. A Session's set is computed on first use and stays fixed until a write requests `applyNow`.
 */
export default class CapabilityLibrary extends TypertRemoteService {
  /** Schema for {@link Config}. */
  static Config: z<Partial<Config>, Config> = z.object({
    usageRetentionDays: z.natural().min(1).default(30),
  })

  static inject = ['storageDomain']

  private domain?: Domain<typeof capabilityLibraryDomainSpec>
  private readonly pinned = new Map<Session, Promise<Pinned>>()
  /** Each Agent's MCP visibility mask, owned by this service's context. */
  private readonly masks = new Map<Agent, Scope>()
  /** Settled tail serializing layer writes. */
  private writes: Promise<unknown> = Promise.resolve()
  /** Settled tail serializing call-count writes. */
  private counts: Promise<unknown> = Promise.resolve()
  /** Origins of Skill directories by path, derived once per directory. */
  private readonly directorySources = new Map<string, Promise<CapabilitySource>>()

  /**
   * @param ctx - the owning plugin context.
   * @param config - resolved configuration.
   */
  constructor(ctx: Context, public config: Config) {
    super(ctx, 'capabilityLibrary')
  }

  /** Open the private layer, prune expired call counts, and attach Session listeners. */
  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(capabilityLibraryDomainSpec)
    this.domain = domain
    this.ctx.effect(() => () => {
      for (const scope of this.masks.values()) void scope.dispose()
      this.masks.clear()
      return domain.close()
    }, 'capabilityLibrary.close')
    await this.pruneUsage()

    this.ctx.on('agent/created', async ({ agent }) => {
      await this.refreshMask(agent)
      return undefined
    }, { global: true })
    this.ctx.on('agent/disposed', ({ agent }) => {
      const mask = this.masks.get(agent)
      this.masks.delete(agent)
      if (mask !== undefined) void mask.dispose()
      if (!this.liveAgents().some(live => live !== agent && live.session === agent.session)) this.pinned.delete(agent.session)
    }, { global: true })
    this.ctx.on('agent/pre-step', async ({ agent }, next): Promise<PreStepDecision> => {
      const decision = await next()
      if (decision.kind === 'reject') return decision
      // A Session whose set could not be computed has no notice; the consumer that needs the set reports the failure.
      const pinned = await this.pinned.get(agent.session)?.catch(() => undefined)
      if (pinned === undefined || pinned.pending.length === 0) return decision
      const changes = pinned.pending
      pinned.pending = []
      return { ...decision, messages: [...decision.messages, renderChangeNotice(changes)] }
    })
    this.ctx.on('tools/result', (exec) => { this.countCall(exec) })
    for (const agent of this.liveAgents()) await this.refreshMask(agent)
  }

  /**
   * The capability set one Session uses, computed from the Workspace that contains its working directory on first use
   * and fixed afterwards. Consumers that filter Skills or MCP tools for a Session read it.
   * @param session - the Session.
   * @returns the Session's set.
   * @throws RemoteError `capability-library/invalid-shared-layer` when the project's shared layer is invalid.
   */
  async effective(session: Session): Promise<EffectiveCapabilities> {
    return (await this.pin(session)).effective
  }

  /**
   * List every Skill and MCP server the library knows with its state in one project or without a project. Skills come
   * from the Skill registry as a Session in the project's directory would discover them; MCP servers come from the
   * MCP manager; an item that only stored settings name is listed with `present: false`.
   * @param request - the project, when any, and the call-count window.
   * @returns the project, its root, and the items sorted by kind and name.
   * @throws RemoteError for an unknown Workspace, an invalid day count, or an invalid shared layer.
   */
  @Remote('list')
  async list(request: CapabilityListRequest): Promise<CapabilityListValue> {
    const counts = this.sumCounts(request.days)
    const workspace = request.workspaceId === undefined ? undefined : this.requireWorkspace(request.workspaceId)
    const projectRoot = workspace === undefined ? undefined : await findProjectRoot(workspace.path)
    const layers = await this.layersFor(workspace, projectRoot)
    const items = new Map<string, Omit<CapabilityItemView, 'globalEnabled' | 'overrides' | 'effective' | 'calls'>>()
    for (const skill of await this.ctx.get('skills')?.list(workspace === undefined ? {} : { cwd: workspace.path }) ?? []) {
      items.set(itemKey({ kind: 'skill', name: skill.name }), {
        kind: 'skill',
        name: skill.name,
        description: skill.description,
        source: await this.skillSource(skill),
        scope: skill.source.startsWith('project-') ? 'project' : 'global',
        bundled: skill.source === 'bundled' || skill.source === 'runtime',
        present: true,
      })
    }
    const manager = this.ctx.get('mcpManager')
    for (const server of manager?.list() ?? []) {
      const entry = manager?.entry(server.name)
      items.set(itemKey({ kind: 'mcp', name: server.name }), {
        kind: 'mcp',
        name: server.name,
        source: entry === undefined ? { kind: 'unknown' } : mcpSource(entry),
        scope: 'global',
        bundled: !server.configured,
        present: true,
      })
    }
    for (const ref of storedRefs(layers)) {
      if (!items.has(itemKey(ref))) items.set(itemKey(ref), { ...ref, source: { kind: 'unknown' }, scope: 'global', bundled: false, present: false })
    }
    const views = [...items.values()].map((item): CapabilityItemView => {
      const key = mapKey(item.kind)
      const privateOverride = layers.private?.[key][item.name]
      const sharedOverride = layers.shared?.[key][item.name]
      return {
        ...item,
        globalEnabled: layers.global[key][item.name]?.enabled ?? true,
        overrides: {
          ...privateOverride === undefined ? {} : { private: privateOverride },
          ...sharedOverride === undefined ? {} : { shared: sharedOverride },
        },
        effective: resolveEnabled(layers, item),
        calls: counts.get(itemKey(item)) ?? 0,
      }
    }).sort((left, right) => left.kind.localeCompare(right.kind) || left.name.localeCompare(right.name))
    return {
      ...workspace === undefined ? {} : { workspaceId: workspace.id },
      ...projectRoot === undefined ? {} : { projectRoot },
      items: views,
    }
  }

  /**
   * Set the library-wide switch of several items. New Sessions use the result; with `applyNow`, every live Session
   * whose set changes switches now and its model receives one notice before its next request.
   * @param request - items, the switch value, and whether to apply now.
   * @throws RemoteError `capability-library/invalid-name` before any write when an item name is invalid.
   */
  @Remote('setGlobalEnabled')
  async setGlobalEnabled(request: CapabilityGlobalRequest): Promise<void> {
    assertRefs(request.items)
    await this.write(async () => {
      const global = this.requireDomain().global
      const current = global.get()
      const value = request.enabled ? undefined : { enabled: false }
      await global.set({
        skills: withValue(current.skills, namesOf(request.items, 'skill'), value),
        mcp: withValue(current.mcp, namesOf(request.items, 'mcp'), value),
      })
    })
    if (request.applyNow === true) await this.applyNow(request.items, () => true)
  }

  /**
   * Write one override choice for several items of one project in the chosen layer; `inherit` removes the layer's
   * override. The private layer is stored in DSH home; the shared layer is `<projectRoot>/.dsh/capabilities.json`,
   * which an empty layer deletes. New Sessions of the project use the result; with `applyNow`, live Sessions of the
   * project whose set changes switch now and their models receive one notice before their next request.
   * @param request - Workspace, items, choice, layer, and whether to apply now.
   * @throws RemoteError for an unknown Workspace, an invalid item name, or an invalid existing shared layer, before any write.
   */
  @Remote('setProjectOverride')
  async setProjectOverride(request: CapabilityOverrideRequest): Promise<void> {
    assertRefs(request.items)
    const workspace = this.requireWorkspace(request.workspaceId)
    const value = request.value === 'inherit' ? undefined : request.value
    const apply = (current: StoredOverrides): StoredOverrides => ({
      skills: withValue(current.skills, namesOf(request.items, 'skill'), value),
      mcp: withValue(current.mcp, namesOf(request.items, 'mcp'), value),
    })
    await this.write(async () => {
      if (request.layer === 'shared') {
        const path = sharedLayerPath(await findProjectRoot(workspace.path))
        await writeSharedLayer(path, apply(await readSharedLayer(path, validName)))
        return
      }
      const projects = this.projects()
      const next = apply(projects.get(workspace.id) ?? { skills: {}, mcp: {} })
      if (Object.keys(next.skills).length === 0 && Object.keys(next.mcp).length === 0) await projects.delete(workspace.id)
      else await projects.put(workspace.id, next)
    })
    if (request.applyNow === true) await this.applyNow(request.items, effective => effective.workspaceId === workspace.id)
  }

  /**
   * Sum recorded calls per item over the last days, counting today as one day. A call is one execution of the
   * `skill` tool naming a Skill, or of a tool in an MCP server's `mcp__<serverName>__` namespace.
   * @param request - the day count, when not the default.
   * @returns items with at least one call, sorted by descending count and then name.
   * @throws RemoteError `capability-library/invalid-days` when the day count is outside 1 to `usageRetentionDays`.
   */
  @Remote('callCounts')
  callCounts(request: CapabilityCallCountRequest): CapabilityCallCount[] {
    return [...this.sumCounts(request.days)].map(([key, calls]) => ({ ...parseItemKey(key), calls }))
      .sort((left, right) => right.calls - left.calls || left.kind.localeCompare(right.kind) || left.name.localeCompare(right.name))
  }

  private pin(session: Session): Promise<Pinned> {
    let pinned = this.pinned.get(session)
    if (pinned === undefined) {
      pinned = this.compute(session).then(effective => ({ effective, pending: [] }))
      this.pinned.set(session, pinned)
      // A failed computation is retried by the next caller instead of fixing the failure for the Session.
      pinned.catch(() => { if (this.pinned.get(session) === pinned) this.pinned.delete(session) })
    }
    return pinned
  }

  private async compute(session: Session): Promise<Effective> {
    const workspace = await this.workspaceOf(session)
    const projectRoot = workspace === undefined ? undefined : await findProjectRoot(workspace.path)
    return new Effective(await this.layersFor(workspace, projectRoot), workspace?.id)
  }

  /** The Workspace with the longest directory that contains the Session's working directory. */
  private async workspaceOf(session: Session): Promise<Workspace | undefined> {
    const registry = this.ctx.get('workspaceRegistry')
    const cwd = this.ctx.get('workingDirectory')?.get(session) ?? session.header.cwd
    if (registry === undefined || cwd === undefined) return undefined
    let canonical = cwd
    try {
      canonical = await realpathNormalize(cwd)
    } catch (_missing) {
      // A directory that no longer exists keeps its recorded spelling, which still matches its Workspace record.
    }
    let found: Workspace | undefined
    for (const workspace of registry.list()) {
      const prefix = workspace.path.endsWith(sep) ? workspace.path : workspace.path + sep
      const contains = canonical === workspace.path || canonical.startsWith(prefix)
      if (contains && (found === undefined || workspace.path.length > found.path.length)) found = workspace
    }
    return found
  }

  private async layersFor(workspace: Workspace | undefined, projectRoot: string | undefined): Promise<Layers> {
    const global = this.requireDomain().global.get()
    if (workspace === undefined || projectRoot === undefined) return { global }
    const stored = this.projects().get(workspace.id)
    const shared = await readSharedLayer(sharedLayerPath(projectRoot), validName)
    return { global, ...stored === undefined ? {} : { private: stored }, shared }
  }

  /** Recompute matching live Sessions, record each changed item, and replace the masks of their Agents. */
  private async applyNow(items: readonly CapabilityRef[], matches: (effective: Effective) => boolean): Promise<void> {
    for (const [session, previous] of [...this.pinned]) {
      const before = await previous.catch(() => undefined)
      if (before === undefined || !matches(before.effective)) continue
      const effective = await this.compute(session)
      const changes = items
        .filter((ref, index) => items.findIndex(other => itemKey(other) === itemKey(ref)) === index)
        .flatMap(ref => effective.enabled(ref) === before.effective.enabled(ref) ? [] : [{ ...ref, enabled: effective.enabled(ref) }])
      if (changes.length === 0) continue
      this.pinned.set(session, Promise.resolve({ effective, pending: [...before.pending, ...changes] }))
      for (const agent of this.liveAgents()) {
        if (agent.session === session) await this.refreshMask(agent)
      }
    }
  }

  /** Install the Agent's MCP visibility mask from its Session's set, replacing an earlier one. */
  private async refreshMask(agent: Agent): Promise<void> {
    const effective = (await this.pin(agent.session)).effective
    const previous = this.masks.get(agent)
    this.masks.delete(agent)
    if (previous !== undefined) await previous.dispose()
    const denied = effective.disabledServers()
    const tools = this.ctx.get('tools')
    if (denied.length === 0 || tools === undefined) return
    const scope = createScope(this.ctx, agent)
    this.masks.set(agent, scope)
    scope.ctx.get('tools')?.restrict({ denyPrefixes: denied.map(name => `mcp__${name}__`) })
  }

  private liveAgents(): readonly Agent[] {
    return this.ctx.get('agents')?.list() ?? []
  }

  /** Record one call of the `skill` tool or of an MCP server's tool under today's UTC day. */
  private countCall(exec: Readonly<ToolExecution>): void {
    if (exec.definition === undefined) return
    const ref = this.calledItem(exec)
    if (ref === undefined) return
    const run = this.counts.then(async () => {
      const usage = this.usage()
      const day = dayKey(Date.now())
      const current = usage.get(day) ?? { skills: {}, mcp: {} }
      const key = mapKey(ref.kind)
      await usage.put(day, { ...current, [key]: { ...current[key], [ref.name]: (current[key][ref.name] ?? 0) + 1 } })
    })
    this.counts = run.catch((error: unknown) => {
      this.ctx.logger.warn('capability-library: a call count was not stored')
      this.ctx.logger.warn(error)
    })
  }

  private calledItem(exec: Readonly<ToolExecution>): CapabilityRef | undefined {
    if (exec.name === 'skill') {
      const args = exec.arguments
      const name = typeof args === 'object' && args !== null && 'name' in args ? args.name : undefined
      return typeof name === 'string' && isSkillName(name) ? { kind: 'skill', name } : undefined
    }
    if (!exec.name.startsWith('mcp__')) return undefined
    // The longest server name owns the call: a `serverName` may itself contain `__`.
    let server: string | undefined
    for (const { name } of this.ctx.get('mcpManager')?.list() ?? []) {
      if (exec.name.startsWith(`mcp__${name}__`) && (server === undefined || name.length > server.length)) server = name
    }
    return server === undefined ? undefined : { kind: 'mcp', name: server }
  }

  private sumCounts(days: number | undefined): Map<string, number> {
    const span = days ?? DEFAULT_COUNT_DAYS
    if (!Number.isInteger(span) || span < 1 || span > this.config.usageRetentionDays) {
      throw new RemoteError('capability-library/invalid-days',
        `capability-library: days must be an integer from 1 to ${String(this.config.usageRetentionDays)}`,
        { days: span, max: this.config.usageRetentionDays })
    }
    const first = dayKey(Date.now() - (span - 1) * DAY_MS)
    const sums = new Map<string, number>()
    for (const [day, record] of this.usage().entries()) {
      if (day < first) continue
      for (const kind of ['skill', 'mcp'] as const) {
        for (const [name, calls] of Object.entries(record[mapKey(kind)])) {
          const key = itemKey({ kind, name })
          sums.set(key, (sums.get(key) ?? 0) + calls)
        }
      }
    }
    return sums
  }

  private async pruneUsage(): Promise<void> {
    const first = dayKey(Date.now() - (this.config.usageRetentionDays - 1) * DAY_MS)
    const expired = [...this.usage().keys()].filter(day => day < first)
    if (expired.length > 0) await this.usage().deleteMany(expired)
  }

  private skillSource(skill: SkillSummary): Promise<CapabilitySource> {
    const base = skill.resourceBase
    if (base?.kind !== 'directory' || base.host !== undefined) return Promise.resolve({ kind: 'provider', provider: skill.provider })
    let source = this.directorySources.get(base.path)
    if (source === undefined) {
      source = skillDirectorySource(base.path)
      this.directorySources.set(base.path, source)
    }
    return source
  }

  private requireWorkspace(id: WorkspaceId): Workspace {
    const workspace = this.ctx.get('workspaceRegistry')?.get(id)
    if (workspace === undefined) {
      throw new RemoteError('capability-library/unknown-workspace', `capability-library: no Workspace has id "${id}"`, { workspaceId: id })
    }
    return workspace
  }

  private write(op: () => Promise<void>): Promise<void> {
    const run = this.writes.then(op)
    this.writes = run.catch(() => undefined)
    return run
  }

  private requireDomain(): Domain<typeof capabilityLibraryDomainSpec> {
    if (this.domain === undefined) throw new Error('capability-library: the private layer is not open')
    return this.domain
  }

  private projects(): KvTable<WorkspaceId, StoredOverrides> {
    return this.requireDomain().table('projects')
  }

  private usage(): KvTable<string, StoredUsageDay> {
    return this.requireDomain().table('usage')
  }
}

/** Whether one name is acceptable for its kind: a skill name, or an MCP `serverName`. */
function validName(kind: CapabilityKind, name: string): boolean {
  return kind === 'skill' ? isSkillName(name) : SERVER_NAME_PATTERN.test(name)
}

function assertRefs(items: readonly CapabilityRef[]): void {
  for (const { kind, name } of items) {
    if (!validName(kind, name)) {
      throw new RemoteError('capability-library/invalid-name',
        `capability-library: "${name}" is not a valid ${kind === 'skill' ? 'skill name' : 'MCP server name'}`, { kind, name })
    }
  }
}

function namesOf(items: readonly CapabilityRef[], kind: CapabilityKind): ReadonlySet<string> {
  return new Set(items.filter(item => item.kind === kind).map(item => item.name))
}

/** A copy of one name map with the given names set to `value`, or removed when `value` is undefined. */
function withValue<V>(record: Readonly<Record<string, V>>, names: ReadonlySet<string>, value: V | undefined): Record<string, V> {
  const kept = Object.entries(record).filter(([name]) => !names.has(name))
  return Object.fromEntries(value === undefined ? kept : [...kept, ...[...names].map(name => [name, value] as const)])
}

function itemKey(ref: CapabilityRef): string {
  return `${ref.kind}:${ref.name}`
}

function parseItemKey(key: string): CapabilityRef {
  const colon = key.indexOf(':')
  return { kind: key.slice(0, colon) === 'skill' ? 'skill' : 'mcp', name: key.slice(colon + 1) }
}

function storedRefs(layers: Layers): CapabilityRef[] {
  const refs: CapabilityRef[] = []
  for (const kind of ['skill', 'mcp'] as const) {
    const key = mapKey(kind)
    for (const record of [layers.global[key], layers.private?.[key] ?? {}, layers.shared?.[key] ?? {}]) {
      for (const name of Object.keys(record)) refs.push({ kind, name })
    }
  }
  return refs
}

/** The UTC calendar day of an instant in `YYYY-MM-DD` form. */
function dayKey(instant: number): string {
  return new Date(instant).toISOString().slice(0, 10)
}

function describeRef(ref: CapabilityRef): string {
  return ref.kind === 'skill' ? `skill \`${ref.name}\`` : `MCP server \`${ref.name}\``
}

/**
 * The notice that tells a model which items a write switched in its Session.
 * @param changes - changed items in request order.
 * @returns the durable user-role notice.
 */
function renderChangeNotice(changes: readonly CapabilityChange[]): ReturnType<typeof createUserMessage> {
  const added = changes.filter(change => change.enabled)
  const removed = changes.filter(change => !change.enabled)
  const source: CapabilityChangeSource = { kind: 'capability-change', form: 'notice', changes }
  return createUserMessage({
    content: [{
      type: 'text',
      text: [
        '<system-reminder>',
        'The user changed which skills and MCP servers this session can use.',
        ...added.length === 0 ? [] : [`Now available: ${added.map(describeRef).join(', ')}.`],
        ...removed.length === 0 ? [] : [`No longer available: ${removed.map(describeRef).join(', ')}.`],
        'Tools of an MCP server that is no longer available cannot be called. Use only skills in the latest skill catalog.',
        '</system-reminder>',
      ].join('\n'),
    }],
    source,
  })
}
