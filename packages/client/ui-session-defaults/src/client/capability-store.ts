/** 分组和工作区的技能与 MCP 服务器开关：保存的内容、没有保存的改动，以及不能在这里打开的项目服务器。 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {
  CapabilityLayerChanges, CapabilityLayerMaps, CapabilityLayersValue, CapabilityOverrides,
} from '@deepseek-ai/dsh-capability-library/types'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { DefaultsScope } from '@deepseek-ai/dsh-session-defaults/types'
import { deepEqualJson } from '@deepseek-ai/dsh-util-values'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'

/** 没有任何开关的一层。 */
export const NO_SWITCHES: CapabilityOverrides = { skills: {}, mcp: {} }

/** 能保存开关的层。 */
export type SwitchScope = Extract<DefaultsScope, { kind: 'group' | 'workspace' }>

/** 各层开关的数据和读写状态。 */
export interface CapabilityLayersState {
  /** `absent` 表示没有能力库。 */
  readonly status: 'absent' | 'loading' | 'ready' | 'error'
  /** 改动所依据的 Host 数据。 */
  readonly view: CapabilityLayersValue | null
  /** 编辑后的各层；没有改动时与 `view` 相同。 */
  readonly draft: CapabilityLayerMaps | null
  /** 改过的层；没有改动时为空对象。 */
  readonly changes: CapabilityLayerChanges
  readonly dirty: boolean
  readonly saving: boolean
  /** 上次保存为什么没有成功；`conflict` 表示别处先保存了修改，只能重新载入。 */
  readonly problem: 'conflict' | 'failed' | null
}

/** 读取、编辑和保存各层的开关。 */
export class CapabilityLayersController {
  /** 页面订阅的状态。 */
  readonly store: SnapshotStore<CapabilityLayersState> = createSnapshotStore<CapabilityLayersState>({
    status: 'absent', view: null, draft: null, changes: {}, dirty: false, saving: false, problem: null,
  })

  /** 最近一次读取的编号；更早的读取返回后不再采用。 */
  private reading = 0

  /**
   * @param ctx - 插件上下文；能力库可以没有。
   */
  constructor(private readonly ctx: ClientContext) {}

  /**
   * 读取 Host 上的开关。有未保存的改动时保留改动；若保存的内容已在别处变化，标记为冲突。
   * @returns 状态更新后完成。
   */
  async load(): Promise<void> {
    const reading = ++this.reading
    const remote = this.ctx.get('remote:capabilityLibrary')
    if (remote === undefined) {
      this.set({ status: 'absent' })
      return
    }
    if (this.store.getSnapshot().view === null) this.set({ status: 'loading' })
    const result = await remote.layers()
    // 保存期间不采用读到的内容：保存的结果更新。
    if (reading !== this.reading || this.store.getSnapshot().saving) return
    if (!result.ok) {
      this.set({ status: 'error' })
      return
    }
    const { value } = result
    const { view, draft, dirty } = this.store.getSnapshot()
    if (!dirty || view === null || draft === null || !hasChanges(changesOf(value, draft))) this.adopt(value)
    else if (value.revision === view.revision) this.set({ status: 'ready' })
    else this.set({ status: 'ready', problem: 'conflict' })
  }

  /**
   * 修改一层的开关。
   * @param scope - 分组或工作区。
   * @param change - 由现在的开关得出新的开关。
   */
  edit(scope: SwitchScope, change: (switches: CapabilityOverrides) => CapabilityOverrides): void {
    const { view, draft, saving, problem } = this.store.getSnapshot()
    if (view === null || draft === null || saving) return
    const next = change(switchesAt(draft, scope))
    const edited: CapabilityLayerMaps = scope.kind === 'group'
      ? { ...draft, groups: { ...draft.groups, [scope.groupId]: next } }
      : { ...draft, workspaces: { ...draft.workspaces, [scope.workspaceId]: next } }
    const changes = changesOf(view, edited)
    this.set({ draft: edited, changes, dirty: hasChanges(changes), problem: problem === 'conflict' ? problem : null })
  }

  /**
   * 放弃改动，回到上次读到的内容；别处已经改过时重新读取。
   * @returns 恢复或读到新内容后完成。
   */
  async revert(): Promise<void> {
    const { view, problem } = this.store.getSnapshot()
    if (view !== null) this.adopt(view)
    if (problem === 'conflict') await this.load()
  }

