/**
 * 供其他设置页为新会话选择权限：展示数据与通用设置中的默认权限行相同，需要确认的模式也使用同一个确认框。
 */
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { PermissionCatalogState } from './catalog.ts'
import type { PermissionConfirmationController } from './confirmation.ts'
import {
  isModeSelectable, resolveModePresentation,
  type PermissionModeMap, type PermissionModeOption, type PermissionModePresentation, type PermissionModeRegistry,
} from './registry.ts'

/** 可作为新会话默认值的一个权限。 */
export interface PermissionDefaultChoice extends PermissionModePresentation {
  readonly id: string
  /** 需要确认但还没有确认文案的模式不可选。 */
  readonly selectable: boolean
}

/** `ctx.permissionDefaults`：为新会话选择权限所需的目录、展示和确认。 */
export interface PermissionDefaults {
  /** Host 权限目录。 */
  readonly catalog: HostObservable<PermissionCatalogState>
  /** 已注册的模式展示；变化后要重新调用 {@link PermissionDefaults.choice}。 */
  readonly modes: HostObservable<PermissionModeMap>
  /**
   * 按当前语言得出一个权限的展示。
   * @param option - 目录中的权限。
   * @returns 名称、图标、说明，以及现在能否选择。
   */
  choice(option: PermissionModeOption): PermissionDefaultChoice
  /**
   * 需要时弹出确认框；用户勾选的“不再提醒”随即保存。
   * @param preset - 要选择的权限 id。
   * @returns 可以采用这个权限时为 true。
   */
  confirm(preset: string): Promise<boolean>
}

/**
 * 组合出 `ctx.permissionDefaults`。
 * @param catalog - Host 权限目录。
 * @param registry - 模式展示的注册表。
 * @param confirmations - 共用的确认框。
 * @returns 服务。
 */
export function createPermissionDefaults(
  catalog: HostObservable<PermissionCatalogState>,
  registry: PermissionModeRegistry,
  confirmations: PermissionConfirmationController,
): PermissionDefaults {
  return {
    catalog,
    modes: registry.store,
    choice: (option) => {
      const modes = registry.store.getSnapshot()
      return {
        ...resolveModePresentation(modes, option),
        id: option.value,
        selectable: isModeSelectable(modes, option, 'default'),
      }
    },
    confirm: async (preset) => {
      const answer = await confirmations.ask({ preset, target: 'default' })
      if (answer.remember) void confirmations.persistSkip(preset)
      return answer.confirmed
    },
  }
}
