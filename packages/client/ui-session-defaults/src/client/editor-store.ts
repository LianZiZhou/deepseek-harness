/** 新会话默认页的编辑状态：正在编辑的层，以及把两处保存的内容当作一份改动保存和还原。切换页面后仍然保留。 */
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { CapabilityLayerChanges, CapabilityLayerMaps } from '@deepseek-ai/dsh-capability-library/types'
import type { EditableScope, SessionDefaults, SessionDefaultsSettings } from '@deepseek-ai/dsh-session-defaults/types'
import { deepEqualJson } from '@deepseek-ai/dsh-util-values'
import { NO_SWITCHES, type CapabilityLayersController } from './capability-store.ts'
import type { SessionDefaultsController } from './page-store.ts'
import type { PreviewContext } from './preview.ts'

/** 编辑器的状态。 */
export interface EditorState {
  /** 正在编辑的层。 */
  readonly scope: EditableScope
  /** 预览的位置；用户还没有换过时为 undefined。 */
  readonly context: PreviewContext | undefined
  /** 正在保存其中任何一部分。 */
  readonly saving: boolean
}

/** 编辑器的状态和整体的保存、还原。 */
export class DefaultsEditorController {
  /** 页面订阅的状态。 */
  readonly store: SnapshotStore<EditorState> = createSnapshotStore<EditorState>({ scope: { kind: 'user' }, context: undefined, saving: false })

  /**
   * @param settings - 各层的默认值。
   * @param capabilities - 各层的技能和 MCP 服务器开关。
   */
  constructor(private readonly settings: SessionDefaultsController, private readonly capabilities: CapabilityLayersController) {}

  /**
   * 换一层编辑，或者换一个预览的位置。
   * @param scope - 正在编辑的层。
   * @param context - 预览的位置。
   */
  select(scope: EditableScope, context: PreviewContext | undefined): void {
    this.store.set({ ...this.store.getSnapshot(), scope, context })
  }

  /**
   * 保存全部改动：先保存默认值，成功后再保存技能和 MCP 服务器的开关。没有保存的部分留在各自的草稿里，并说明原因。
   * @returns 全部答复后完成。
   */
  async save(): Promise<void> {
    if (this.store.getSnapshot().saving) return
    this.store.set({ ...this.store.getSnapshot(), saving: true })
    try {
      await this.settings.save()
      if (!this.settings.store.getSnapshot().dirty) await this.capabilities.save()
    } finally {
      this.store.set({ ...this.store.getSnapshot(), saving: false })
    }
  }

  /**
   * 放弃全部改动。
   * @returns 两处都恢复后完成。
   */
  async revert(): Promise<void> {
    await Promise.all([this.settings.revert(), this.capabilities.revert()])
  }
}

/** 计算改动数量所需的数据。 */
export interface ChangeInput {
  readonly saved: SessionDefaultsSettings
  readonly draft: SessionDefaultsSettings
  readonly savedSwitches: CapabilityLayerMaps | null
  readonly changes: CapabilityLayerChanges
}

/**
 * 数出没有保存的改动：每一层的每个字段算一处，层的次序算一处。
 * @param input - 保存的内容和草稿。
 * @returns 改动的数量。
 */
export function countChanges({ saved, draft, savedSwitches, changes }: ChangeInput): number {
  const before = layersIn(saved)
  const after = layersIn(draft)
  const values = [...new Set([...before.keys(), ...after.keys()])].reduce((sum, key) => sum + differing(before.get(key), after.get(key)), 0)
  const switches = (['groups', 'workspaces'] as const).reduce((sum, key) => sum + Object.entries(changes[key] ?? {})
    .reduce((count, [id, layer]) => count + differing(savedSwitches?.[key][id] ?? NO_SWITCHES, layer), 0), 0)
  return values + switches + (deepEqualJson(saved.order, draft.order) ? 0 : 1)
}

function differing<Layer extends object>(before: Layer | undefined, after: Layer | undefined): number {
  const left = new Map<string, unknown>(Object.entries(before ?? {}))
  const right = new Map<string, unknown>(Object.entries(after ?? {}))
  return [...new Set([...left.keys(), ...right.keys()])].filter(key => !deepEqualJson(left.get(key), right.get(key))).length
}

/** 全部层的值，按各不相同的键。 */
function layersIn({ user, groups, workspaces, providers }: SessionDefaultsSettings): ReadonlyMap<string, SessionDefaults> {
  const keyed = (kind: string, layers: Readonly<Record<string, SessionDefaults>>): [string, SessionDefaults][] =>
    Object.entries(layers).map(([id, values]) => [JSON.stringify([kind, id]), values])
  return new Map([
    ['user', user] as const, ...keyed('group', groups), ...keyed('workspace', workspaces),
    ...Object.entries(providers).flatMap(([provider, { defaults = {}, models = {} }]) => [
      ...keyed('provider', { [provider]: defaults }), ...keyed(`model:${provider}`, models),
    ]),
  ])
}
