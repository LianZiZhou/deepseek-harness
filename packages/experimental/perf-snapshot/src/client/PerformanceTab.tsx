/** Body of the performance tab: recording controls, the timeline, and the lists that explain the period on screen. */
import { useCallback, useEffect, useId, useMemo } from 'react'
import {
  Button, FailureNotice, IconCloseOutlineRegular, IconSaveOutlineRegular, SegmentedControl, Switch, Tooltip, useClipboardCopy,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { DetailPanel } from './DetailPanel.tsx'
import { durationText, memoryText, rangeText, type PerfTranslate } from './format.ts'
import type { NS } from './locales.ts'
import type { Detail, Period, PerfActions, PerfState, SaveState } from './model.ts'
import { Timeline } from './Timeline.tsx'
import css from './PerformanceTab.module.css'

/** Injected page state and operations. */
export interface PerformanceTabInjected extends PerfActions {
  readonly hooks: { readonly performance: HostObservable<PerfState> }
}

/** Props of the tab body. */
export type PerformanceTabProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<typeof NS> & InjectFace<PerformanceTabInjected>

function SaveNotice({ save, t }: { readonly save: SaveState; readonly t: PerfTranslate }) {
  const directory = save.phase === 'saved' ? save.directory : ''
  const { copied, onCopy } = useClipboardCopy(directory)
  switch (save.phase) {
    case 'idle': case 'saving': return null
    case 'busy': return <p className={css.notice} role="status">{t('save.busy')}</p>
    case 'failed': return <p className={css.notice} role="alert">{t('save.failed')}</p>
    case 'saved': return (
      <div className={css.notice} role="status">
        <span className={css.path} title={directory}>
          {t(save.errors === 0 ? 'save.done' : 'save.partial', { count: String(save.errors) })} {directory}
        </span>
        <Button size="sm" variant="outline" onClick={onCopy}>{t(copied ? 'copied' : 'copyPath')}</Button>
      </div>
    )
  }
}

/**
 * Render the page. The live stream is open only while the tab is visible.
 * @param props - tab information, page state, operations, and copy.
 * @returns the page.
 */
export function PerformanceTab(props: PerformanceTabProps) {
  const {
    useTabInfo, usePerformance, t, hold, reconnect, showPeriod, select, openStall, showDetail, refreshDetail, setRecording, save,
  } = props
  const id = useId()
  const { tab } = useTabInfo()
  const state = usePerformance(value => value)
  const { phase, status, period, shown, points, stalls, selection, detail } = state
  const { visible } = tab
  useEffect(() => visible ? hold() : undefined, [visible, hold])
  const clear = useCallback(() => { select(undefined) }, [select])
  const periods = useMemo((): readonly { value: Period; label: string }[] => [
    { value: 'live', label: t('period.live') }, { value: 'hour', label: t('period.hour') }, { value: 'all', label: t('period.all') },
  ], [t])
  const details = useMemo((): readonly { value: Detail; label: string }[] => [
    { value: 'stalls', label: t('detail.stalls') }, { value: 'functions', label: t('detail.functions') },
    { value: 'processes', label: t('detail.processes') }, { value: 'snapshots', label: t('detail.snapshots') },
  ], [t])
  const saving = state.save.phase === 'saving'
  let saveLabel: 'save.saving' | 'save.now' | 'save.range' = selection === undefined ? 'save.now' : 'save.range'
  if (saving) saveLabel = 'save.saving'
  return (
    <div className={css.page}>
      <div className={css.controls}>
        <label className={css.recording}>
          <Switch checked={status?.recording ?? false} disabled={status === undefined} label={t('recording')} onChange={setRecording} />
          <span className={css.recordingText}>
            <span>{t('recording')}</span>
            {status !== undefined && (
              <span className={css.quiet}>
                {status.recording
                  ? t('recorded', { duration: durationText(Date.now() - status.since, t), size: memoryText(status.bytes) })
                  : t('paused')}
              </span>
            )}
          </span>
        </label>
        <Tooltip label={t(selection === undefined ? 'save.nowHint' : 'save.rangeHint')}>
          <Button size="sm" variant="outline" icon={<IconSaveOutlineRegular size={14} />} aria-busy={saving} disabled={saving || phase !== 'live'} onClick={save}>
            {t(saveLabel)}
          </Button>
        </Tooltip>
      </div>
      <SaveNotice save={state.save} t={t} />
      {status?.error !== undefined && <FailureNotice message={t('writeFailed')}>{status.error}</FailureNotice>}
      {phase === 'lost' && <FailureNotice message={t('lost')} retryLabel={t('retry')} onRetry={reconnect} />}
      {state.timelineFailed && period !== 'live' && <p className={css.notice} role="alert">{t('timelineFailed')}</p>}
      <div className={css.period}>
        <SegmentedControl id={`${id}-period`} kind="radio" value={period} options={periods} onChange={showPeriod} label={t('period')} />
        {selection !== undefined && (
          <span className={css.selection}>
            <span className={css.selectionText}>{rangeText(selection, t)}</span>
            <Tooltip label={t('clearSelection')}>
              <button type="button" className={css.clear} aria-label={t('clearSelection')} onClick={clear}><IconCloseOutlineRegular size={12} /></button>
            </Tooltip>
          </span>
        )}
      </div>
      <Timeline points={points} stalls={stalls} shown={shown} selection={selection} onSelect={select} t={t} />
      <SegmentedControl id={`${id}-detail`} value={detail} options={details} onChange={showDetail} label={t('details')} className={css.details} />
      <div id={`${id}-detail-${detail}-panel`} role="tabpanel" aria-labelledby={`${id}-detail-${detail}`} className={css.panel}>
        <DetailPanel state={state} openStall={openStall} refresh={refreshDetail} t={t} />
      </div>
    </div>
  )
}
