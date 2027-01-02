/** 数据同步区块：默认开关和冲突策略，以及共享目录中的数据库和与它们同步的 DSH 目录。 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  Button, IconChevronDownOutlineRegular, SegmentedControl, SettingsSwitchField, StateDot, Tag, type SettingsFieldState,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SyncConflictPolicy } from '@deepseek-ai/dsh-context-mode/types'
import { abbreviateHomePath } from '@deepseek-ai/dsh-util-workspace-path'
import { RefreshButton } from './ContextModeStatus.tsx'
import type { NS } from './locales.ts'
import type { ContextModeFormInjected } from './settings-form.ts'
import { DatabaseRow } from './SyncDatabaseRow.tsx'
import { DirectoryRow } from './SyncDirectoryRow.tsx'
import { groupDirectories, type ContextModeSyncInjected, type SyncFocus, type SyncFormState, type SyncView } from './sync.ts'
import css from './ContextMode.module.css'
import sync from './Sync.module.css'

type Translate = PropsLocale<typeof NS>['t']

/** The sync section's reading, form drafts, and Host operations. */
export interface SyncSectionProps extends Omit<ContextModeSyncInjected, 'hooks'> {
  readonly view: SyncView
  /** 对话中的提示指向的目录。 */
  readonly focus: SyncFocus | undefined
  /** 上方的区块已经读完，页面高度不再因它们变化，可以滚动到这个区块。 */
  readonly settled: boolean
  readonly form: SyncFormState
  /** 设置当前不能修改。 */
  readonly disabled: boolean
  readonly edit: ContextModeFormInjected['edit']
  readonly resetField: ContextModeFormInjected['resetField']
  readonly t: Translate
}

/** 冲突由谁处理。与开关字段一样只改草稿，保存后生效。 */
function PolicyField({ state, disabled, edit, resetField, t }: Pick<SyncSectionProps, 'disabled' | 'edit' | 'resetField' | 't'> & {
  readonly state: SettingsFieldState
}) {
  const id = useId()
  const value: SyncConflictPolicy = state.text === 'agent' ? 'agent' : 'ask'
  const onChange = useCallback((next: SyncConflictPolicy) => { edit('syncConflicts', next) }, [edit])
  const onReset = useCallback(() => { resetField('syncConflicts') }, [resetField])
  return (
    <div className={sync.policy}>
      <div className={sync.policyHead}>
        <span className={sync.policyLabel}>{t('syncPolicy')}</span>
        {state.overridden && <Tag tone="neutral">{t('overridden')}</Tag>}
        {state.overridden && <button type="button" className={sync.reset} disabled={disabled} onClick={onReset}>{t('reset')}</button>}
        <SegmentedControl<SyncConflictPolicy> id={id} kind="radio" label={t('syncPolicy')} value={value} disabled={disabled} onChange={onChange}
          options={[{ value: 'ask', label: t('syncPolicyAsk') }, { value: 'agent', label: t('syncPolicyAgent') }]} />
      </div>
      <p className={sync.hint}>{t(value === 'agent' ? 'syncPolicyAgentHint' : 'syncPolicyAskHint')}</p>
    </div>
  )
}

/**
 * 渲染数据同步区块。读数失败时保留之前的列表；目录开关只改草稿，立即同步、处理冲突和删除直接请求 Host。
 * @param props - 共享目录的读数、表单草稿和 Host 操作。
 * @returns 区块。
 */
