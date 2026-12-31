/** 限速错误的本次恢复开关与未来记忆范围。 */
import { useCallback, useId, useState } from 'react'
import { Button, Checkbox } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { RateLimitOffer, RateLimitRule } from '@deepseek-ai/dsh-command-continue/types'
import type { RateLimitResumeInjected } from './rate-limit-resume.ts'
import css from './RateLimitResume.module.css'

type Props = Pick<PropsRuntime<'conversation.chat.rate-limit'>, 'seq' | 'useAccess' | 'useRemoteAccess'>
  & PropsLocale<'chat'> & InjectFace<RateLimitResumeInjected>
type Scope = 'once' | 'model' | 'provider'

function remembered(rules: RateLimitRule[], { provider, model }: RateLimitOffer): Scope {
  if (rules.some(rule => rule.provider === provider && rule.model === undefined)) return 'provider'
  if (rules.some(rule => rule.provider === provider && rule.model === model)) return 'model'
  return 'once'
}

function changeScope(rules: RateLimitRule[], { provider, model }: RateLimitOffer, scope: Scope): RateLimitRule[] {
  // 撤销或缩小供应商授权时，同时去掉覆盖当前模型的旧规则，保留其他精确模型。
  const next = rules.filter(rule => rule.provider !== provider || (rule.model !== undefined && rule.model !== model))
  if (scope === 'model') next.push({ provider, model })
  if (scope === 'provider') next.push({ provider })
  return next
}

function useWrite() {
  const [status, setStatus] = useState<'idle' | 'pending' | 'failed'>('idle')
  const write = useCallback(async (save: () => Promise<boolean>) => {
    setStatus('pending')
    try {
      const accepted = await save()
      setStatus(accepted ? 'idle' : 'failed')
    } catch {
      setStatus('failed')
    }
  }, [])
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
  const reset = new Date(offer.resetAt)
  const localTime = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'long' }).format(reset)
  const rules = settings.value?.autoResume
  const editable = canWrite && settings.status === 'ready' && settings.writable && rules !== undefined
  const scope = rules && remembered(rules, offer)
  const saving = preferenceStatus === 'pending'
  const options = [
    { value: 'once', label: t('message.rateLimit.once') },
    { value: 'model', label: t('message.rateLimit.model') },
    { value: 'provider', label: t('message.rateLimit.provider') },
  ] as const
  const onToggle = useCallback((next: boolean) => {
    void toggle(() => setEnabled(offer.id, next))
  }, [toggle, setEnabled, offer.id])
  const remember = useCallback((next: Scope) => {
    if (rules !== undefined) void save(() => saveRules(rules, changeScope(rules, offer, next)))
  }, [save, saveRules, rules, offer])
  const forget = useCallback(() => { remember('once') }, [remember])
  return (
    <div className={css.card} data-rate-limit-resume>
      <Checkbox className={css.toggle} label={t('message.rateLimit.enable')} checked={offer.enabled}
        disabled={toggleStatus === 'pending'} onChange={onToggle} />
      <div className={css.details}>
        <span>{t('message.rateLimit.route', { provider: offer.provider, model: offer.model })}</span>
        <span>{t('message.rateLimit.time')} <time dateTime={reset.toISOString()}>{localTime}</time></span>
      </div>
      {toggleStatus === 'failed' && <div role="alert" className={css.error}>{t('message.rateLimit.toggleFailed')}</div>}
      {editable && offer.enabled && (
        <div className={css.scope} role="radiogroup" aria-labelledby={group} aria-busy={saving}>
          <span id={group}>{t('message.rateLimit.remember')}</span>
          {options.map(option => (
            <label className={css.choice} key={option.value}>
              <input type="radio" name={group} value={option.value} checked={scope === option.value}
                disabled={saving} onChange={() => { remember(option.value) }} />
              {option.label}
            </label>
          ))}
        </div>
      )}
      {editable && !offer.enabled && scope !== 'once' && (
        <Button size="sm" disabled={saving} onClick={forget}>
          {t(scope === 'provider' ? 'message.rateLimit.forgetProvider' : 'message.rateLimit.forgetModel')}
        </Button>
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
 * @returns 当前错误对应的恢复卡片；权限不足或没有匹配的授权时不显示。
 */
export function RateLimitResume({ useAccess, ...props }: Props) {
  const canFollow = useAccess('rateLimitResume/follow')
  const canSet = useAccess('rateLimitResume/setEnabled')
  if (!canFollow || !canSet) return null
  return <CurrentOffer {...props} />
}
