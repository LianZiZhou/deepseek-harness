/** 输入框下方的更新提示：说明 `/restart` 将处理的更新，点击与输入该命令相同。 */
import { memo } from 'react'
import { IconRefreshOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { DesktopIdleCondition, DesktopUpdateItem, DesktopUpdatePreferences, DesktopUpdatePresentation } from '../types.ts'
import type { DesktopUpdateSource } from './desktop-update-source.ts'
import { selectDesktopUpdate, type SelectedDesktopUpdate } from './DesktopUpdateIndicator.tsx'
import { RESTART_COMMAND } from './restart-command.ts'
import { waitingText, type SettingsTranslate } from './update-copy.ts'
import css from './UpdateHint.module.css'

/** 桌面壳推送的更新状态，以及与 `/restart` 相同的操作。 */
export interface UpdateHintInjected {
  hooks: { desktopUpdate: DesktopUpdateSource['store'] }
  restart(): void
}

/** 提示只读取桌面更新状态，不使用会话数据。 */
export type UpdateHintProps = PropsLocale<'settings'> & InjectFace<UpdateHintInjected>

/** 有版本可以下载或应用的阶段；检查、安装和失败由侧栏说明。 */
const PENDING_PHASES = ['available', 'downloading', 'verifying', 'ready', 'waiting'] as const
type PendingPhase = typeof PENDING_PHASES[number]

function pendingPhase({ phase }: DesktopUpdateItem): PendingPhase | undefined {
  return PENDING_PHASES.find(pending => pending === phase)
}

/** 起止时间相同表示全天，此时只需等待任务结束。 */
function idleCondition(preferences: DesktopUpdatePreferences | undefined): DesktopIdleCondition {
  if (preferences === undefined) return 'quiet'
  const wholeDay = preferences.idle === 'night' && preferences.nightStartHour === preferences.nightEndHour
  return wholeDay ? 'quiet' : preferences.idle
}

/** 每个阶段在提示中的短句。 */
function stateTexts({ kind, item }: SelectedDesktopUpdate, t: SettingsTranslate): Readonly<Record<PendingPhase, string>> {
  return {
    available: t('desktop.hint.available'),
    downloading: t('desktop.hint.downloading', { percent: item.percent ?? 0 }),
    verifying: t('desktop.hint.verifying'),
    ready: t(`desktop.hint.ready.${kind}`),
    waiting: t('desktop.hint.waiting'),
  }
}

/** 每类更新的已安装版本和目标版本、等待的条件，以及 `/restart` 的作用。 */
function detailText(phase: PendingPhase, presentation: DesktopUpdatePresentation, t: SettingsTranslate): string {
  const lines: string[] = []
  for (const kind of ['runtime', 'core'] as const) {
    const item = presentation[kind]
    if (item?.version === undefined || pendingPhase(item) === undefined) continue
    lines.push(t('desktop.hint.version', { label: t(`desktop.update.${kind}`), current: item.current, version: item.version }))
  }
  if (phase === 'waiting') {
    lines.push(
      t('desktop.hint.idle', { condition: t(`desktop.idle.${idleCondition(presentation.preferences)}`) }),
      waitingText(presentation, t),
    )
  }
  lines.push(t(phase === 'ready' || phase === 'waiting' ? 'desktop.hint.action.apply' : 'desktop.hint.action.download'))
  return lines.join('\n')
}

/**
 * 一行显示 `/restart` 将处理的更新；浏览器、没有更新、关闭提示或后台自动下载时不显示。
 * 侧栏按同一顺序选择更新，因此两处总是说明同一类更新。
 * @param props - 桌面更新状态、重启操作和当前语言。
 * @returns 与用量统计相同外观的按钮，悬停时说明版本和等待条件。
 */
export const UpdateHint = memo(function UpdateHint({ useDesktopUpdate, restart, t }: UpdateHintProps) {
  const { presentation, opening } = useDesktopUpdate(value => value)
  if (presentation === undefined || presentation.configurationError !== undefined) return null
  if (presentation.preferences?.composerHint === false) return null
  const target = selectDesktopUpdate(presentation)
  const phase = target && pendingPhase(target.item)
  if (target === undefined || phase === undefined) return null
  const state = stateTexts(target, t)[phase]
  const command = `/${RESTART_COMMAND}`
  const detail = detailText(phase, presentation, t)
  return (
    <span className={css.anchor}>
      <Tooltip label={detail} side="top" portal delayMs={200}>
        <button
          type="button"
          className={css.pill}
          aria-label={`${state} · ${command}`}
          aria-description={detail}
          aria-disabled={opening !== undefined}
          onClick={restart}
        >
          <IconRefreshOutlineRegular />
          <span className={css.state}>{state}</span>
          <span className={css.sep} aria-hidden>·</span>
          <span className={css.command}>{command}</span>
        </button>
      </Tooltip>
    </span>
  )
})
