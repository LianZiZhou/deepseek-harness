/** 从注入的几份目录拼出 {@link DefaultsCatalog} 的 Hook；设置页和各个部件共用。 */
import { useMemo } from 'react'
import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace'
import type { ModelCatalogState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { PermissionCatalogState, PermissionDefaults, PermissionModeMap } from '@deepseek-ai/dsh-client-ui-permission-presets/client'
import type { CommonKeyOf, HostObservable, InjectFace, Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionDefaultsView } from '@deepseek-ai/dsh-session-defaults/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { buildCatalog, type DefaultsCatalog } from './catalog.ts'
import type { SessionDefaultsKey } from './locales.ts'
import type { ItemNames } from './names.ts'
import type { SessionModeRoster } from './slot-contract.ts'

/** 工作区列表里用到的部分。 */
export interface WorkspaceTitles {
  readonly items: readonly { readonly workspaceId: WorkspaceId; readonly title: string }[]
}

/** 拼出目录所需的数据来源。 */
export interface CatalogInjected {
  hooks: {
    modes: HostObservable<SessionModeRoster>
    permissions: HostObservable<PermissionCatalogState>
    permissionModes: HostObservable<PermissionModeMap>
    models: HostObservable<ModelCatalogState>
    workspaceTitles: HostObservable<WorkspaceTitles>
  }
  modeName: (id: string) => string
  permissionChoice: PermissionDefaults['choice']
}

/**
 * 拼出目录，并在任何一份来源变化后更新。
 * @param sources - 注入的数据来源和文案。
 * @param groups - 工作区分组。
 * @param names - 套装和提示词预设的名单；只编辑聊天框字段的部件不传。
 * @returns 目录；来源不变时是同一个对象。
 */
export function useCatalog(
  sources: InjectFace<CatalogInjected> & { readonly t: Translate<SessionDefaultsKey | CommonKeyOf> }, groups: SessionDefaultsView['groups'],
  names?: ItemNames,
): DefaultsCatalog {
  const { modeName, permissionChoice, t, useModels, useModes, usePermissionModes, usePermissions, useWorkspaceTitles } = sources
  const modes = useModes(value => value)
  const permissions = usePermissions(value => value)
  const permissionModes = usePermissionModes(value => value)
  const models = useModels(value => value)
  const workspaces = useWorkspaceTitles(value => value.items)
  return useMemo(
    () => buildCatalog({
      modes, modeName, permissions, permissionChoice, models, groups,
      workspaces: workspaces.map(({ workspaceId, title }) => ({ workspaceId, title: workspaceDisplayTitle(title, t('workspace.defaultName')) })),
      ...names === undefined ? {} : { items: { names, t } },
    }),
    // permissionChoice 和 modeName 的结果随权限注册表和文案变化，所以依赖里有 permissionModes 和 t。
    [modes, modeName, permissions, permissionChoice, permissionModes, models, workspaces, groups, names, t],
  )
}