export function SyncSection(props: SyncSectionProps) {
  const { view, focus, settled, form, disabled, edit, resetField, t, refreshSync, syncFocused, deleteShared, ...operations } = props
  const id = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const [open, setOpen] = useState<string | undefined>(undefined)
  const [unfolded, setUnfolded] = useState<boolean | undefined>(undefined)
  const read = useCallback(() => { void refreshSync() }, [refreshSync])
  const { saved } = form
  // 保存不会重挂远程服务时，Host 的同步状态只能靠重新读取更新。
  const applied = saved && JSON.stringify([saved.enabledByDefault, saved.projectOverrides, saved.syncByDefault, saved.syncOverrides])
  const known = useRef(applied)
  useEffect(read, [read])
  useEffect(() => {
    const before = known.current
    known.current = applied
    if (before !== undefined && before !== applied) read()
  }, [applied, read])
  const arriving = focus?.pending === true && settled && view.phase !== 'loading'
  // 读不到列表时没有目录行可以定位，改为停在区块标题。
  const headed = arriving && view.phase === 'failed'
  useEffect(() => {
    const node = heading.current
    if (!headed || node === null) return
    if (typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'start' })
    node.focus({ preventScroll: true })
    syncFocused()
  }, [headed, syncFocused])
  const onDefault = useCallback((text: string) => { edit('syncByDefault', text) }, [edit])
  const onResetDefault = useCallback(() => { resetField('syncByDefault') }, [resetField])
  const ready = view.phase === 'ready' ? view : undefined
  const overview = ready?.overview
  const { groups, unmatched } = useMemo(() => {
    if (overview === undefined) return { groups: [], unmatched: [] }
    const grouped = groupDirectories(overview, focus)
    // 有 DSH 目录的数据库排在前面，其余保持 Host 给出的顺序：最近改动的在前。
    const matched = grouped.groups.filter(group => group.directories.length > 0)
    return { groups: [...matched, ...grouped.groups.filter(group => group.directories.length === 0)], unmatched: grouped.unmatched }
  }, [overview, focus])
  const showLoose = unfolded ?? (groups.length === 0 || unmatched.some(row => row.directory === focus?.directory))
  const onFold = useCallback(() => { setUnfolded(!showLoose) }, [showLoose])
  const home = ready?.home
  const sharedDir = overview?.sharedDir ?? '~/.context-mode'
  const path = abbreviateHomePath(sharedDir, home)
  const shared = { ...operations, home, form, disabled, edit, t, reveal: arriving ? focus.directory : undefined, onReveal: syncFocused }
  return (
    <section className={css.section} aria-label={t('syncTitle')}>
      <div className={css.head}>
        <h4 ref={heading} tabIndex={-1} className={`${css.title} ${sync.anchor}`}>{t('syncTitle')}</h4>
        {ready?.stale === true && <p className={css.failure} role="status">{t('syncRefreshFailed')}</p>}
        <div className={css.controls}>{ready !== undefined && <RefreshButton refresh={refreshSync} t={t} />}</div>
      </div>
      <div className={css.card}>
        <SettingsSwitchField id={`${id}-default`} label={t('syncByDefault')} hint={t('syncDefaultHint', { path })} text={form.syncByDefault.text}
          overridden={form.syncByDefault.overridden} overriddenLabel={t('overridden')} resetLabel={t('reset')} disabled={disabled}
          onEdit={onDefault} onReset={onResetDefault} />
        <PolicyField state={form.syncConflicts} disabled={disabled} edit={edit} resetField={resetField} t={t} />
      </div>
      <div className={sync.listHead}>
        <h5 className={sync.listTitle}>
          {t('syncDatabases')}{groups.length > 0 && <span className={css.count}>{groups.length}</span>}
        </h5>
        <p className={sync.hint}>{t('syncDatabasesHint', { path })}</p>
      </div>
      <div className={css.card}>
        {groups.length > 0
          ? (
            <ul className={css.rows}>
              {groups.map(group => (
                <DatabaseRow key={group.database.key} group={group} open={group.database.key === open} sharedDir={sharedDir}
                  select={setOpen} deleteShared={deleteShared} {...shared} />
              ))}
            </ul>
          )
          : (
            <div className={css.blank}>
              {view.phase === 'loading' && <span role="status" aria-label={t('loading')}><StateDot state="ongoing" /></span>}
              {view.phase === 'failed' && <p className={css.failure} role="status">{t('syncLoadFailed')}</p>}
              {view.phase === 'failed' && <Button size="sm" variant="outline" onClick={read}>{t('retry')}</Button>}
              {overview !== undefined && <p className={css.muted}>{overview.detected ? t('syncNoDatabases') : t('syncNotDetected', { path })}</p>}
            </div>
          )}
        {unmatched.length > 0 && (
          <button type="button" className={css.fold} aria-expanded={showLoose} onClick={onFold}>
            {t('syncLoose')}<span className={css.count}>{unmatched.length}</span>
            <IconChevronDownOutlineRegular className={css.chevron} size={14} aria-hidden="true" />
          </button>
        )}
        {showLoose && unmatched.length > 0 && (
          <ul className={sync.loose}>{unmatched.map(row => <DirectoryRow key={row.directory} row={row} {...shared} />)}</ul>
        )}
      </div>
    </section>
  )
}
