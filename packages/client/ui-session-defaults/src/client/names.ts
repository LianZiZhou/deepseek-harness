/** 场景套装和提示词预设的名称。两项服务都可以没有；没有读到名称时显示 id。 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'

/** 已保存的套装和提示词预设的名称，按 id。 */
export interface ItemNames {
  readonly kits: ReadonlyMap<string, string>
  readonly promptPresets: ReadonlyMap<string, string>
}

/** 读取名称。 */
export class NamesController {
  /** 部件订阅的名称。 */
  readonly store: SnapshotStore<ItemNames> = createSnapshotStore<ItemNames>({ kits: new Map(), promptPresets: new Map() })

  /** 最近一次读取的编号；更早的读取返回后不再采用。 */
  private reading = 0

  /**
   * @param ctx - 插件上下文。
   */
  constructor(private readonly ctx: ClientContext) {}

  /**
   * 读取两份名单；读取失败的一份保留原来的名称。
   * @returns 名称更新后完成。
   */
  async load(): Promise<void> {
    const reading = ++this.reading
    const [kits, presets] = await Promise.all([
      this.ctx.get('remote:scenarioKits')?.list({}),
      this.ctx.get('remote:promptPresets')?.list(),
    ])
    if (reading !== this.reading) return
    this.store.set({
      ...this.store.getSnapshot(),
      ...kits?.ok === true ? { kits: new Map(kits.value.kits.map(({ kit, document }) => [kit, document.name])) } : {},
      ...presets?.ok === true
        ? { promptPresets: new Map(presets.value.presets.map(({ promptPreset, name }) => [promptPreset, name])) }
        : {},
    })
  }
}
