/** The choice of how a running compaction is shown, with every display drawn on a simulated run. */

import { memo, useCallback, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { PropsRenderFactories, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { CompactionDisplay } from '@deepseek-ai/dsh-compaction-control/types'
import { COMPACTION_DISPLAYS } from '../contract/progress.ts'
import type { CompactionSettingsTranslate } from './locales.ts'
import type { SummaryModelChoice } from './page-controller.ts'
import { PreviewClock, usePreviewTime } from './preview-clock.ts'
import { simulatedRun, type SampleText } from './simulated-run.ts'
import css from './DisplayGallery.module.css'

/** Route named by the previews while the conversation's own model writes summaries. */
const SAMPLE_ROUTE: SummaryModelChoice = { provider: 'deepseek-official', model: 'deepseek-v4-flash' }

/** Props of {@link DisplayGallery}. */
export interface DisplayGalleryProps extends PropsRenderFactories {
  readonly display: CompactionDisplay
  /** The staged summary model, named by the previews. */
  readonly summaryModel: SummaryModelChoice | undefined
  readonly disabled: boolean
  /** Show one moment of the run instead of moving, for a reader who asked for reduced motion. */
  readonly still: boolean
  readonly t: CompactionSettingsTranslate
  /** Names of the displays. */
  readonly progressT: TranslateNS<'compaction.progress'>
  readonly onChange: (display: CompactionDisplay) => void
}

/** What every preview draws from. */
interface PreviewSource extends PropsRenderFactories {
  readonly clock: PreviewClock
  readonly sample: SampleText
  readonly route: SummaryModelChoice
  readonly still: boolean
}

/** One display on the simulated run. It is a picture: it takes no focus and is not announced. */
function Preview({ display, source, className }: {
  readonly display: CompactionDisplay
  readonly source: PreviewSource
  readonly className: string | undefined
}): ReactNode {
  const { clock, sample, route, still, renderFactorySlot } = source
  const box = useRef<HTMLDivElement>(null)
  const elapsedMs = usePreviewTime(clock, box, still)
  const moment = useMemo(() => simulatedRun(elapsedMs, sample, route), [elapsedMs, route, sample])
  return (
    <div ref={box} className={className} aria-hidden="true" inert>
      {renderFactorySlot('compaction.progress.view', { display, ...moment })}
    </div>
  )
}

/** Every display in the preview's place but out of sight, so the stage is as tall as the tallest in any language and width. */
const StageHeight = memo(function StageHeight({ source }: { readonly source: PreviewSource }): ReactNode {
  const still = useMemo((): PreviewSource => ({ ...source, still: true }), [source])
  return COMPACTION_DISPLAYS.map(display => <Preview key={display} display={display} source={still} className={css.measure} />)
})

/** One display to choose. */
function DisplayOption({ display, name, selected, disabled, source, t, onChange }: Pick<DisplayGalleryProps, 'disabled' | 't' | 'onChange'> & {
  readonly display: CompactionDisplay
  readonly name: string
  readonly selected: boolean
  readonly source: PreviewSource
}): ReactNode {
  const choose = useCallback((): void => { onChange(display) }, [display, onChange])
  const descriptionId = `compaction-display-${display}`
  return (
    <label className={css.option} data-display={display} data-selected={selected || undefined} data-disabled={disabled || undefined}>
      <input
        type="radio"
        className={css.radio}
        name="compaction-display"
        value={display}
        checked={selected}
        disabled={disabled}
        aria-label={name}
        aria-describedby={descriptionId}
        onChange={choose}
      />
      <span className={css.frame}><Preview display={display} source={source} className={css.thumbnail} /></span>
      <span className={css.name}>{name}</span>
      <span id={descriptionId} className={css.description}>{t(`display.${display}.description`)}</span>
    </label>
  )
}

/**
 * Render the chosen display at its real size and every display below it.
 * @param props - the choice, the copy, and the writer.
 * @returns the gallery.
 */
export function DisplayGallery({
  display, summaryModel, disabled, still, t, progressT, renderFactorySlot, onChange,
}: DisplayGalleryProps): ReactNode {
  const [clock] = useState(() => new PreviewClock())
  const sample = useMemo((): SampleText => ({ thinking: t('sample.thinking'), summary: t('sample.summary') }), [t])
  const { provider, model } = summaryModel ?? SAMPLE_ROUTE
  const source = useMemo((): PreviewSource => ({ clock, sample, route: { provider, model }, still, renderFactorySlot }),
    [clock, model, provider, renderFactorySlot, sample, still])
  return (
    <div className={css.gallery}>
      <div className={css.stage}>
        <Preview display={display} source={source} className={css.preview} />
        <StageHeight source={source} />
      </div>
      <div className={css.options} role="radiogroup" aria-label={t('display.label')}>
        {COMPACTION_DISPLAYS.map(option => (
          <DisplayOption
            key={option}
            display={option}
            name={progressT(`display.${option}`)}
            selected={option === display}
            disabled={disabled}
            source={source}
            t={t}
            onChange={onChange}
          />
        ))}
      </div>
    </div>
  )
}
