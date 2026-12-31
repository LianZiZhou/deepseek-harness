/**
 * 聊天框预设的浏览器端：设置页，以及把开场文字放进空白会话的输入框。
 */

// 以下导入只有类型：各服务在 Context、插槽和 Remote 上的声明。跨插件协作只经过服务和插槽。
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-agent-preset/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type {} from '@deepseek-ai/dsh-client-ui-permission-presets/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { ComposerPresetsIcon } from './ComposerPresetsIcon.tsx'
import { de, en, es, fr, ja, pt, ru, zh, type SessionDefaultsKey } from './locales.ts'
import { followOpeningText } from './opening-text.ts'
import { SessionDefaultsController } from './page-store.ts'
import { SessionDefaultsPage, type SessionDefaultsPageInjected } from './SessionDefaultsPage.tsx'

export type { SessionDefaultsKey } from './locales.ts'
export type { SaveProblem, SessionDefaultsPageState } from './page-store.ts'
export type { SessionDefaultsPageInjected, SessionDefaultsPageProps, WorkspaceTitles } from './SessionDefaultsPage.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** 聊天框预设页的文案。 */
    'settings.sessionDefaults': SessionDefaultsKey
  }
}

const NS = 'settings.sessionDefaults'
const SECTION = 'composer-presets'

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
  ctx.effect(() => {
    // 打开过设置页之后才需要跟随别处的修改。
    const refresh = (): void => { if (controller.store.getSnapshot().view !== null) void controller.load() }
    const disposers = [
      ctx.remote.$on('session-defaults/changed', refresh),
      ctx.on('connection/reset', refresh),
    ]
    return () => { for (const dispose of disposers) dispose() }
  }, 'ui-session-defaults: settings refresh')
  ctx.effect(() => followOpeningText(ctx), 'ui-session-defaults: opening text')

  const { modelDirectories, permissionDefaults, sessionModes } = ctx
  const injected = (): SessionDefaultsPageInjected => ({
    hooks: {
      page: controller.store,
      modes: sessionModes.roster,
      permissions: permissionDefaults.catalog,
      permissionModes: permissionDefaults.modes,
      models: modelDirectories.catalogState,
      workspaces: ctx.workspaces.list,
    },
    load: () => {
      void controller.load()
      void sessionModes.load()
    },
    edit: (change) => { controller.edit(change) },
    revert: () => { void controller.revert() },
    save: () => { void controller.save() },
    modeName: id => sessionModes.nameOf(id),
    permissionChoice: option => permissionDefaults.choice(option),
    confirmPermission: preset => permissionDefaults.confirm(preset),
    currentWorkspace: () => {
      const main = Object.values(ctx.sessions.list.getSnapshot().byId).find(({ retainedBy }) => (retainedBy.mainView ?? 0) > 0)
      return main === undefined ? undefined
        : ctx.workspaces.list.getSnapshot().items.find(({ sessionIds }) => sessionIds.includes(main.id))?.workspaceId
    },
  })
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
