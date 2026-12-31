/** 把当前会话的限速授权与跨会话的自动继续偏好分开提供给错误行。 */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionBinding } from '@deepseek-ai/dsh-api-session-controller/client'
import type { LocaleSnapshot } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { RateLimitOffer, RateLimitRule } from '@deepseek-ai/dsh-command-continue/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { NS } from '../locale.ts'
import { RateLimitResume } from './RateLimitResume.tsx'

type ResumeSettings = { autoResume: RateLimitRule[] }

/** 只有 Host 发布的当前授权和已接受的偏好才会显示为选中。 */
export interface RateLimitResumeInjected {
  hooks: {
    offer: ObservableSnapshot<RateLimitOffer | null>
    resumeSettings: ObservableSnapshot<ConfigFormSnapshot<ResumeSettings>>
    locale: ObservableSnapshot<LocaleSnapshot>
  }
  setEnabled(id: RateLimitOffer['id'], enabled: boolean): Promise<boolean>
  saveRules(previous: RateLimitRule[], rules: RateLimitRule[]): Promise<boolean>
}

function offerSource(ctx: Context, sessionId: SessionId): ObservableSnapshot<RateLimitOffer | null> {
  const state = createSnapshotStore<RateLimitOffer | null>(null)
  const follow = () => ctx.effect(() => {
    const stream = ctx.remote.$stream<RateLimitOffer | null>({
      name: 'rate limit resume',
      open: signal => ctx.remote.rateLimitResume.follow(sessionId, signal),
      // Host 重载会结束流。重连期间不能继续显示上一代的授权。
      ended: () => Object.assign(/* plain-error: 流管理器按此标记重连。 */ new Error('rate limit stream ended'), { code: 'gateway/carrier-lost' }),
      carrierFailed: () => { state.set(null) },
    })
    const reading = (async () => {
      try {
        for await (const item of stream) {
          if (stream.signal.aborted) return
          item.accept()
          state.set(item.value)
        }
      } catch (error) {
        if (stream.signal.aborted) return
        state.set(null)
        ctx.logger.info('ui-chat: rate limit stream stopped', error)
      }
    })()
    return async () => {
      state.set(null)
      await stream.dispose()
      await reading
    }
  }, 'ui-chat: rate limit resume')

  // 同一会话可有多个视图；最后一个可操作的错误行离开时立即停止。
  let count = 0
  let stop: (() => Promise<void>) | undefined
  return {
    getSnapshot: () => state.getSnapshot(),
    subscribe(listener) {
      const unsubscribe = state.subscribe(listener)
      stop ??= follow()
      count++
      let subscribed = true
      return () => {
        if (!subscribed) return
        subscribed = false
        unsubscribe()
        if (--count > 0) return
        void stop?.()
        stop = undefined
      }
    },
  }
}

/**
 * 用随可选远程服务一起卸载的子槽承载恢复控件。
 * @param ctx - 已注入限速恢复服务的聊天上下文。
 */
export function registerRateLimitResume(ctx: Context): void {
  const settings = ctx.configForms.get<ResumeSettings>('command-continue')
  const offers = new WeakMap<SessionBinding, ObservableSnapshot<RateLimitOffer | null>>()
  const unavailable = createSnapshotStore<RateLimitOffer | null>(null)
  function offerFor(id: SessionId) {
    const binding = ctx.sessions.binding(id)
    if (binding === undefined) return unavailable
    let source = offers.get(binding)
    if (source === undefined) {
      source = offerSource(ctx, id)
      offers.set(binding, source)
    }
    return source
  }

  // 配置表单写入整个数组，其他会话不能用旧数组覆盖正在保存的修改。
  let saving = false
  ctx.slots.inject('conversation.chat.rate-limit', () => ctx.slots.register({
    name: 'conversation.chat.rate-limit',
    locale: NS,
    inject: (sessionId: SessionId): RateLimitResumeInjected => ({
      hooks: { offer: offerFor(sessionId), resumeSettings: settings, locale: ctx.locale },
      async setEnabled(id, enabled) {
        const result = await ctx.remote.rateLimitResume.setEnabled(sessionId, id, enabled)
        return result.ok && result.value
      },
      async saveRules(previous, rules) {
        const current = settings.getSnapshot()
        if (saving || current.status !== 'ready' || !current.writable || current.value?.autoResume !== previous) return false
        saving = true
        try {
          return await settings.set('autoResume', rules)
        } finally {
          saving = false
        }
      },
    }),
  }, RateLimitResume))
}
