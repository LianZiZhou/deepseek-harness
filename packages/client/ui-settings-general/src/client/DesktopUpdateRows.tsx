/** 热更新和核心更新的设置行：版本、进度、当前可用的操作，以及各自的自动处理方式。 */
import { useCallback, useId, type ReactElement } from 'react'
import { Button, IconLoadingOutlineRegular, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  DesktopUpdateItem, DesktopUpdateKind, DesktopUpdatePolicy, DesktopUpdatePreferences, DesktopUpdatePresentation, DesktopUpdateView,
} from '../types.ts'
import type { DesktopUpdateSource } from './desktop-update-source.ts'
import { failureText, waitingText, type SettingsTranslate } from './update-copy.ts'
import rows from './DesktopChannelRow.module.css'
import css from './DesktopUpdateRows.module.css'

/** 桌面壳持有版本、下载和偏好；设置行只发起用户选择的操作。 */
export interface DesktopUpdateRowsInjected {
  hooks: { desktopUpdate: DesktopUpdateSource['store'] }
  checkUpdates: (kind: DesktopUpdateKind) => void
  openUpdate: (kind: DesktopUpdateKind) => void
  setUpdatePreferences: (patch: Partial<DesktopUpdatePreferences>) => void
}

/** 更新设置行的完整属性。 */
export type DesktopUpdateRowProps =
  PropsRuntime<'settings.general.group.updates.item'> & PropsLocale<'settings'> & InjectFace<DesktopUpdateRowsInjected>

const POLICY_KEYS = { runtime: 'runtimePolicy', core: 'corePolicy' } as const satisfies Record<DesktopUpdateKind, keyof DesktopUpdatePreferences>

/** 按钮执行的操作；`check` 同时检查两类更新，其余操作推进这一类更新。 */
type TrackAction = 'check' | 'download' | 'progress' | 'apply' | 'retry' | 'details'

const PHASE_ACTIONS: Readonly<Record<DesktopUpdateItem['phase'], TrackAction>> = {
  idle: 'check',
  checking: 'check',
  available: 'download',
  downloading: 'progress',
  verifying: 'progress',
  ready: 'apply',
  waiting: 'apply',
  installing: 'apply',
  error: 'retry',
}

const BUSY_PHASES: ReadonlySet<DesktopUpdateItem['phase']> = new Set(['checking', 'verifying', 'installing'])

function actionLabel(action: TrackAction, kind: DesktopUpdateKind, t: SettingsTranslate): string {
  if (action === 'details') return t('desktop.channel.details')
  // 安装核心更新会重启应用，按钮直接说明结果。
  if (action === 'apply' && kind === 'core') return t('desktop.update.ready')
  return t(`desktop.update.action.${action}`)
}

function statusText(item: DesktopUpdateItem, presentation: DesktopUpdatePresentation, t: SettingsTranslate): string {
  const version = item.version ?? t('desktop.update.unnamedVersion')
  switch (item.phase) {
    case 'idle': return t('desktop.update.status.idle')
    case 'checking': return t('desktop.update.checking')
    case 'available': return t('desktop.update.status.available', { version })
    case 'downloading': return t('desktop.update.status.downloading', { version, percent: item.percent ?? 0 })
    case 'verifying': return t('desktop.update.status.verifying', { version })
    case 'ready': return t('desktop.update.status.ready', { version })
    case 'waiting': return `${t('desktop.update.status.ready', { version })} · ${waitingText(presentation, t)}`
    case 'installing': return t('desktop.update.installing')
    case 'error': return failureText(item.failure, t)
  }
}

function PreferenceSwitch({ title, description, checked, disabled = false, busy, failure, onChange }: {
  readonly title: string
  readonly description: string
  readonly checked: boolean
  readonly disabled?: boolean
  readonly busy: boolean
  readonly failure: string | undefined
  readonly onChange: (next: boolean) => void
}): ReactElement {
  const hint = useId()
  return <div className={css.option}>
    <div className={css.optionText}>
      <div className={rows.title}>{title}</div>
      <div id={hint} className={rows.description}>{description}</div>
      {failure !== undefined && <div role="alert" className={css.error}>{failure}</div>}
    </div>
    <Switch checked={checked} disabled={disabled} busy={busy} label={title} describedBy={hint} onChange={onChange} />
  </div>
}

/** 自动应用依赖自动下载，因此两个开关共同组成一个策略。 */
function PolicySwitches({ kind, policy, view, setUpdatePreferences, t }: {
  readonly kind: DesktopUpdateKind
  readonly policy: DesktopUpdatePolicy
  readonly view: DesktopUpdateView
  readonly setUpdatePreferences: DesktopUpdateRowsInjected['setUpdatePreferences']
  readonly t: SettingsTranslate
}): ReactElement {
  const key = POLICY_KEYS[kind]
  const toggleDownload = useCallback((next: boolean) => { setUpdatePreferences({ [key]: next ? 'download' : 'manual' }) }, [key, setUpdatePreferences])
  const toggleApply = useCallback((next: boolean) => { setUpdatePreferences({ [key]: next ? 'automatic' : 'download' }) }, [key, setUpdatePreferences])
  const busy = view.saving === 'saving'
  const failure = view.saving === 'failed' && view.savingKeys?.includes(key) === true ? t('desktop.update.saveFailed') : undefined
  return <div className={css.options}>
    <PreferenceSwitch title={t('desktop.update.autoDownload')} description={t('desktop.update.autoDownloadHint')}
      checked={policy !== 'manual'} busy={busy} failure={failure} onChange={toggleDownload} />
    <PreferenceSwitch title={t(`desktop.update.${kind}Auto`)} description={t(`desktop.update.${kind}AutoHint`)}
      checked={policy === 'automatic'} disabled={policy === 'manual'} busy={busy} failure={undefined} onChange={toggleApply} />
  </div>
}

