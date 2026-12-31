/** 限速错误的本次恢复开关与未来记忆范围。 */
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Button, Checkbox, IconClockOutlineRegular, SegmentedControl } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { changeRateLimits, effectiveMode, indexRateLimits, rateLimitKey } from '@deepseek-ai/dsh-command-continue/rules'
import type { RateLimitOffer, RateLimitSettings } from '@deepseek-ai/dsh-command-continue/types'
import type { RateLimitResumeInjected } from './rate-limit-resume.ts'
import css from './RateLimitResume.module.css'

type Props = Pick<PropsRuntime<'conversation.chat.rate-limit'>, 'seq' | 'useAccess' | 'useRemoteAccess'>
  & PropsLocale<'chat'> & InjectFace<RateLimitResumeInjected>
type Scope = 'once' | 'model' | 'provider'

function remembered(settings: RateLimitSettings | undefined, offer: RateLimitOffer): Scope | 'off' {
  if (settings === undefined) return 'once'
  if (!settings.autoResumeEnabled) return 'off'
  const index = indexRateLimits(settings)
  const mode = effectiveMode(index, offer)
  if (mode === 'off') return 'off'
  if (mode === 'ask') return 'once'
  return index.has(rateLimitKey(offer)) ? 'model' : 'provider'
}

function changeScope(settings: RateLimitSettings, { provider, model }: RateLimitOffer, next: Scope | 'forget'): RateLimitSettings {
  const target = { provider, model }
  if (next === 'model') return changeRateLimits(settings, [target], 'auto')
  if (next === 'provider') {
    const inherited = changeRateLimits(settings, [target], 'inherit')
    return changeRateLimits(inherited, [{ provider }], 'auto')
  }
  const index = indexRateLimits(settings)
  if (next === 'forget' && !index.has(rateLimitKey(target))) return changeRateLimits(settings, [{ provider }], 'inherit')
  // 取消模型记忆不能重新继承自动授权；仅本次也不能因继承关闭而取消当前预约。
  const parent = effectiveMode(index, { provider })
  const ask = parent === 'auto' || (next === 'once' && parent === 'off')
  return changeRateLimits(settings, [target], ask ? 'ask' : 'inherit')
}

function useWrite() {
  const [status, setStatus] = useState<'idle' | 'pending' | 'failed'>('idle')
  const write = useCallback(async (save: () => Promise<boolean>) => {
    if (status === 'pending') return
    setStatus('pending')
    try {
      const accepted = await save()
      setStatus(accepted ? 'idle' : 'failed')
    } catch {
      setStatus('failed')
    }
  }, [status])
  return { status, write }
}

function ResumeCard({ offer, useLocale, useResumeSettings, useRemoteAccess, setEnabled, saveRules, t }: {
  offer: RateLimitOffer
} & Pick<Props, 'useLocale' | 'useResumeSettings' | 'useRemoteAccess' | 'setEnabled' | 'saveRules' | 't'>) {
  const locale = useLocale(snapshot => snapshot.active)
  const settings = useResumeSettings(snapshot => snapshot)
  const canWrite = useRemoteAccess('settings/mutate')
  const { status: toggleStatus, write: toggle } = useWrite()
  const { status: preferenceStatus, write: save } = useWrite()
  const group = useId()
  const scopeRow = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const row = scopeRow.current
    if (preferenceStatus !== 'failed' || !row?.contains(document.activeElement)) return
    row.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus({ preventScroll: true })
  }, [preferenceStatus])
  const reset = new Date(offer.resetAt)
  const localTime = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'long' }).format(reset)
  const editable = canWrite && settings.status === 'ready' && settings.writable
    && settings.value !== undefined && settings.revision !== undefined
  const scope = remembered(settings.value, offer)
  const toggling = toggleStatus === 'pending'
  const saving = preferenceStatus === 'pending'
  const options = [
    { value: 'once', label: t('message.rateLimit.once') },
    { value: 'model', label: t('message.rateLimit.model') },
    { value: 'provider', label: t('message.rateLimit.provider') },
  ] as const
  const onToggle = useCallback((next: boolean) => {
    void toggle(() => setEnabled(offer.id, next))
  }, [toggle, setEnabled, offer.id])
  const remember = useCallback((next: Scope | 'forget') => {
    const { value } = settings
    if (value !== undefined) void save(() => saveRules(settings, changeScope(value, offer, next)))
  }, [save, saveRules, settings, offer])
  const forget = useCallback(() => { remember('forget') }, [remember])
  if (scope === 'off') return null
  return (
    <div className={css.card} data-rate-limit-resume role="group"
      aria-label={t('message.rateLimit.route', { provider: offer.provider, model: offer.model })}>
      <div className={css.summary}>
        <div className={css.schedule}>
          <span className={css.tile} aria-hidden="true"><IconClockOutlineRegular size={18} /></span>
          <div className={css.details}>
            <div className={css.deadline}>
              <span>{t('message.rateLimit.time')}</span>
              <time dateTime={reset.toISOString()}>{localTime}</time>
            </div>
            <span className={css.route} aria-hidden="true">
              <bdi>{offer.provider}</bdi> / <bdi>{offer.model}</bdi>
            </span>
          </div>
        </div>
        <div className={css.action} aria-busy={toggling} aria-disabled={toggling || undefined}>
          <Checkbox className={css.toggle} label={t('message.rateLimit.enable')} checked={offer.enabled} onChange={onToggle} />
        </div>
      </div>
      {toggleStatus === 'failed' && <div role="alert" className={css.error}>{t('message.rateLimit.toggleFailed')}</div>}
      {editable && offer.enabled && (
        <div ref={scopeRow} className={css.settings} aria-busy={saving} aria-disabled={saving || undefined}>
          <span>{t('message.rateLimit.remember')}</span>
          <SegmentedControl<Scope> id={group} kind="radio" className={css.scope} label={t('message.rateLimit.remember')}
            options={options} value={scope} onChange={remember} />
        </div>
      )}
      {editable && !offer.enabled && scope !== 'once' && (
        <div className={css.settings} aria-busy={saving}>
          <span>{t('message.rateLimit.next')}</span>
          <Button size="sm" disabled={saving} onClick={forget}>
            {t(scope === 'provider' ? 'message.rateLimit.forgetProvider' : 'message.rateLimit.forgetModel')}
          </Button>
        </div>
      )}
      {preferenceStatus === 'failed' && <div role="alert" className={css.error}>{t('message.rateLimit.saveFailed')}</div>}
    </div>
  )
}

function CurrentOffer({ useOffer, seq, ...props }: Omit<Props, 'useAccess'>) {
  const offer = useOffer(snapshot => snapshot?.seq === seq ? snapshot : null)
  if (offer === null) return null
  return <ResumeCard key={offer.id} offer={offer} {...props} />
}

/**
 * 只有能查看并更改当前授权的客户端才订阅恢复状态。
 * @param props - 失败事件序号、会话权限和注入的偏好与授权操作。
 * @returns 当前错误对应的恢复卡片；权限不足、没有匹配的授权或设置关闭时不显示。
 */
export function RateLimitResume({ useAccess, ...props }: Props) {
  const canFollow = useAccess('rateLimitResume/follow')
  const canSet = useAccess('rateLimitResume/setEnabled')
  if (!canFollow || !canSet) return null
  return <CurrentOffer {...props} />
}
