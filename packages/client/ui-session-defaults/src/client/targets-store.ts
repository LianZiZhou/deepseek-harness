/** 把一个套装或提示词预设设为各层的默认值：编辑器使用的草稿，以及删除内容之前的清理。 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  layersUsing, valuesAt, withoutTarget, withTarget, withValuesAt, type DefaultsTarget,
} from '@deepseek-ai/dsh-session-defaults/resolve'
import type { EditableScope, SessionDefaultsSettings } from '@deepseek-ai/dsh-session-defaults/types'
import { SessionDefaultsController } from './page-store.ts'
import type { DefaultTargets, DefaultTargetsEditor, DefaultTargetsState } from './slot-contract.ts'

/** 新建的内容在保存之前使用的 id；真实的 id 不含冒号。 */
const UNSAVED_ID = ':unsaved'

class TargetsEditor implements DefaultTargetsEditor {
  readonly store: SnapshotStore<DefaultTargetsState>
  private readonly unfollow: () => void

  constructor(readonly controller: SessionDefaultsController, private item: DefaultsTarget, private readonly closed: () => void) {
    this.store = createSnapshotStore<DefaultTargetsState>({ ...controller.store.getSnapshot(), item })
    this.unfollow = controller.store.subscribe(() => { this.publish() })
  }

  readonly change = (change: (settings: SessionDefaultsSettings) => SessionDefaultsSettings): void => { this.controller.edit(change) }

  readonly revert = (): Promise<void> => this.controller.revert()

  readonly save = async (id: string): Promise<boolean> => {
    const { item } = this
    if (item.id !== id) {
      this.item = { ...item, id }
      this.controller.edit(settings => renameTarget(settings, item, id))
      this.publish()
    }
    await this.controller.save()
    return !this.store.getSnapshot().dirty
  }

  readonly close = (): void => {
    this.unfollow()
    this.closed()
  }

  private publish(): void {
    this.store.set({ ...this.controller.store.getSnapshot(), item: this.item })
  }
}

/**
 * 组合出 `ctx.defaultTargets`。
 * @param ctx - 带有 `remote.sessionDefaults` 的插件上下文。
 * @returns 服务，以及别处改过各层之后调用的 `refresh`。
 */
export function createDefaultTargets(ctx: ClientContext): { readonly service: DefaultTargets; readonly refresh: () => void } {
  const open = new Set<SessionDefaultsController>()
  return {
    refresh: () => { for (const controller of open) void controller.load() },
    service: {
      edit(kind, id = UNSAVED_ID) {
        const controller = new SessionDefaultsController(ctx)
        open.add(controller)
        void controller.load()
        return new TargetsEditor(controller, { kind, id }, () => { open.delete(controller) })
      },
      async forget(target) {
        const controller = new SessionDefaultsController(ctx)
        await controller.load()
        if (controller.store.getSnapshot().view === null) return {}
        controller.edit(settings => layersUsing(settings, target)
          .reduce((next, { scope }) => withoutTarget(next, scope, target), settings))
        await controller.save()
        const { dirty, problem } = controller.store.getSnapshot()
        if (!dirty) return undefined
        return problem?.kind === 'failed' && problem.reason !== undefined ? { reason: problem.reason } : {}
      },
    },
  }
}

/**
 * 把各层里的一项内容换成另一个 id，层和叠加方式不变。
 * @param settings - 全部层。
 * @param item - 原来的内容。
 * @param id - 新的 id。
 * @returns 新的设置。
 */
export function renameTarget(settings: SessionDefaultsSettings, item: DefaultsTarget, id: string): SessionDefaultsSettings {
  return layersUsing(settings, item).reduce(
    (next, { scope, mode }) => withTarget(withoutTarget(next, scope, item), scope, { ...item, id }, mode), settings)
}

/**
 * 取消一层的默认值。这一层本来没有保存这项内容时，恢复它保存的套装或提示词预设，避免留下别的改动。
 * @param settings - 编辑后的全部层。
 * @param scope - 要取消的层。
 * @param item - 正在编辑的内容。
 * @param stored - 已保存的全部层。
 * @returns 新的设置。
 */
export function dropTarget(
  settings: SessionDefaultsSettings, scope: EditableScope, item: DefaultsTarget, stored: SessionDefaultsSettings,
): SessionDefaultsSettings {
  const next = withoutTarget(settings, scope, item)
  const before = valuesAt(stored, scope)
  if (item.kind === 'kit') {
    return before.kit === undefined || before.kit === item.id
      ? next : withValuesAt(next, scope, { ...valuesAt(next, scope), kit: before.kit })
  }
  const { promptPresets } = before
  return promptPresets === undefined || promptPresets.items.includes(item.id)
    ? next : withValuesAt(next, scope, { ...valuesAt(next, scope), promptPresets })
}
