/**
 * The layers that switch Skills and MCP servers on or off, and what they decide together for one Session.
 * @module @deepseek-ai/dsh-capability-library/src/layers
 */
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type { StoredGlobalState, StoredOverrides } from './spec.ts'
import type {
  CapabilityDecision, CapabilityItemView, CapabilityKind, CapabilityLayer, CapabilityListValue, CapabilityPreviewItem, CapabilityRef,
  CapabilitySessionLayer, CapabilitySessionList, EffectiveCapabilities,
} from './types.ts'

/** 全局开关之上的一层。 */
export interface OverrideLayer {
  readonly decidedBy: { readonly by: CapabilityLayer } | Extract<CapabilityDecision, { by: 'group' }>
  readonly items: StoredOverrides
}

/** The stored layers that decide one Session's set. */
export interface Layers {
  readonly global: StoredGlobalState
  /** 项目自己的两层和分组层，从低到高；会话不属于任何工作区时为空。 */
  readonly overrides: readonly OverrideLayer[]
  /** 项目所在的分组。 */
  readonly group?: CapabilityListValue['group']
  /** Full names of the MCP tools the user switched off one by one. */
  readonly deniedTools: readonly string[]
}

/** The Session layers of one Session with the item names their `only` lists need. */
export interface SessionLayers {
  readonly layers: readonly CapabilitySessionLayer[]
  /** Items the project's own files provide, which `only` keeps. */
  readonly projectProvided: { readonly skills: ReadonlySet<string>; readonly mcp: ReadonlySet<string> }
  /** Every MCP server name the manager or the project knows, which an `only` list can exclude. */
  readonly knownServers: readonly string[]
}

/** A fixed capability set computed from copied layers. */
export class Effective implements EffectiveCapabilities {
  readonly workspaceId?: WorkspaceId

  /**
   * @param layers - copied layers; later writes do not reach this set.
   * @param workspaceId - the Workspace whose overrides apply.
   * @param session - the Session layers above the project overrides, when any provider supplies one.
   */
  constructor(private readonly layers: Layers, workspaceId: WorkspaceId | undefined, private readonly session?: SessionLayers) {
    if (workspaceId !== undefined) this.workspaceId = workspaceId
  }

  enabled(ref: CapabilityRef): boolean {
    return this.decide(ref).enabled
  }

  /**
   * 一项是否可用，由哪一层决定，以及哪些更低的层给出了相反的结果。
   * @param ref - 技能或 MCP 服务器。
   * @returns 结果和它的依据。
   */
  decide(ref: CapabilityRef): Decided {
    const { layers = [], projectProvided } = this.session ?? {}
    const key = mapKey(ref.kind)
    const session = layers.flatMap((layer, index): Decision[] => {
      const enabled = sessionDecision(layer[key], ref.name, projectProvided?.[key].has(ref.name) === true)
      return enabled === undefined ? [] : [{ enabled, by: { by: 'session-layer', index } }]
    })
    return settle([...storedDecisions(this.layers, ref), ...session])
  }

  /**
   * The single MCP tools this set excludes.
   * @returns their full names.
   */
  deniedTools(): readonly string[] {
    return this.layers.deniedTools
  }

  /**
   * The MCP servers this set excludes, from every name a layer stores and, under a Session layer, every known server.
   * @returns their names in alphabetical order.
   */
  disabledServers(): string[] {
    const names = new Set([
      ...Object.keys(this.layers.global.mcp),
      ...this.layers.overrides.flatMap(({ items }) => Object.keys(items.mcp)),
      ...this.session?.knownServers ?? [],
    ])
    return [...names].filter(name => !this.enabled({ kind: 'mcp', name })).sort()
  }
}

/** 一项是否可用，以及它的依据。 */
type Decided = Pick<CapabilityPreviewItem, 'enabled' | 'decidedBy' | 'overridden'>

/** 一层对一项给出的结果。 */
interface Decision {
  readonly enabled: boolean
  readonly by: CapabilityDecision
}

/** 从低到高的结果中最后一个生效；没有任何结果时可用。 */
function settle(decisions: readonly Decision[]): Decided {
  const top = decisions.at(-1) ?? { enabled: true, by: { by: 'default' } }
  return {
    enabled: top.enabled, decidedBy: top.by,
    overridden: decisions.filter(({ enabled }) => enabled !== top.enabled).map(({ by }) => by),
  }
}

/** What one Session list decides for one item; undefined keeps the lower layers' result. */
function sessionDecision(list: CapabilitySessionList | undefined, name: string, projectProvided: boolean): boolean | undefined {
  if (list === undefined) return undefined
  if (list.items.includes(name)) return true
  switch (list.mode) {
    case 'add':
      return undefined
    case 'only':
      return projectProvided || list.keep?.includes(name) === true ? undefined : false
  }
}

/** 全局开关和它之上各层对一项给出的结果，从低到高；没有设置这一项的层不列出。 */
function storedDecisions(layers: Layers, { kind, name }: CapabilityRef): Decision[] {
  const key = mapKey(kind)
  const library = layers.global[key][name]
  return [
    ...library === undefined ? [] : [{ enabled: library.enabled, by: { by: 'library' as const } }],
    ...layers.overrides.flatMap(({ decidedBy, items }) => {
      const value = items[key][name]
      return value === undefined ? [] : [{ enabled: value === 'on', by: decidedBy }]
    }),
  ]
}

/**
 * 不计会话层时一项是否可用：最高的设置了它的层决定，都没有设置时可用。
 * @param layers - 已保存的各层。
 * @param ref - 技能或 MCP 服务器。
 * @returns 是否可用。
 */
export function storedEnabled(layers: Layers, ref: CapabilityRef): boolean {
  return settle(storedDecisions(layers, ref)).enabled
}

/**
 * 全局开关之上各层为一项保存的值。
 * @param layers - 已保存的各层。
 * @param ref - 技能或 MCP 服务器。
 * @returns 按层排列的值；没有设置它的层不列出。
 */
export function overridesOf(layers: Layers, ref: CapabilityRef): CapabilityItemView['overrides'] {
  return Object.fromEntries(layers.overrides.flatMap(({ decidedBy, items }) => {
    const value = items[mapKey(ref.kind)][ref.name]
    return value === undefined ? [] : [[decidedBy.by, value]]
  }))
}

/**
 * 一种项目在各层里的字段名。
 * @param kind - 技能或 MCP 服务器。
 * @returns 字段名。
 */
export function mapKey(kind: CapabilityKind): 'skills' | 'mcp' {
  return kind === 'skill' ? 'skills' : 'mcp'
}

/**
 * 列出各层里出现过的全部项。
 * @param layers - 已保存的各层。
 * @returns 全部项，可能重复。
 */
export function storedRefs(layers: Layers): CapabilityRef[] {
  const refs: CapabilityRef[] = []
  for (const kind of ['skill', 'mcp'] as const) {
    const key = mapKey(kind)
    for (const record of [layers.global[key], ...layers.overrides.map(({ items }) => items[key])]) {
      for (const name of Object.keys(record)) refs.push({ kind, name })
    }
  }
  return refs
}
