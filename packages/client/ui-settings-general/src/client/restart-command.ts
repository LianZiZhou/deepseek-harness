/** `/restart` 只在本机执行：不写入会话记录，也不发送给模型。 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only: pulls the ctx.commandUi merge.
import type {} from '@deepseek-ai/dsh-client-ui-commands/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import { IconRefreshOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'

/** 不含斜杠的命令名；提示行显示同一个命令。 */
export const RESTART_COMMAND = 'restart'

/**
 * 注册 `/restart`；命令服务就绪前不出现在菜单中。
 * @param ctx - 拥有该命令的客户端 Context。
 * @param t - `settings` 命名空间的文案。
 * @param restart - 交给桌面壳执行的重启操作；有任务运行时由桌面壳询问用户。
 */
export function registerRestartCommand(ctx: ClientContext, t: TranslateNS<'settings'>, restart: () => void): void {
  ctx.inject(['commandUi'], (scope: ClientContext) => {
    scope.effect(() => scope.commandUi.register({
      name: RESTART_COMMAND,
      label: () => t('desktop.restart.label'),
      description: () => t('desktop.restart.description'),
      icon: IconRefreshOutlineRegular,
      // 不可用的命令会作为普通消息发送给模型，因此始终可用。
      available: () => true,
      ui: { kind: 'action', run: restart },
    }), 'ui-settings-general: /restart command')
  })
}
