/** The four settings that trade what stays after a compaction against its cost and waiting time. */

import { useCallback, useMemo } from 'react'
import type { ReactNode } from 'react'
import type { CompactionBalance } from '@deepseek-ai/dsh-compaction/control'
import type { CompactionSettingsTranslate } from '../locales.ts'
import { tokenLabel, type OwnSize } from '../sizes.ts'
import { ChoiceCards, type ChoiceCard } from './ChoiceCards.tsx'
import { planEffect } from './effects.ts'
import { estimateRun, keptTokens, type RunPlan } from '@deepseek-ai/dsh-compaction-insights/estimate'
import { KeptBar, RunSpark, WaitTracks } from './figures.tsx'
import { planOf, type EstimatedModel } from './plan.ts'
import { DEFAULT_BALANCE, type BalanceChoice } from './presets.ts'
import css from './KeepOptions.module.css'

const RECENT = ['none', 'less', 'standard'] as const satisfies readonly CompactionBalance['keepRecent'][]
const WORDS = ['less', 'standard', 'more'] as const satisfies readonly CompactionBalance['keepUserMessages'][]
const SWITCH = ['true', 'false'] as const

/** Props of {@link KeepOptions}. */
export interface KeepOptionsProps {
  readonly choice: BalanceChoice
  readonly sizes: readonly OwnSize[]
  readonly estimated: EstimatedModel
  readonly disabled: boolean
  readonly t: CompactionSettingsTranslate
  readonly onChange: (choice: Partial<BalanceChoice>) => void
}

/** One setting: what it decides, and its cards. */
function Option<Value extends string>({ id, title, hint, cards, selected, disabled, onChange, children }: {
  readonly id: string
  readonly title: string
  readonly hint: string
  readonly cards: readonly ChoiceCard<Value>[]
  readonly selected: Value
  readonly disabled: boolean
  readonly onChange: (value: Value) => void
  /** Key of the pictures. */
  readonly children?: ReactNode
}): ReactNode {
  return (
    <div className={css.option}>
      <div className={css.title}>{title}</div>
      <p id={`${id}-hint`} className={css.hint}>{hint}</p>
      <ChoiceCards name={id} label={title} cards={cards} selected={selected} disabled={disabled} describedBy={`${id}-hint`} onChange={onChange} />
      {children}
    </div>
  )
}

/** Key of the bars that show what is left after a compaction. */
function KeptKey({ own, t }: { readonly own: string; readonly t: CompactionSettingsTranslate }): ReactNode {
  return (
    <div className={css.key} aria-hidden="true">
      <span className={css.entry} data-part="own">{own}</span>
      <span className={css.entry} data-part="other">{t('keep.key.other')}</span>
      <span className={css.entry} data-part="free">{t('keep.key.free')}</span>
    </div>
  )
}

/** The cards of all four settings for one staged choice. */
interface OptionCards {
  readonly recent: readonly ChoiceCard<typeof RECENT[number]>[]
  readonly words: readonly ChoiceCard<typeof WORDS[number]>[]
  readonly trim: readonly ChoiceCard<typeof SWITCH[number]>[]
  readonly background: readonly ChoiceCard<typeof SWITCH[number]>[]
}

/** Describe every card; an effect compares it with the default of its own setting, everything else as staged. */
function optionCards({ choice, sizes, estimated, t }: Pick<KeepOptionsProps, 'choice' | 'sizes' | 'estimated' | 't'>): OptionCards {
  const { route, facts } = estimated
  const planWith = (change: Partial<BalanceChoice>): RunPlan | undefined => planOf(route, facts, { ...choice, ...change }, sizes)
  const effect = (plan: RunPlan | undefined, field: keyof typeof DEFAULT_BALANCE): string | undefined => {
    const usual = planWith({ [field]: DEFAULT_BALANCE[field] })
    return plan === undefined || usual === undefined ? undefined : planEffect(t, plan, estimateRun(usual))
  }
  const kept = (plan: RunPlan | undefined, part: 'words' | 'recent'): Pick<ChoiceCard<string>, 'description' | 'figure'> => {
    if (plan === undefined) return { description: t('estimate.never') }
    const parts = keptTokens(plan)
    return {
      description: parts[part] === 0 ? t('keep.nothing') : t('keep.upTo', { size: tokenLabel(parts[part]) }),
      figure: <KeptBar kept={parts} of={plan.thresholdTokens} part={part} />,
    }
  }
  const runs = SWITCH.map((value) => {
    const plan = planWith({ trimToolResults: value === 'true' })
    return { value, plan, run: plan === undefined ? undefined : estimateRun(plan) }
  })
  const top = Math.max(...runs.map(({ run }) => run?.largest ?? 0)) * 1.1
  return {
    recent: RECENT.map((value) => {
      const plan = planWith({ keepRecent: value })
      return { value, label: t(`amount.${value}`), ...kept(plan, 'recent'), effect: effect(plan, 'keepRecent') }
    }),
    words: WORDS.map((value) => {
      const plan = planWith({ keepUserMessages: value })
      return { value, label: t(`amount.${value}`), ...kept(plan, 'words') }
    }),
    trim: runs.map(({ value, plan, run }) => ({
      value,
      label: t(`trim.${value}`),
      description: t(`trim.${value}.description`),
      effect: effect(plan, 'trimToolResults'),
      figure: run === undefined ? undefined : <RunSpark run={run} top={top} />,
    })),
    background: SWITCH.map(value => ({
      value,
      label: t(`background.${value}`),
      description: t(`background.${value}.description`),
      figure: <WaitTracks background={value === 'true'} />,
    })),
  }
}

/**
 * Render the settings.
 * @param props - the staged choice, the model its effects are estimated for, and the writer.
 * @returns the rows of the card.
 */
export function KeepOptions(props: KeepOptionsProps): ReactNode {
  const { choice, sizes, estimated, disabled, t, onChange } = props
  const cards = useMemo(() => optionCards({ choice, sizes, estimated, t }), [choice, estimated, sizes, t])
  const keepWords = useCallback((keepUserMessages: typeof WORDS[number]): void => { onChange({ keepUserMessages }) }, [onChange])
  const keepRecent = useCallback((value: typeof RECENT[number]): void => { onChange({ keepRecent: value }) }, [onChange])
  const trim = useCallback((value: typeof SWITCH[number]): void => { onChange({ trimToolResults: value === 'true' }) }, [onChange])
  const background = useCallback((value: typeof SWITCH[number]): void => { onChange({ background: value === 'true' }) }, [onChange])
  return (
    <>
      <Option
        id="compaction-keep-words" title={t('keep.words')} hint={t('keep.words.hint')}
        cards={cards.words} selected={choice.keepUserMessages} disabled={disabled} onChange={keepWords}
      >
        <KeptKey own={t('keep.words')} t={t} />
      </Option>
      <Option
        id="compaction-keep-recent" title={t('keep.recent')} hint={t('keep.recent.hint')}
        cards={cards.recent} selected={choice.keepRecent} disabled={disabled} onChange={keepRecent}
      >
        <KeptKey own={t('keep.recent')} t={t} />
      </Option>
      <Option
        id="compaction-trim" title={t('trim.label')} hint={t('trim.hint')}
        cards={cards.trim} selected={choice.trimToolResults ? 'true' : 'false'} disabled={disabled} onChange={trim}
      />
      <Option
        id="compaction-background" title={t('background.label')} hint={t('background.hint')}
        cards={cards.background} selected={choice.background ? 'true' : 'false'} disabled={disabled} onChange={background}
      />
    </>
  )
}
