/** 一个目录里等待选择的冲突：比较两侧正文，逐个或全部选择保留哪一份，或者交给 Agent。 */
import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import {
  Button, DiffBlock, fileSizeText, Modal, SegmentedControl, StateDot, type DiffBlockLabels,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SyncConflict, SyncConflictPolicy, SyncConflictSide, SyncResolution } from '@deepseek-ai/dsh-context-mode/types'
import type { NS } from './locales.ts'
import { programName, type ContextModeSyncInjected } from './sync.ts'
import css from './ContextMode.module.css'
import sync from './Sync.module.css'

type Translate = PropsLocale<typeof NS>['t']
type Keep = SyncResolution['keep']
/** 一个冲突的选择；`later` 保留两侧正文，留到以后再选。 */
type Choice = Keep | 'later'

type Reading =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'ready'; readonly conflicts: readonly SyncConflict[] }

/** 已保存的冲突策略和表单中的草稿。 */
export interface ConflictPolicy {
  readonly saved: SyncConflictPolicy
  readonly draft: SyncConflictPolicy
}

/** 一个冲突：两侧的来源、正文差异和保留哪一侧。 */
function ConflictItem({ conflict, choice, disabled, choose, labels, time, t }: {
  readonly conflict: SyncConflict
  readonly choice: Choice
  readonly disabled: boolean
  readonly choose: (id: string, choice: Choice) => void
  readonly labels: DiffBlockLabels
  readonly time: Intl.DateTimeFormat
  readonly t: Translate
}) {
  const id = useId()
  // 共享目录的正文作为旧文本：减号行只在共享目录中，加号行只在 DSH 中。
  const diffs = useMemo(() => [{ path: conflict.label, oldText: conflict.shared.text, newText: conflict.dsh.text }], [conflict])
  const onChoice = useCallback((next: Choice) => { choose(conflict.id, next) }, [choose, conflict.id])
  const side = (value: SyncConflictSide): string => t(value.truncated ? 'conflictSideCut' : 'conflictSide', {
    size: fileSizeText(value.bytes), time: time.format(value.createdAt), program: programName(value.agent, t),
  })
  const cut = conflict.dsh.truncated || conflict.shared.truncated
  return (
    <li className={sync.conflict}>
      <div className={sync.conflictHead}>
        <span className={sync.conflictLabel}>{conflict.label}</span>
        <span className={sync.hint}>{t('conflictFound', { time: time.format(conflict.detectedAt) })}</span>
      </div>
      <dl className={sync.sides}>
        <div><dt>{t('sideDsh')}</dt><dd>{side(conflict.dsh)}</dd></div>
        <div><dt>{t('sideShared')}</dt><dd>{side(conflict.shared)}</dd></div>
      </dl>
      <DiffBlock diffs={diffs} labels={labels} />
      <p className={sync.hint}>{t(cut ? 'conflictLegendCut' : 'conflictLegend')}</p>
      <div className={sync.choiceRow}>
        <span className={sync.keepLabel}>{t('conflictKeep')}</span>
        <SegmentedControl<Choice> id={id} kind="radio" label={t('conflictKeepFor', { label: conflict.label })} value={choice}
          disabled={disabled} onChange={onChoice} options={[
            { value: 'dsh', label: t('sideDsh') },
            { value: 'shared', label: t('sideShared') },
            { value: 'later', label: t('conflictLater') },
          ]} />
      </div>
    </li>
  )
}

/**
 * 渲染一个目录的冲突对话框。打开时读取冲突；应用后仍有冲突时重新读取，全部解决后关闭。
 * @param props - 目录、冲突策略、Host 操作、关闭和交给 Agent 的回调，以及翻译函数。
 * @returns 对话框。
 */
