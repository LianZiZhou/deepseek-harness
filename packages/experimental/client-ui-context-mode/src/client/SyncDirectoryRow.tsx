/** 一个 DSH 目录在同步区块中的一行：同步状态、冲突、立即同步和同步开关。 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type AnimationEvent } from 'react'
import { Button, IconFolderCloseRegular, IconRefreshOutlineRegular, StateDot, Switch, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SyncDirectory } from '@deepseek-ai/dsh-context-mode/types'
import { abbreviateHomePath, pathPartsOf } from '@deepseek-ai/dsh-util-workspace-path'
import { ConflictDialog } from './ConflictDialog.tsx'
import type { ContextModeKey, NS } from './locales.ts'
import { overridesDraft, type ContextModeFormInjected } from './settings-form.ts'
import { directoryDraft, type ContextModeSyncInjected, type DirectoryDraft, type SyncFormState } from './sync.ts'
import css from './ContextMode.module.css'
import sync from './Sync.module.css'

type Translate = PropsLocale<typeof NS>['t']

/** 目录行共用的读数、表单草稿和 Host 操作。 */
export interface DirectoryRowShared extends Pick<ContextModeSyncInjected, 'syncNow' | 'readConflicts' | 'resolveConflicts'> {
  readonly home: string | undefined
  readonly form: SyncFormState
  /** 设置当前不能修改。 */
  readonly disabled: boolean
  readonly edit: ContextModeFormInjected['edit']
  readonly t: Translate
  /** 需要滚动到并闪烁提示的目录。 */
  readonly reveal: string | undefined
  /** 目录行已开始滚动和闪烁。 */
  readonly onReveal: () => void
}

/** 目录行的位置连续这么多帧不变，才算页面排版完成。 */
const STEADY_FRAMES = 4

/** 上一次同步失败的原因对应的说明。 */
const FAILURES: Readonly<Record<NonNullable<SyncDirectory['failure']>['reason'], ContextModeKey>> = {
  version: 'syncFailedVersion', busy: 'syncFailedBusy', unreadable: 'syncFailedUnreadable',
}

interface StateLine {
  readonly key: string
  readonly tone?: 'muted' | 'failure' | 'warn'
  readonly text: string
  readonly busy?: boolean
}

/** 按已保存的同步状态和表单草稿列出一个目录的状态说明。 */
function stateLines({ row, draft, running, failed, agent, time, t }: {
  readonly row: SyncDirectory
  readonly draft: DirectoryDraft
  readonly running: boolean
  /** 立即同步的请求被 Host 拒绝。 */
  readonly failed: boolean
  /** 已保存的冲突策略是交给 Agent。 */
  readonly agent: boolean
  readonly time: Intl.DateTimeFormat
  readonly t: Translate
}): readonly StateLine[] {
  const lines: StateLine[] = []
  if (running) {
    lines.push({ key: 'running', text: t('syncRunning'), busy: true })
  } else if (row.enabled) {
    if (failed) lines.push({ key: 'request', tone: 'failure', text: t('syncRequestFailed') })
    if (row.failure !== undefined) lines.push({ key: 'failure', tone: 'failure', text: t(FAILURES[row.failure.reason]) })
    else if (row.lastSyncAt === undefined) lines.push({ key: 'last', tone: 'muted', text: t('syncNever') })
    else lines.push({ key: 'last', text: t('syncLast', { time: time.format(row.lastSyncAt), received: row.received, sent: row.sent }) })
    if (row.conflicts > 0) lines.push({ key: 'conflicts', tone: 'warn', text: t(agent ? 'syncConflictAgent' : 'syncConflictCount', { count: row.conflicts }) })
  }
  // 开关因此不可用，所以无论是否已保存都说明原因。
  if (!draft.contextMode) lines.push({ key: 'needs', tone: 'muted', text: t('syncNeedsContextMode') })
  else if (!row.enabled && !draft.unsaved) lines.push({ key: 'off', tone: 'muted', text: t('syncOff') })
  if (draft.unsaved) lines.push({ key: 'draft', tone: 'muted', text: t(draft.contextMode && draft.sync ? 'syncStartsOnSave' : 'syncStopsOnSave') })
  return lines
}

/**
 * 渲染一个目录行。开关只改表单草稿；立即同步和处理冲突按已保存的设置执行，所以只在已保存为同步时出现。
 * @param props - 目录的同步状态、表单草稿和 Host 操作。
 * @returns 列表项。
 */
