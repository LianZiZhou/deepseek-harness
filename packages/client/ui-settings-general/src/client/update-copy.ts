/** 侧栏和设置页共用的更新文案，由阶段、失败分类和等待原因决定。 */
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  DesktopUpdateActivity, DesktopUpdateFailureKind, DesktopUpdateItem, DesktopUpdateKind, DesktopUpdatePreferences,
  DesktopUpdatePresentation,
} from '../types.ts'

/** `settings` 命名空间的文案函数。 */
export type SettingsTranslate = PropsLocale<'settings'>['t']

/**
 * 用 24 小时制写出夜间时段的边界。
 * @param hour - 0 到 23 的整点。
 * @returns 补足两位的时间，如 `02:00`。
 */
export function formatHour(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`
}

/**
 * 每种失败分类对应一条可操作的说明，不显示更新程序的原始诊断信息。
 * @param failure - 桌面壳上报的失败分类；缺少时按安装失败处理。
 * @param t - 当前语言的文案。
 * @returns 说明原因和处理方法的文字。
 */
export function failureText(failure: DesktopUpdateFailureKind | undefined, t: SettingsTranslate): string {
  const failures: Readonly<Record<DesktopUpdateFailureKind, string>> = {
    configuration: t('desktop.update.configurationFailed'),
    check: t('desktop.update.checkFailed'),
    'check-network': t('desktop.update.checkNetworkFailed'),
    download: t('desktop.update.downloadFailed'),
    'download-space': t('desktop.update.downloadSpaceFailed'),
    'download-permission': t('desktop.update.downloadPermissionFailed'),
    'download-busy': t('desktop.update.downloadBusyFailed'),
    'download-network': t('desktop.update.downloadNetworkFailed'),
    install: t('desktop.update.installFailed'),
    'install-network': t('desktop.update.installNetworkFailed'),
    'stop-failed': t('desktop.update.stopFailed'),
    'tasks-unavailable': t('desktop.update.tasksUnavailable'),
    'fullscreen-timeout': t('desktop.update.fullscreenTimeout'),
  }
  return failures[failure ?? 'install']
}

function counted(name: 'agents' | 'tasks', count: number, t: SettingsTranslate): string {
  return t(`desktop.update.activity.${name}.${count === 1 ? 'one' : 'other'}`, { count })
}

function runningWork({ agents, held, tasks, terminals }: DesktopUpdateActivity, t: SettingsTranslate): string[] {
  const work: string[] = []
  if (agents > 0) work.push(held > 0 ? t('desktop.update.activity.held', { held, count: agents }) : counted('agents', agents, t))
  if (tasks > 0) work.push(counted('tasks', tasks, t))
  if (terminals) work.push(t('desktop.update.activity.terminals'))
  return work
}

/** 没有工作在运行时，剩下的等待原因来自空闲条件本身。 */
function remainingCondition(preferences: DesktopUpdatePreferences | undefined, t: SettingsTranslate): string | undefined {
  if (preferences?.idle === 'away') return t('desktop.update.activity.away', { minutes: preferences.awayMinutes })
  if (preferences?.idle === 'night' && preferences.nightStartHour !== preferences.nightEndHour) {
    return t('desktop.update.activity.night', { start: formatHour(preferences.nightStartHour), end: formatHour(preferences.nightEndHour) })
  }
  return undefined
}

/**
 * 说明就绪的更新还在等什么：优先列出正在运行的工作，其次是空闲条件本身。
 * @param presentation - 含最近一次活动和空闲条件的更新状态。
 * @param t - 当前语言的文案。
 * @returns 正在等待的工作或条件；桌面壳没有给出原因时只说明在等待。
 */
export function waitingText(presentation: DesktopUpdatePresentation, t: SettingsTranslate): string {
  const { activity, preferences } = presentation
  const work = activity === undefined ? [] : runningWork(activity, t)
  const detail = work.length > 0 ? work.join(t('desktop.update.activity.separator')) : remainingCondition(preferences, t)
  return detail === undefined ? t('desktop.update.status.waitingIdle') : t('desktop.update.status.waiting', { detail })
}

/**
 * 在侧栏提示中区分两类更新。
 * @param kind - 更新类型。
 * @param item - 更新的进度。
 * @param t - 当前语言的文案。
 * @returns 更新类型和目标版本；还没有目标版本时只有类型。
 */
export function targetText(kind: DesktopUpdateKind, item: DesktopUpdateItem, t: SettingsTranslate): string {
  const label = t(`desktop.update.${kind}`)
  return item.version === undefined ? label : t('desktop.update.versionDetail', { label, version: item.version })
}
