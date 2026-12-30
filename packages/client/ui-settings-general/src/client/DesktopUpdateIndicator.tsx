/** Optional Electron status presentation; the native shell owns actions and Web owns visible copy. */
import { IconDownloadOutlineRegular, IconLoadingOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import css from './DesktopUpdateIndicator.module.css'
import type { DesktopUpdateItem, DesktopUpdateKind, DesktopUpdatePresentation, DesktopUpdateView } from '../types.ts'
import type { SettingsRootInjected } from './shell-contract.ts'
import { failureText, targetText, waitingText, type SettingsTranslate } from './update-copy.ts'

const BUSY_PHASES: ReadonlySet<DesktopUpdateItem['phase']> = new Set([
  'checking', 'downloading', 'verifying', 'installing',
])

/** 侧栏显示的一类更新。 */
export interface SelectedDesktopUpdate {
  readonly kind: DesktopUpdateKind
  readonly item: DesktopUpdateItem
}

/** 从最需要处理到最不需要处理；同一阶段先显示列在前面的更新。 */
const PRIORITY: readonly { readonly phases: readonly DesktopUpdateItem['phase'][]; readonly kinds: readonly DesktopUpdateKind[] }[] = [
  { phases: ['installing'], kinds: ['core', 'runtime'] },
  { phases: ['ready', 'waiting'], kinds: ['core', 'runtime'] },
  { phases: ['downloading', 'verifying'], kinds: ['runtime', 'core'] },
  { phases: ['available'], kinds: ['runtime', 'core'] },
  { phases: ['error'], kinds: ['runtime', 'core'] },
  { phases: ['checking'], kinds: ['runtime', 'core'] },
]

/** 自动下载在后台进行，不占用侧栏。 */
function inBackground(kind: DesktopUpdateKind, item: DesktopUpdateItem, { preferences }: DesktopUpdatePresentation): boolean {
  if (item.phase !== 'downloading' && item.phase !== 'verifying') return false
  const policy = preferences?.[`${kind}Policy`]
  return policy === 'download' || policy === 'automatic'
}

/**
 * 两类更新共用侧栏的一个位置，每次只显示最需要处理的一类。
 * @param presentation - 桌面壳推送的更新状态。
 * @returns 要显示的更新；没有更新或只有后台下载时为空。
 */
export function selectDesktopUpdate(presentation: DesktopUpdatePresentation): SelectedDesktopUpdate | undefined {
  for (const { phases, kinds } of PRIORITY) {
    for (const kind of kinds) {
      const item = presentation[kind]
      if (item !== undefined && phases.includes(item.phase) && !inBackground(kind, item, presentation)) return { kind, item }
    }
  }
  return undefined
}

/**
 * 安装期间 Host 会按预期断开，此时更新状态优先于连接状态。
 * @param presentation - 桌面壳推送的更新状态。
 * @returns 是否有一类更新正在安装。
 */
export function isInstalling(presentation: DesktopUpdatePresentation | undefined): boolean {
  return presentation?.runtime?.phase === 'installing' || presentation?.core.phase === 'installing'
}

/** 侧栏控件需要的全部内容；`kind` 是点击时推进的更新。 */
interface UpdateCopy {
  readonly kind: DesktopUpdateKind
  readonly label: string
  readonly detail: string
  readonly phase: DesktopUpdateItem['phase']
}

function updateLabel({ kind, item }: SelectedDesktopUpdate, t: SettingsTranslate): string {
  const labels: Readonly<Record<DesktopUpdateItem['phase'], string>> = {
    idle: '',
    checking: t('desktop.update.checking'),
    available: t(kind === 'runtime' ? 'desktop.update.runtimeAvailable' : 'desktop.update.available'),
    downloading: t('desktop.update.progress', { percent: item.percent ?? 0 }),
    verifying: t('desktop.update.verifying'),
    installing: t('desktop.update.installing'),
    ready: t(kind === 'runtime' ? 'desktop.update.action.apply' : 'desktop.update.ready'),
    waiting: t('desktop.update.waiting'),
    error: t('desktop.update.retry'),
  }
  return labels[item.phase]
}

/** 第一行是更新类型和版本，其余行说明标签没有表达的状态。 */
function updateDetail({ kind, item }: SelectedDesktopUpdate, presentation: DesktopUpdatePresentation, t: SettingsTranslate): string {
  const lines = [targetText(kind, item, t)]
  if (item.phase === 'downloading') lines.push(t('desktop.update.downloadDetail', { percent: item.percent ?? 0 }))
  if (item.phase === 'waiting') lines.push(waitingText(presentation, t), t('desktop.update.waitingHint'))
  if (item.phase === 'error') lines.push(failureText(item.failure, t))
  return lines.join('\n')
}

/** 配置错误和桥接失败没有可推进的更新，点击时由桌面壳说明原因。 */
function updateCopy({ presentation, failed, failedAction }: DesktopUpdateView, t: SettingsTranslate): UpdateCopy | undefined {
  const selected = presentation === undefined || presentation.configurationError !== undefined
    ? undefined
    : selectDesktopUpdate(presentation)
  if (failed) {
    const failedKind = failedAction === 'runtime' || failedAction === 'core' ? failedAction : selected?.kind
    const label = t('desktop.update.retry')
    return { kind: failedKind ?? 'core', label, detail: label, phase: 'error' }
  }
  if (presentation?.configurationError !== undefined) {
    return { kind: 'core', label: t('desktop.channel.unavailable'), phase: 'error',
      detail: t(`desktop.update.configuration.${presentation.configurationError}`) }
  }
  if (presentation === undefined || selected === undefined) return undefined
  return {
    kind: selected.kind, label: updateLabel(selected, t), detail: updateDetail(selected, presentation, t), phase: selected.item.phase,
  }
}

/**
 * Render update status with connection-indicator geometry and brand-blue labels, including retries.
 * @param props - Connection priority, sidebar width, and localized bridge-failure copy.
 * @returns Desktop-only status beside the account button, or nothing in browsers.
 */
export function DesktopUpdateIndicator({ wide, hidden, t, view, onOpen }: {
  wide: boolean
  hidden: boolean
  t: SettingsTranslate
  view: DesktopUpdateView
  onOpen: (kind: DesktopUpdateKind) => void
}) {
  const copy = wide && !hidden ? updateCopy(view, t) : undefined
  if (copy === undefined) return null
  const error = copy.phase === 'error'
  const opening = view.opening !== undefined
  const busy = opening || BUSY_PHASES.has(copy.phase)
  const disabled = opening || (busy && copy.phase !== 'downloading')
  return <Tooltip label={copy.detail} side="top">
    <button type="button" className={css.indicator}
      aria-label={copy.label} aria-description={copy.detail === copy.label ? undefined : copy.detail}
      aria-disabled={disabled} onClick={() => { if (!disabled) onOpen(copy.kind) }}>
      <span className={css.icon} aria-hidden="true">
        {error ? <span className={css.errorDot} />
          : busy ? <IconLoadingOutlineRegular className={css.spinner} size={14} /> : <IconDownloadOutlineRegular size={14} />}
      </span>
      <span className={copy.phase === 'downloading' ? css.progress : undefined}>{copy.label}</span>
    </button>
  </Tooltip>
}

type BadgeProps = PropsRuntime<'sidebar.toggle.badge'> & PropsLocale<'settings'>
  & Pick<InjectFace<SettingsRootInjected>, 'useDesktopUpdate' | 'useConnectionState'>

/**
 * @param props - Framework-bound carrier and connection state.
 * @returns A non-interactive brand-blue notification on the sidebar expand button.
 */
export function DesktopUpdateBadge({ useDesktopUpdate, useConnectionState, t }: BadgeProps) {
  const view = useDesktopUpdate(value => value)
  const connection = useConnectionState(value => value)
  const reconnecting = connection === 'disconnected' || connection === 'connecting'
  const copy = reconnecting && !isInstalling(view.presentation) ? undefined : updateCopy(view, t)
  if (copy === undefined) return null
  return <Tooltip label={copy.detail} side="right">
    <span role="img" aria-label={copy.label} aria-description={copy.detail === copy.label ? undefined : copy.detail} className={css.badge} />
  </Tooltip>
}