export function DirectoryRow(props: DirectoryRowShared & { readonly row: SyncDirectory }) {
  const { row, home, form, disabled, edit, syncNow, readConflicts, resolveConflicts, t, reveal, onReveal } = props
  const { directory } = row
  const id = useId()
  const [request, setRequest] = useState<'idle' | 'busy' | 'failed'>('idle')
  const [settling, setSettling] = useState(false)
  const item = useRef<HTMLLIElement>(null)
  const [flashing, setFlashing] = useState(false)
  const revealing = reveal === directory
  useEffect(() => {
    const node = item.current
    if (!revealing || node === null) return
    let last = Number.NaN
    let steady = 0
    let frame = 0
    // 平滑滚动的终点在开始时算定；刚打开的页面前几帧还会改变高度，等这一行的位置不再变化才开始。
    const settle = () => {
      const { top } = node.getBoundingClientRect()
      steady = top === last ? steady + 1 : 0
      last = top
      if (steady < STEADY_FRAMES) {
        frame = requestAnimationFrame(settle)
        return
      }
      const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      node.scrollIntoView({ block: 'center', behavior: reduceMotion ? 'auto' : 'smooth' })
      node.focus({ preventScroll: true })
      setFlashing(true)
      onReveal()
    }
    frame = requestAnimationFrame(settle)
    return () => { cancelAnimationFrame(frame) }
  }, [revealing, onReveal])
  const onFlashed = useCallback((event: AnimationEvent<HTMLLIElement>) => {
    if (event.target === event.currentTarget) setFlashing(false)
  }, [])
  const draft = directoryDraft(form, directory)
  const own = form.syncOverrides.find(item => item.directory === directory)?.enabled
  const { syncOverrides } = form
  const onSwitch = useCallback((enabled: boolean) => {
    edit('syncOverrides', overridesDraft(syncOverrides, directory, enabled))
  }, [edit, syncOverrides, directory])
  const onFollow = useCallback(() => {
    edit('syncOverrides', overridesDraft(syncOverrides, directory, undefined))
  }, [edit, syncOverrides, directory])
  const run = useCallback(async () => {
    setRequest('busy')
    try {
      await syncNow(directory)
      setRequest('idle')
    } catch (_refused) {
      // Host 没有开始合并；这一行保留上次的状态并说明请求失败。
      setRequest('failed')
    }
  }, [syncNow, directory])
  const onSync = useCallback(() => { void run() }, [run])
  const onSettle = useCallback(() => { setSettling(true) }, [])
  const onSettled = useCallback(() => { setSettling(false) }, [])
  const handOver = useCallback(() => { edit('syncConflicts', 'agent') }, [edit])
  const parts = pathPartsOf(abbreviateHomePath(directory, home))
  const running = request === 'busy' || row.running
  const saved = form.saved?.syncConflicts ?? 'ask'
  const drafted = form.syncConflicts.text === 'agent' ? 'agent' : 'ask'
  const policy = useMemo(() => ({ saved, draft: drafted } as const), [saved, drafted])
  const time = new Intl.DateTimeFormat(t('dateLocale'), { dateStyle: 'medium', timeStyle: 'short' })
  const lines = stateLines({ row, draft, running, failed: request === 'failed', agent: saved === 'agent', time, t })
  const on = draft.contextMode && draft.sync
  return (
    <li ref={item} tabIndex={-1} className={sync.directory} data-flash={flashing || undefined} onAnimationEnd={onFlashed}>
      <span className={sync.directoryIcon} aria-hidden="true"><IconFolderCloseRegular size={16} /></span>
      <div className={sync.directoryText}>
        <span className={css.nameLine}>
          <span className={css.name} title={directory}>{parts.name}</span>
          {own !== undefined && <Tag tone="neutral" className={css.tag}>{t('custom')}</Tag>}
        </span>
        {parts.directory !== '' && <span className={css.path}>{parts.directory}</span>}
        <div id={`${id}-state`} className={sync.states}>
          {lines.map(line => (
            <span key={line.key} className={sync.state} data-tone={line.tone} role={line.tone === 'failure' ? 'alert' : undefined}>
              {line.busy === true && <StateDot state="ongoing" />}
              {line.text}
            </span>
          ))}
        </div>
      </div>
      <div className={sync.directoryActions}>
        {row.enabled && row.conflicts > 0 && (
          <Button size="sm" variant="outline" disabled={running} onClick={onSettle}>{t('syncResolve')}</Button>
        )}
        {row.enabled && (
          <Button size="sm" variant="outline" disabled={running} aria-busy={running} onClick={onSync}
            icon={<IconRefreshOutlineRegular size={14} />}>
            {t('syncNow')}
          </Button>
        )}
        {own !== undefined && <button type="button" className={sync.reset} disabled={disabled} onClick={onFollow}>{t('inherit')}</button>}
        <Switch checked={on} label={t('syncSwitch', { name: parts.name })} disabled={disabled || !draft.contextMode}
          describedBy={`${id}-state`} onChange={onSwitch} />
      </div>
      {settling && (
        <ConflictDialog directory={directory} name={parts.name} policy={policy} disabled={disabled}
          readConflicts={readConflicts} resolveConflicts={resolveConflicts} handOver={handOver} onClose={onSettled} t={t} />
      )}
    </li>
  )
}
