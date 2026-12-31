/**
 * 新会话默认值的浏览器端：设置页和资源库页，资源库编辑器使用的“默认用于”和“最终结果”，以及把开场文字放进空白会话的输入框。
 */

// 以下导入只有类型：各服务在 Context、插槽和 Remote 上的声明。跨插件协作只经过服务和插槽。
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type {} from '@deepseek-ai/dsh-client-ui-permission-presets/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { ComposerPresetsIcon } from './ComposerPresetsIcon.tsx'
import { CapabilityLayersController, ProjectServersController } from './capability-store.ts'
import { DefaultsEditorController } from './editor-store.ts'
import type { DefaultsEditorInjected } from './EditorParts.tsx'
import { FinalResult } from './FinalResult.tsx'
import { KitComposer } from './KitComposer.tsx'
import { LibraryDefaultsPage } from './LibraryDefaultsPage.tsx'
import { de, en, es, fr, ja, pt, ru, zh, type SessionDefaultsKey } from './locales.ts'
import { NamesController } from './names.ts'
import { followOpeningText } from './opening-text.ts'
import { SessionDefaultsController } from './page-store.ts'
import { FinalResultController } from './result-store.ts'
import { SessionDefaultsPage, type SessionDefaultsPageInjected } from './SessionDefaultsPage.tsx'
import { Targets } from './Targets.tsx'
import { createDefaultTargets } from './targets-store.ts'
import { UsedBy } from './UsedBy.tsx'
import type { CatalogInjected } from './use-catalog.ts'

export type { SessionDefaultsKey } from './locales.ts'
export type { SaveProblem, SessionDefaultsPageState } from './page-store.ts'
export type { ItemNames } from './names.ts'
export type { FinalResultState, PreviewRequest } from './result-store.ts'
export type { SessionDefaultsPageInjected, SessionDefaultsPageProps } from './SessionDefaultsPage.tsx'
export type {
  DefaultTargets, DefaultTargetsEditor, DefaultTargetsState, FinalResultInput, KitComposerInput, KitComposerValues, SessionModeRoster,
  SessionModes, TargetsInput, UsedByInput,
} from './slot-contract.ts'
export type { CatalogInjected, WorkspaceTitles } from './use-catalog.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** 聊天框预设页的文案。 */
    'settings.sessionDefaults': SessionDefaultsKey
  }
}

const NS = 'settings.sessionDefaults'
const SECTION = 'composer-presets'
const LIBRARY_PAGE = 'session-defaults'

/** 需要的服务。 */
export const inject = [
  'slots', 'locale', 'remote', 'remote:sessionDefaults', 'sessions', 'workspaces', 'conversation',
  'modelDirectories', 'permissionDefaults', 'sessionModes',
]