  /**
   * 保存改过的层。
   * @returns Host 答复后完成；失败时改动不变。
   */
  async save(): Promise<void> {
    const { view, changes, dirty, saving, problem } = this.store.getSnapshot()
    const remote = this.ctx.get('remote:capabilityLibrary')
    if (remote === undefined || view === null || !dirty || saving || problem === 'conflict') return
    this.set({ saving: true, problem: null })
    const result = await remote.saveLayers({ ...changes, expectedRevision: view.revision })
    if (result.ok) this.adopt(result.value)
    else this.set({ saving: false, problem: result.error.code === 'capability-library/layers-conflict' ? 'conflict' : 'failed' })
  }

  private adopt(view: CapabilityLayersValue): void {
    this.set({ status: 'ready', view, draft: view, changes: {}, dirty: false, saving: false, problem: null })
  }

  private set(patch: Partial<CapabilityLayersState>): void {
    this.store.set({ ...this.store.getSnapshot(), ...patch })
  }
}

/**
 * 读出一层的开关。
 * @param layers - 全部层。
 * @param scope - 分组或工作区。
 * @returns 这一层的开关；没有设过时为空的一层。
 */
export function switchesAt(layers: CapabilityLayerMaps, scope: SwitchScope): CapabilityOverrides {
  return (scope.kind === 'group' ? layers.groups[scope.groupId] : layers.workspaces[scope.workspaceId]) ?? NO_SWITCHES
}

function changesOf(saved: CapabilityLayerMaps, draft: CapabilityLayerMaps): CapabilityLayerChanges {
  const changed = (key: 'groups' | 'workspaces'): CapabilityLayerChanges => {
    const ids = new Set([...Object.keys(saved[key]), ...Object.keys(draft[key])])
    const entries = [...ids].flatMap((id): [string, CapabilityOverrides][] => {
      const next = draft[key][id] ?? NO_SWITCHES
      return deepEqualJson(saved[key][id] ?? NO_SWITCHES, next) ? [] : [[id, next]]
    })
    return entries.length === 0 ? {} : { [key]: Object.fromEntries(entries) }
  }
  return { ...changed('groups'), ...changed('workspaces') }
}

function hasChanges(changes: CapabilityLayerChanges): boolean {
  return changes.groups !== undefined || changes.workspaces !== undefined
}

/** 一个项目服务器为什么不会启动：没有获得信任、信任之后定义又变了，或者名称已被占用。 */
export type ServerProblem = 'untrusted' | 'changed' | 'conflict'

/** 读取一个工作区里不会启动的项目服务器。 */
export class ProjectServersController {
  /** 按服务器名称；读取失败时保留原来的内容。 */
  readonly store: SnapshotStore<ReadonlyMap<string, ServerProblem>> = createSnapshotStore<ReadonlyMap<string, ServerProblem>>(new Map())

  private reading = 0
  private workspaceId: WorkspaceId | undefined

  /**
   * @param ctx - 插件上下文；能力库可以没有。
   */
  constructor(private readonly ctx: ClientContext) {}

  /**
   * 读取一个工作区。
   * @param workspaceId - 工作区；省略时没有项目服务器。
   * @returns 内容更新后完成。
   */
  async load(workspaceId: WorkspaceId | undefined): Promise<void> {
    const reading = ++this.reading
    if (workspaceId !== this.workspaceId) this.store.set(new Map())
    this.workspaceId = workspaceId
    if (workspaceId === undefined) return
    const result = await this.ctx.get('remote:capabilityLibrary')?.projectMcp({ workspaceId })
    if (reading !== this.reading || result?.ok !== true) return
    this.store.set(new Map(result.value.servers.flatMap(({ name, trust, conflict }): [string, ServerProblem][] => {
      if (trust !== 'trusted') return [[name, trust]]
      return conflict === undefined ? [] : [[name, 'conflict']]
    })))
  }

  /**
   * 重新读取现在的工作区。
   * @returns 内容更新后完成。
   */
  async refresh(): Promise<void> {
    if (this.workspaceId !== undefined) await this.load(this.workspaceId)
  }
}
