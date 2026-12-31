/** 场景套装和提示词预设的名单。两项服务都可以没有；没有读到名称时显示 id。 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'

/** 一份名单的读取状态；`absent` 表示没有提供它的插件。 */
export type RosterStatus = 'absent' | 'reading' | 'read'

/** 已保存的套装和提示词预设的名称，按 id。 */
export interface ItemNames {
  readonly kits: ReadonlyMap<string, string>
  /** 按应用次序。 */
  readonly promptPresets: ReadonlyMap<string, string>
  /** 不能使用的套装缺少的内容，按套装 id；能使用的不列出。 */
  readonly kitMissing: ReadonlyMap<string, readonly string[]>
  /** 已停用的提示词预设。 */
  readonly disabledPresets: ReadonlySet<string>
  readonly served: { readonly kits: RosterStatus; readonly promptPresets: RosterStatus }
}

/** 还没有读取过的名单。 */
export const NO_NAMES: ItemNames = {
  kits: new Map(), promptPresets: new Map(), kitMissing: new Map(), disabledPresets: new Set(),
  served: { kits: 'absent', promptPresets: 'absent' },
}

/** 读取名称。 */
export class NamesController {
  /** 部件订阅的名称。 */
  readonly store: SnapshotStore<ItemNames> = createSnapshotStore<ItemNames>(NO_NAMES)

  /** 最近一次读取的编号；更早的读取返回后不再采用。 */
  private reading = 0
  private workspaceId: WorkspaceId | undefined

  /**
   * @param ctx - 插件上下文。
   */
  constructor(private readonly ctx: ClientContext) {}

  /**
   * 读取两份名单；读取失败的一份保留原来的名称。
   * @param workspaceId - 按这个工作区检查套装能否使用；省略时按不属于工作区的会话检查。
   * @returns 名称更新后完成。
   */
  async load(workspaceId?: WorkspaceId): Promise<void> {
    const reading = ++this.reading
    this.workspaceId = workspaceId
    const kitRemote = this.ctx.get('remote:scenarioKits')
    const presetRemote = this.ctx.get('remote:promptPresets')
    const previous = this.store.getSnapshot()
    this.store.set({
      ...previous,
      served: { kits: startOf(kitRemote, previous.served.kits), promptPresets: startOf(presetRemote, previous.served.promptPresets) },
    })
    const [kits, presets] = await Promise.all([
      kitRemote?.list(workspaceId === undefined ? {} : { workspaceId }),
      presetRemote?.list(),
    ])
    if (reading !== this.reading) return
    const current = this.store.getSnapshot()
    this.store.set({
      ...current,
      served: {
        kits: kits?.ok === true ? 'read' : current.served.kits, promptPresets: presets?.ok === true ? 'read' : current.served.promptPresets,
      },
      ...kits?.ok === true ? {
        kits: new Map(kits.value.kits.map(({ kit, document }) => [kit, document.name])),
        kitMissing: new Map(kits.value.kits.flatMap(({ kit, missing }) =>
          missing.length === 0 ? [] : [[kit, missing.map(({ name }) => name)]])),
      } : {},
      ...presets?.ok === true
        ? {
          promptPresets: new Map(presets.value.presets.toSorted((left, right) => left.order - right.order)
            .map(({ promptPreset, name }) => [promptPreset, name])),
          disabledPresets: new Set(presets.value.presets.flatMap(({ enabled, promptPreset }) => enabled ? [] : [promptPreset])),
        }
        : {},
    })
  }

  /**
   * 按上次的工作区重新读取；没有读取过时不做任何事。
   * @returns 名称更新后完成。
   */
  async refresh(): Promise<void> {
    if (this.reading > 0) await this.load(this.workspaceId)
  }
}

function startOf(remote: object | undefined, previous: RosterStatus): RosterStatus {
  if (remote === undefined) return 'absent'
  return previous === 'read' ? 'read' : 'reading'
}
