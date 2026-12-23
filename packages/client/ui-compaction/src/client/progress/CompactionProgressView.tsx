/** Presentational progress of one compaction in the chosen display. */

import { useCallback, type ReactNode } from 'react'
import {
  ActionMenu, IconApiOutlineRegular, IconSlidersTwoOutlineRegular, TextShimmer, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CompactionDisplay, CompactionRunStatus } from '@deepseek-ai/dsh-compaction-control/types'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { COMPACTION_DISPLAYS } from './displays.ts'
import { isActive, splitOutput, type ProgressSample } from './facts.ts'
import { FoldDisplay } from './FoldDisplay.tsx'
import type { ProgressTranslate } from './locales.ts'
import { MeterDisplay } from './MeterDisplay.tsx'
import { RunCounts, RunModel, type DisplayProps } from './parts.tsx'
import { StepsDisplay } from './StepsDisplay.tsx'
import { OutlineDisplay, StreamDisplay } from './TextDisplays.tsx'
import { WindowDisplay } from './WindowDisplay.tsx'
import css from './progress.module.css'

/** Everything one progress display needs; the settings gallery passes simulated runs. */
export interface CompactionProgressViewProps {
  display: CompactionDisplay
  run: CompactionRunStatus
  /** Summary text received so far. */
  text: string
  /** Reasoning text received so far. */
  thinking: string
  /** Time since the start of the run, advanced by the owner between frames. */
  elapsedMs: number
  /** Output tokens over time for the speed line, oldest first. */
  samples: readonly ProgressSample[]
  /** Translate function bound to `PROGRESS_NS`: `ctx.locale.bind(PROGRESS_NS)` or the slot's own locale seat. */
  t: ProgressTranslate
  /** Changes the display from the in-card menu; absent hides the menu. */
  onSelectDisplay?: ((display: CompactionDisplay) => void) | undefined
}

/** What differs from an ordinary summary request, then how the run started; a narrow card cuts the end off first. */
function runNotes(run: CompactionRunStatus, t: ProgressTranslate): string {
  if (run.stage === 'failed') return run.error ?? ''
  const trigger = t(`trigger.${run.trigger}`)
  const request = run.request
  if (request !== undefined && request.reason !== 'initial') return `${t(`note.${request.reason}`)} · ${trigger}`
  return request?.precomputed === true ? `${t('note.precomputed')} · ${trigger}` : trigger
}

function DisplayMenu({ display, onSelect, t }: {
  display: CompactionDisplay
  onSelect: (display: CompactionDisplay) => void
  t: ProgressTranslate
}): ReactNode {
  const select = useCallback((id: string): void => {
    for (const candidate of COMPACTION_DISPLAYS) {
      if (candidate === id) onSelect(candidate)
    }
  }, [onSelect])
  return (
    <ActionMenu
      label={t('display.menu')}
      icon={<IconSlidersTwoOutlineRegular size={16} aria-hidden="true" />}
      items={COMPACTION_DISPLAYS.map(id => ({ id, label: t(`display.${id}`) }))}
      selectedIds={[display]}
      onSelect={select}
    />
  )
}

/** Compaction icon and the current stage, announced once per change. */
function StageLabel({ run, t }: { run: CompactionRunStatus; t: ProgressTranslate }): ReactNode {
  return (
    <>
      <span className={css.icon} aria-hidden="true"><IconApiOutlineRegular size={14} /></span>
      <span className={css.stage} role="status" data-failed={run.stage === 'failed' || undefined}>
        <TextShimmer active={isActive(run)}>
          <TextShimmer className={css.stageText}>{t(`stage.${run.stage}`)}</TextShimmer>
        </TextShimmer>
      </span>
    </>
  )
}

function DisplayBody({ display, samples, ...props }: DisplayProps & {
  display: Exclude<CompactionDisplay, 'line'>
  samples: readonly ProgressSample[]
}): ReactNode {
  switch (display) {
    case 'stream': return <StreamDisplay {...props} />
    case 'meter': return <MeterDisplay {...props} samples={samples} />
    case 'bar': return <WindowDisplay {...props} />
    case 'steps': return <StepsDisplay {...props} />
    case 'outline': return <OutlineDisplay {...props} />
    case 'fold': return <FoldDisplay {...props} />
    /* v8 ignore next -- the parameter type lists every display. */
    default: return assertNever(display)
  }
}

/** Header of the full card: what differs from an ordinary request, and how the run started. */
function Notes({ run, t }: Pick<DisplayProps, 'run' | 't'>): ReactNode {
  const notes = runNotes(run, t)
  return (
    <>
      {notes !== '' && <span className={css.dot} aria-hidden="true" />}
      <Tooltip label={notes} side="top" delayMs={300} portal openOnClick onlyWhenClipped>
        <span className={css.notes}>{notes}</span>
      </Tooltip>
    </>
  )
}

/** Header of the one-line display: the facts that other displays show in their caption. */
function LineFacts(props: Pick<DisplayProps, 'run' | 'elapsedMs' | 't'>): ReactNode {
  return (
    <>
      <span className={css.dot} aria-hidden="true" />
      <RunModel run={props.run} />
      <RunCounts {...props} />
    </>
  )
}

/**
 * Render one running or finished compaction. Every display keeps one height for the whole run, and the header keeps
 * its elements when the display changes, so the menu button keeps keyboard focus.
 * @param props - the display, the run, its text, and the translate function.
 * @returns the progress in that display.
 */
export function CompactionProgressView({
  display, run, text, thinking, elapsedMs, samples, t, onSelectDisplay,
}: CompactionProgressViewProps): ReactNode {
  const line = display === 'line'
  return (
    <div className={line ? css.lineCard : css.card} data-compaction-display={display} data-stage={run.stage}>
      <div className={css.header}>
        <StageLabel run={run} t={t} />
        {line ? <LineFacts run={run} elapsedMs={elapsedMs} t={t} /> : <Notes run={run} t={t} />}
        {onSelectDisplay !== undefined && <DisplayMenu display={display} onSelect={onSelectDisplay} t={t} />}
      </div>
      {!line && (
        <>
          <DisplayBody display={display} run={run} text={text} thinking={thinking} elapsedMs={elapsedMs}
            split={splitOutput(run, text, thinking)} samples={samples} t={t} />
          <div className={css.caption}>
            <RunCounts run={run} elapsedMs={elapsedMs} tokens={display !== 'meter'} t={t} />
            <RunModel run={run} />
          </div>
        </>
      )}
    </div>
  )
}