/**
 * 注册设置页和它的图标，并开始为空白会话放入开场文字。
 * @param ctx - 浏览器插件上下文。
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-session-defaults: dictionaries')
  const t = ctx.locale.bind(NS)
  const controller = new SessionDefaultsController(ctx)
  const defaultTargets = createDefaultTargets(ctx)
  const names = new NamesController(ctx)
  const result = new FinalResultController(ctx)
  const switches = new CapabilityLayersController(ctx)
  const editor = new DefaultsEditorController(controller, switches)
  // 页面按自己预览的工作区读取名单，与编辑套装和提示词预设的部件分开。
  const pageNames = new NamesController(ctx)
  const servers = new ProjectServersController(ctx)
  const preview = new FinalResultController(ctx, true)
  ctx.provide('defaultTargets', defaultTargets.service)
  let listed = false
  let reading: Promise<void> | undefined
  const loadSaved = (): void => {
    listed = true
    if (controller.store.getSnapshot().view === null) reading ??= controller.load().finally(() => { reading = undefined })
  }
  ctx.effect(() => {
    const show = (): void => {
      result.refresh()
      preview.refresh()
    }
    const showItems = (): void => {
      void pageNames.refresh()
      show()
    }
    const showSwitches = (): void => {
      if (switches.store.getSnapshot().view !== null) void switches.load()
      void servers.refresh()
      showItems()
    }
    const refresh = (): void => {
      // 设置页或资源库列表显示过各层之后才需要跟随别处的修改。
      if (listed || controller.store.getSnapshot().view !== null) void controller.load()
      defaultTargets.refresh()
      show()
    }
    const disposers = [
      ctx.remote.$on('session-defaults/changed', refresh),
      ctx.remote.$on('scenario-kit/changed', showItems),
      ctx.remote.$on('prompt-preset/changed', showItems),
      ctx.remote.$on('capability-library/changed', showSwitches),
      ctx.on('connection/reset', () => {
        refresh()
        showSwitches()
      }),
      () => {
        result.close()
        preview.close()
      },
    ]
    // 项目文件可能在别的程序里改过，回到窗口时重新读取。
    window.addEventListener('focus', show)
    return () => {
      window.removeEventListener('focus', show)
      for (const dispose of disposers) dispose()
    }
  }, 'ui-session-defaults: settings refresh')
  ctx.effect(() => followOpeningText(ctx), 'ui-session-defaults: opening text')

  const { modelDirectories, permissionDefaults, sessionModes } = ctx
  const catalogHooks: CatalogInjected['hooks'] = {
    modes: sessionModes.roster,
    permissions: permissionDefaults.catalog,
    permissionModes: permissionDefaults.modes,
    models: modelDirectories.catalogState,
    workspaceTitles: ctx.workspaces.list,
  }
  const catalogNames: Omit<CatalogInjected, 'hooks'> = {
    modeName: id => sessionModes.nameOf(id),
    permissionChoice: option => permissionDefaults.choice(option),
  }
  const confirmPermission = (preset: string): Promise<boolean> => permissionDefaults.confirm(preset)
  const loadNames = (): void => {
    void names.load()
    void sessionModes.load()
  }
  const currentWorkspace = (): WorkspaceId | undefined => {
    const main = Object.values(ctx.sessions.list.getSnapshot().byId).find(({ retainedBy }) => (retainedBy.mainView ?? 0) > 0)
    return main === undefined ? undefined
      : ctx.workspaces.list.getSnapshot().items.find(({ sessionIds }) => sessionIds.includes(main.id))?.workspaceId
  }
  ctx.effect(() => ctx.slots.registerFactory({
    name: 'sessionDefaults.kitComposer', scope: 'root', locale: NS,
    inject: () => ({ hooks: catalogHooks, ...catalogNames, confirmPermission }),
  }, KitComposer), 'ui-session-defaults: kit composer')
  ctx.effect(() => ctx.slots.registerFactory({
    name: 'sessionDefaults.targets', scope: 'root', locale: NS,
    inject: () => ({ hooks: { ...catalogHooks, names: names.store }, ...catalogNames, loadNames }),
  }, Targets), 'ui-session-defaults: default targets')
  ctx.effect(() => ctx.slots.registerFactory({
    name: 'sessionDefaults.usedBy', scope: 'root', inline: true, locale: NS,
    inject: () => ({ hooks: { ...catalogHooks, saved: controller.store }, ...catalogNames, load: loadSaved }),
  }, UsedBy), 'ui-session-defaults: used by')
  ctx.effect(() => ctx.slots.registerFactory({
    name: 'sessionDefaults.result', scope: 'root', locale: NS,
    inject: () => ({
      hooks: { ...catalogHooks, names: names.store, result: result.store }, ...catalogNames, loadNames,
      show: (request) => { result.show(request) },
      retry: () => { result.refresh() },
      close: () => { result.close() },
      currentWorkspace: () => ctx.get('librarySelection')?.workspaceId ?? currentWorkspace(),
    }),
  }, FinalResult), 'ui-session-defaults: final result')
  const editorInjected = (): DefaultsEditorInjected => ({
    hooks: {
      page: controller.store, switches: switches.store, editor: editor.store, names: pageNames.store,
      preview: preview.store, servers: servers.store,
      ...catalogHooks,
    },
    load: () => {
      void controller.load()
      void switches.load()
      void sessionModes.load()
    },
    edit: (change) => { controller.edit(change) },
    editSwitches: (scope, change) => { switches.edit(scope, change) },
    select: (scope, context) => { editor.select(scope, context) },
    revert: () => { void editor.revert() },
    revertSettings: () => { void controller.revert() },
    revertSwitches: () => { void switches.revert() },
    save: () => { void editor.save() },
    showPreview: (request) => { preview.show(request) },
    retryPreview: () => { preview.refresh() },
    closePreview: () => { preview.close() },
    loadNames: (workspaceId) => { void pageNames.load(workspaceId) },
    loadServers: (workspaceId) => { void servers.load(workspaceId) },
    ...catalogNames,
    confirmPermission,
    currentWorkspace,
  })
  ctx.slots.inject('library.page', () => ctx.slots.register({
    name: 'library.page',
    id: LIBRARY_PAGE,
    // 提示词预设（20）之前：这是“预设与套装”一组的第一页。
    order: 15,
    label: () => t('library.title'),
    locale: NS,
    inject: editorInjected,
  }, LibraryDefaultsPage))
  const libraryPage = {
    getSnapshot: () => ctx.get('libraryPages') !== undefined
      && ctx.slots.entries('library.page').some(({ options }) => options.id === LIBRARY_PAGE),
    subscribe: (listener: () => void) => ctx.slots.subscribe('library.page', listener),
  }
  const injected = (): SessionDefaultsPageInjected => {
    const { hooks, ...operations } = editorInjected()
    return { hooks: { ...hooks, libraryPage }, ...operations, openLibrary: () => { ctx.get('libraryPages')?.open(LIBRARY_PAGE) } }
  }
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: SECTION,
    // 紧接会话模式（20）：两页都决定新会话打开时的样子。
    order: 20.5,
    label: () => t('title'),
    locale: NS,
    inject: injected,
  }, SessionDefaultsPage))
  ctx.slots.inject('settings.section.icon', () => ctx.slots.register({ name: 'settings.section.icon', id: SECTION }, ComposerPresetsIcon))
}
