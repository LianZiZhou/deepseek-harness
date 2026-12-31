/** 与聊天卡共用同一份已接受的偏好，服务移除时同时撤销设置页和导航图标。 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { IconRefreshOutlineMedium, IconRefreshOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { RateLimitSettings } from '@deepseek-ai/dsh-command-continue/types'
import { NS } from '../locale.ts'
import { saveRateLimitSettings } from '../rate-limit-write.ts'
import { RateLimitSettingsPage, type RateSettingsInjected } from './RateLimitSettingsPage.tsx'

const namespace = 'command-continue'
const id = 'rate-limit-resume'

function RateLimitSettingsIcon({ size, active }: PropsRuntime<'settings.section.icon'>) {
  return active ? <IconRefreshOutlineMedium size={size} /> : <IconRefreshOutlineRegular size={size} />
}

/**
 * 挂载用户可见的限流恢复设置。
 * @param ctx - 提供聊天偏好和模型目录的客户端上下文。
 */
export function registerRateLimitSettings(ctx: Context): void {
  const form = ctx.configForms.get<RateLimitSettings>(namespace)
  const directory = ctx.modelDirectories
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.configForms.whileServed([namespace], () => ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id, order: 24.75, label: () => t('rateSettings.nav'), locale: NS,
    inject: (): RateSettingsInjected => ({
      hooks: { rateSettings: form, rateCatalog: directory.catalogState },
      retry: () => { void directory.refreshCatalog() },
      listProviders: async () => {
        const result = await ctx.remote.llm.listProviders()
        if (!result.ok) throw result.error
        return result.value
      },
      save: (previous, next) => saveRateLimitSettings(form, previous, next),
    }),
  }, RateLimitSettingsPage))), 'ui-chat: rate limit settings')
  ctx.effect(() => ctx.configForms.whileServed([namespace], () => ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
    name: 'settings.section.icon', id,
  }, RateLimitSettingsIcon))), 'ui-chat: rate limit settings icon')
}