export function ConflictDialog({ directory, name, policy, disabled, readConflicts, resolveConflicts, handOver, onClose, t }:
Pick<ContextModeSyncInjected, 'readConflicts' | 'resolveConflicts'> & {
  readonly directory: string
  /** 目录的显示名。 */
  readonly name: string
  readonly policy: ConflictPolicy
  /** 设置当前不能修改。 */
  readonly disabled: boolean
  /** 把冲突策略的草稿改为由 Agent 选择。 */
  readonly handOver: () => void
  readonly onClose: () => void
  readonly t: Translate
}) {
  const [reading, setReading] = useState<Reading>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [choices, setChoices] = useState<Readonly<Record<string, Keep>>>({})
  const [applying, setApplying] = useState<'idle' | 'busy' | 'failed'>('idle')
  useEffect(() => {
    let current = true
    const read = async (): Promise<void> => {
      try {
        const conflicts = await readConflicts(directory)
        if (current) setReading({ kind: 'ready', conflicts })
      } catch (_unavailable) {
        // 读取失败只影响这个对话框，页面上的状态保持不变。
        if (current) setReading({ kind: 'failed' })
      }
    }
    void read()
    return () => { current = false }
  }, [directory, readConflicts, attempt])
  const retry = useCallback(() => {
    setReading({ kind: 'loading' })
    setAttempt(value => value + 1)
  }, [])
  const conflicts = reading.kind === 'ready' ? reading.conflicts : undefined
  const choose = useCallback((id: string, choice: Choice) => {
    setApplying('idle')
    setChoices(({ [id]: _previous, ...rest }) => choice === 'later' ? rest : { ...rest, [id]: choice })
  }, [])
  const chooseAll = useCallback((keep: Keep) => {
    setApplying('idle')
    setChoices(Object.fromEntries((conflicts ?? []).map(conflict => [conflict.id, keep])))
  }, [conflicts])
  const onAllDsh = useCallback(() => { chooseAll('dsh') }, [chooseAll])
  const onAllShared = useCallback(() => { chooseAll('shared') }, [chooseAll])
  // 只提交仍在列表中的冲突；重新读取后消失的冲突已经在别处解决。
  const resolutions = useMemo(() => (conflicts ?? []).flatMap((conflict): SyncResolution[] => {
    const keep = choices[conflict.id]
    return keep === undefined ? [] : [{ id: conflict.id, keep }]
  }), [conflicts, choices])
  const apply = useCallback(async (items: readonly SyncResolution[]) => {
    setApplying('busy')
    try {
      const left = await resolveConflicts(directory, items)
      if (left === 0) { onClose(); return }
      setApplying('idle')
      setChoices({})
      setReading({ kind: 'loading' })
      setAttempt(value => value + 1)
    } catch (_refused) {
      // Host 没有改动任何一侧，选择保留在对话框里，可以再试。
      setApplying('failed')
    }
  }, [directory, resolveConflicts, onClose])
  const onApply = useCallback(() => { void apply(resolutions) }, [apply, resolutions])
  const onHandOver = useCallback(() => { handOver(); onClose() }, [handOver, onClose])
  const time = useMemo(() => new Intl.DateTimeFormat(t('dateLocale'), { dateStyle: 'medium', timeStyle: 'short' }), [t])
  const labels = useMemo((): DiffBlockLabels => ({
    codeLabel: t('diffText'), wrapLabel: t('diffWrap'), unwrapLabel: t('diffUnwrap'), copy: t('copy'), copied: t('copied'),
    collapse: t('diffCollapse'), collapseAria: t('diffCollapse'),
    expand: hidden => t('diffExpand', { count: hidden }), expandAria: hidden => t('diffExpand', { count: hidden }),
  }), [t])
  const busy = applying === 'busy'
  const agent = policy.saved === 'agent' ? 'conflictAgentOn' : policy.draft === 'agent' ? 'conflictAgentUnsaved' : 'conflictAgentOffer'
  return (
    <Modal open onClose={onClose} title={t('conflictTitle', { name })} closeLabel={t('close')}
      className={sync.conflictDialog as string} contentClassName={sync.conflictContent as string}
      footer={(
        <>
          <Button variant="outline" data-modal-autofocus onClick={onClose}>{t('purgeNo')}</Button>
          <Button variant="primary" disabled={resolutions.length === 0 || busy} aria-busy={busy} onClick={onApply}
            {...busy ? { icon: <StateDot state="ongoing" /> } : {}}>
            {t('conflictApply', { count: resolutions.length })}
          </Button>
        </>
      )}>
      <div className={sync.conflictBody}>
        <p>{t('conflictLead')}</p>
        {reading.kind === 'loading' && (
          <div className={sync.conflictBlank}><span role="status" aria-label={t('conflictLoading')}><StateDot state="ongoing" /></span></div>
        )}
        {reading.kind === 'failed' && (
          <div className={sync.conflictBlank}>
            <p className={css.failure} role="alert">{t('conflictLoadFailed')}</p>
            <Button size="sm" variant="outline" onClick={retry}>{t('retry')}</Button>
          </div>
        )}
        {conflicts?.length === 0 && <div className={sync.conflictBlank}><p>{t('conflictNone')}</p></div>}
        {conflicts !== undefined && conflicts.length > 0 && (
          <>
            <div className={sync.choiceRow}>
              <span>{t(agent)}</span>
              {agent === 'conflictAgentOffer' && (
                <Button size="sm" variant="outline" disabled={disabled || busy} onClick={onHandOver}>{t('conflictHandOver')}</Button>
              )}
            </div>
            <div className={sync.choiceRow}>
              <span>{t('conflictAll', { count: conflicts.length })}</span>
              <Button size="sm" variant="outline" disabled={busy} onClick={onAllDsh}>{t('conflictAllDsh')}</Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={onAllShared}>{t('conflictAllShared')}</Button>
            </div>
            <ul className={sync.conflicts}>
              {conflicts.map(conflict => (
                <ConflictItem key={conflict.id} conflict={conflict} choice={choices[conflict.id] ?? 'later'} disabled={busy}
                  choose={choose} labels={labels} time={time} t={t} />
              ))}
            </ul>
          </>
        )}
        {applying === 'failed' && <p className={css.failure} role="alert">{t('conflictApplyFailed')}</p>}
      </div>
    </Modal>
  )
}
