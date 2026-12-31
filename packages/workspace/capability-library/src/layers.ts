/**
 * The layers that switch Skills and MCP servers on or off, and what they decide together for one Session.
 * @module @deepseek-ai/dsh-capability-library/src/layers
 */
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type { StoredGlobalState, StoredOverrides } from './spec.ts'
import type {
  CapabilityKind, CapabilityPreviewItem, CapabilityRef, CapabilitySessionLayer, CapabilitySessionList, EffectiveCapabilities,
} from './types.ts'

/** The stored layers that decide one Session's set. */
export interface Layers {
  readonly global: StoredGlobalState
  readonly private?: StoredOverrides
  readonly shared?: StoredOverrides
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
   * 一项是否可用，以及由最高的哪一层决定。
   * @param ref - 技能或 MCP 服务器。
   * @returns 结果和它的依据。
   */
  decide(ref: CapabilityRef): Decided {
    const { layers = [], projectProvided } = this.session ?? {}
    const key = mapKey(ref.kind)
    return layers.reduce((below: Decided, layer, index): Decided => {
      const enabled = sessionDecision(layer[key], ref.name, projectProvided?.[key].has(ref.name) === true)
      return enabled === undefined ? below : { enabled, decidedBy: { by: 'session-layer', index } }
    }, resolveStored(this.layers, ref))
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
      ...Object.keys(this.layers.private?.mcp ?? {}),
      ...Object.keys(this.layers.shared?.mcp ?? {}),
      ...this.session?.knownServers ?? [],
    ])
    return [...names].filter(name => !this.enabled({ kind: 'mcp', name })).sort()
  }
}

/** 一项是否可用，以及它的依据。 */
type Decided = Pick<CapabilityPreviewItem, 'enabled' | 'decidedBy'>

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

/**
 * Resolve one item: a private override, else a shared override, else the library-wide switch, else enabled.
 * @param layers - the stored layers.
 * @param ref - the item.
 * @returns the result and the layer that decides it.
 */
export function resolveStored(layers: Layers, ref: CapabilityRef): Decided {
  const key = mapKey(ref.kind)
  for (const layer of ['private', 'shared'] as const) {
    const override = layers[layer]?.[key][ref.name]
    if (override !== undefined) return { enabled: override === 'on', decidedBy: { by: layer } }
  }
  const stored = layers.global[key][ref.name]
  return stored === undefined ? { enabled: true, decidedBy: { by: 'default' } } : { enabled: stored.enabled, decidedBy: { by: 'library' } }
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
    for (const record of [layers.global[key], layers.private?.[key] ?? {}, layers.shared?.[key] ?? {}]) {
      for (const name of Object.keys(record)) refs.push({ kind, name })
    }
  }
  return refs
}