function UpdateTrack({ kind, item, presentation, view, checkUpdates, openUpdate, setUpdatePreferences, t }: {
  readonly kind: DesktopUpdateKind
  readonly item: DesktopUpdateItem
  readonly presentation: DesktopUpdatePresentation
  readonly view: DesktopUpdateView
  readonly t: SettingsTranslate
} & Omit<DesktopUpdateRowsInjected, 'hooks'>): ReactElement {
  const titleId = useId()
  const statusId = useId()
  const { preferences, configurationError } = presentation
  const paused = configurationError !== undefined
  const action = paused ? 'details' : PHASE_ACTIONS[item.phase]
  const working = !paused && BUSY_PHASES.has(item.phase)
  // 用 aria-disabled 而不是 disabled，状态变化时按钮不会失去焦点。
  const disabled = working || view.opening !== undefined
  const act = useCallback(() => {
    if (disabled) return
    if (action === 'check') checkUpdates(kind)
    else openUpdate(kind)
  }, [action, disabled, kind, checkUpdates, openUpdate])
  const failed = !paused && item.phase === 'error'
  return <div className={css.track} role="group" aria-labelledby={titleId}>
    <div className={css.head}>
      <div className={rows.rowText}>
        <div id={titleId} className={rows.title}>{t(`desktop.update.${kind}`)}</div>
        <div className={rows.description}>{t(`desktop.update.${kind}Description`)}</div>
        <div id={statusId} className={css.status}>
          {t('desktop.update.installed', { version: item.current })}
          <span aria-hidden="true"> · </span>
          <span {...failed ? { role: 'alert', className: css.error } : {}}>
            {paused ? t('desktop.update.status.paused') : statusText(item, presentation, t)}
          </span>
        </div>
        {view.failed && view.failedAction === kind && <div role="alert" className={css.error}>{t('desktop.update.actionFailed')}</div>}
      </div>
      <Button variant="outline" className={css.action} aria-describedby={statusId}
        aria-disabled={disabled} onClick={act}
        {...working ? { icon: <IconLoadingOutlineRegular className={rows.spinner} size={14} /> } : {}}>
        {actionLabel(action, kind, t)}
      </Button>
    </div>
    {preferences !== undefined && <PolicySwitches kind={kind} policy={preferences[POLICY_KEYS[kind]]} view={view}
      setUpdatePreferences={setUpdatePreferences} t={t} />}
  </div>
}

/**
 * @param props - 桌面更新状态、操作和当前语言。
 * @returns 热更新的版本、操作和自动处理方式；当前发行版不支持热更新时不显示。
 */
export function HotUpdateRow({ useDesktopUpdate, ...actions }: DesktopUpdateRowProps): ReactElement | null {
  const view = useDesktopUpdate(value => value)
  const { presentation } = view
  if (presentation?.runtime === undefined) return null
  return <UpdateTrack kind="runtime" item={presentation.runtime} presentation={presentation} view={view} {...actions} />
}

/**
 * @param props - 桌面更新状态、操作和当前语言。
 * @returns 桌面应用本身的版本、操作和自动处理方式；收到桌面壳状态前不显示。
 */
export function CoreUpdateRow({ useDesktopUpdate, ...actions }: DesktopUpdateRowProps): ReactElement | null {
  const view = useDesktopUpdate(value => value)
  const { presentation } = view
  if (presentation === undefined) return null
  return <UpdateTrack kind="core" item={presentation.core} presentation={presentation} view={view} {...actions} />
}

/**
 * @param props - 桌面更新状态、偏好保存操作和当前语言。
 * @returns 输入框下方更新提示的开关；没有更新偏好时不显示。
 */
export function ComposerHintRow({ useDesktopUpdate, setUpdatePreferences, t }: DesktopUpdateRowProps): ReactElement | null {
  const view = useDesktopUpdate(value => value)
  const hint = useId()
  const toggle = useCallback((next: boolean) => { setUpdatePreferences({ composerHint: next }) }, [setUpdatePreferences])
  const preferences = view.presentation?.preferences
  if (preferences === undefined) return null
  const failed = view.saving === 'failed' && view.savingKeys?.includes('composerHint') === true
  return <div className={rows.row}>
    <div className={rows.rowText}>
      <div className={rows.title}>{t('desktop.update.composerHint')}</div>
      <div id={hint} className={rows.description}>{t('desktop.update.composerHintDescription')}</div>
      {failed && <div role="alert" className={css.error}>{t('desktop.update.saveFailed')}</div>}
    </div>
    <Switch checked={preferences.composerHint} busy={view.saving === 'saving'} label={t('desktop.update.composerHint')}
      describedBy={hint} onChange={toggle} />
  </div>
}
