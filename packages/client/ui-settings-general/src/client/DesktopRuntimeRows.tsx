/** 桌面热更新开关和手动操作共用侧栏的状态与原生入口。 */
import { useCallback, useId } from 'react'
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { DesktopUpdateSource } from './desktop-update-source.ts'
import css from './DesktopChannelRow.module.css'

/** 桌面壳持有策略和补丁，设置只发起用户选择的操作。 */
export interface DesktopRuntimeRowsInjected {
  hooks: { desktopUpdate: DesktopUpdateSource['store'] }
  setRuntimePolicy: DesktopUpdateSource['setRuntimePolicy']
  openDesktopUpdate(): void
}

/**
 * @param props - 桌面更新状态、操作和当前语言。
 * @returns 两个关联的开关和可用的手动操作；旧版桌面壳不显示这些行。
 */
export function DesktopRuntimeRows({ useDesktopUpdate, setRuntimePolicy, openDesktopUpdate, t }:
  PropsRuntime<'settings.general.group.updates.item'> & PropsLocale<'settings'> & InjectFace<DesktopRuntimeRowsInjected>) {
  const { presentation, runtimeSave, opening, failed } = useDesktopUpdate(value => value)
  const downloadHint = useId()
  const applyHint = useId()
  const actionHint = useId()
  const toggleDownload = useCallback((next: boolean) => { setRuntimePolicy(next ? 'download' : 'manual') }, [setRuntimePolicy])
  const toggleApply = useCallback((next: boolean) => { setRuntimePolicy(next ? 'automatic' : 'download') }, [setRuntimePolicy])
  if (presentation?.runtimePolicy === undefined) return null
  const policy = presentation.runtimePolicy
  const saving = runtimeSave === 'saving'
  const download = policy !== 'manual'
  const runtime = presentation.configurationError === undefined ? presentation.runtime : undefined
  const available = runtime === 'available'
  const waiting = runtime === 'waiting'
  const showAction = available || waiting || runtime === 'ready'
  const patch = t('desktop.runtime.patch')
  return <>
    <div className={css.row}>
      <div className={css.rowText}>
        <div className={css.title}>{t('desktop.runtime.autoDownload')}</div>
        <div id={downloadHint} className={css.description}>{t('desktop.runtime.downloadHint')}</div>
      </div>
      <Switch checked={download} disabled={saving} label={t('desktop.runtime.autoDownload')} describedBy={downloadHint}
        onChange={toggleDownload} />
    </div>
    <div className={css.row}>
      <div className={css.rowText}>
        <div className={css.title}>{t('desktop.runtime.autoApply')}</div>
        <div id={applyHint} className={css.description}>{t('desktop.runtime.applyHint')}</div>
        {runtimeSave === 'failed' && <div role="alert">{t('desktop.runtime.saveFailed')}</div>}
      </div>
      <Switch checked={policy === 'automatic'} disabled={saving || !download} label={t('desktop.runtime.autoApply')} describedBy={applyHint}
        onChange={toggleApply} />
    </div>
    {showAction && <div className={css.row}>
      <div className={css.rowText}>
        <div className={css.title}>{presentation.version === undefined ? patch
          : t('desktop.update.versionDetail', { label: patch, version: presentation.version })}</div>
        {waiting && <div id={actionHint} className={css.description}>{t('desktop.runtime.waitingHint')}</div>}
        {failed && <div role="alert">{t('desktop.update.retry')}</div>}
      </div>
      <Button variant="outline" disabled={opening || saving} aria-describedby={waiting ? actionHint : undefined} onClick={openDesktopUpdate}>
        {t(available ? 'desktop.runtime.download' : 'desktop.runtime.apply')}
      </Button>
    </div>}
  </>
}
