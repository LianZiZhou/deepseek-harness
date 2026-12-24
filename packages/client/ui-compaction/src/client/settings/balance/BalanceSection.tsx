/** The ready-made balances, and an estimate of how the current choice plays out over a long task. */

import { useCallback, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type { ModelCatalogModel } from '@deepseek-ai/dsh-api-settings-controller/types'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import type { CompactionSettingsTranslate } from '../locales.ts'
import type { ModelCatalogState } from '../model-catalog.ts'
import type { ModelNames } from '../model-names.ts'
import { SelectMenu } from '../SelectMenu.tsx'
import { tokenLabel, type OwnSize } from '../sizes.ts'
import { ChoiceCards } from './ChoiceCards.tsx'
import { costEffect, planEffect } from './effects.ts'
import { ESTIMATED_STEPS, estimateRun, type RunPlan } from './estimate.ts'
import { planOf, type EstimatedModel, type ModelRoute } from './plan.ts'
import { BALANCE_PRESET_NAMES, BALANCE_PRESETS, presetOfBalance, type BalanceChoice, type BalancePreset } from './presets.ts'
import { RunChart } from './RunChart.tsx'
import css from './BalanceSection.module.css'

/** Props of {@link BalanceSection}. */
export interface BalanceSectionProps {
  /** The staged balance and size. */
  readonly choice: BalanceChoice
  /** Staged sizes of single providers and models. */
  readonly sizes: readonly OwnSize[]
  /** The model the estimate is for. */
  readonly estimated: EstimatedModel
  readonly catalog: ModelCatalogState
  readonly names: ModelNames
  readonly disabled: boolean
  readonly t: CompactionSettingsTranslate
  readonly onChange: (choice: Partial<BalanceChoice>) => void
  /** Estimate for another model. */
  readonly onEstimate: (route: ModelRoute) => void
}

/** Key of a menu row: ids of providers and models can hold any character. */
function routeKey(route: ModelRoute): string {
  return JSON.stringify([route.provider, route.model])
}

/** The menu of models to estimate for. */
function EstimateMenu({ estimated, catalog, names, t, onEstimate }:
Pick<BalanceSectionProps, 'estimated' | 'catalog' | 'names' | 't' | 'onEstimate'>): ReactNode {
  const [query, setQuery] = useState('')
  const { route } = estimated
  const indexes = useMemo(() => catalog.groups.map(group => ({
    group,
    index: new TextSearchIndex(group.models, (model: ModelCatalogModel) => ({ fuzzy: [model.name, model.id, group.name], substring: [] })),
  })), [catalog.groups])
  const items = useMemo((): MenuEntry[] => indexes.flatMap(({ group, index }): MenuEntry[] => {
    const models = index.search(query)
    return models.length === 0
      ? []
      : [
        { type: 'label', id: `provider:${group.id}`, text: group.name },
        ...models.map(model => ({ id: routeKey({ provider: group.id, model: model.id }), label: model.name })),
      ]
  }), [indexes, query])
  const select = useCallback((key: string): void => {
    const [provider, model] = JSON.parse(key) as [string, string]
    onEstimate({ provider, model })
  }, [onEstimate])
  if (route === undefined) return null
  return (
    <SelectMenu
      id="compaction-estimate-model"
      label={t('estimate.model')}
      value={names.model(route.provider, route.model)}
      items={items}
      selected={routeKey(route)}
      disabled={false}
      quiet
      search={{ label: t('model.search'), value: query, emptyMessage: t('model.searchEmpty'), onChange: setQuery }}
      onSelect={select}
    />
  )
}

/** One figure below the chart. */
function Fact({ label, value, note }: { readonly label: string; readonly value: string; readonly note: string }): ReactNode {
  return (
    <div className={css.fact}>
      <dt className={css.factLabel}>{label}</dt>
      <dd className={css.factValue}>{value}</dd>
      <dd className={css.factNote}>{note}</dd>
    </div>
  )
}

/** The chart and its figures for one plan. */
function Estimate({ plan, usualPlan, isDefault, t }: {
  readonly plan: RunPlan
  readonly usualPlan: RunPlan
  readonly isDefault: boolean
  readonly t: CompactionSettingsTranslate
}): ReactNode {
  const run = useMemo(() => estimateRun(plan), [plan])
  const usual = useMemo(() => estimateRun(usualPlan), [usualPlan])
  const cost = costEffect(t, run.cost, usual.cost)
  const largest = tokenLabel(run.largest)
  return (
    <>
      <RunChart
        run={run}
        thresholdTokens={plan.thresholdTokens}
        usual={isDefault ? undefined : usual}
        summary={t('estimate.alt', { steps: ESTIMATED_STEPS, summaries: run.summaries.length, largest, cost })}
        t={t}
      />
      <dl className={css.facts}>
        <Fact label={t('estimate.cost')} value={isDefault ? t('estimate.reference') : cost} note={t('estimate.cost.note')} />
        <Fact
          label={t('estimate.summaries')}
          value={String(run.summaries.length)}
          note={t('estimate.summaries.note', { count: usual.summaries.length })}
        />
        <Fact label={t('estimate.largest')} value={largest} note={t('estimate.largest.note', { window: tokenLabel(plan.contextWindow) })} />
      </dl>
    </>
  )
}

/**
 * Render the presets and the estimate.
 * @param props - the staged choice, the model to estimate for, and the writers.
 * @returns the section's content.
 */
export function BalanceSection(props: BalanceSectionProps): ReactNode {
  const { choice, sizes, estimated, disabled, t, onChange } = props
  const { route, facts } = estimated
  const plan = useMemo(() => planOf(route, facts, choice, sizes), [choice, facts, route, sizes])
  // The default is what the page would show with nothing set, so sizes of single models are left out as well.
  const usualPlan = useMemo(() => planOf(route, facts, BALANCE_PRESETS.balanced, []), [facts, route])
  const usual = useMemo(() => usualPlan === undefined ? undefined : estimateRun(usualPlan), [usualPlan])
  const preset = presetOfBalance(choice)
  const cards = useMemo(() => BALANCE_PRESET_NAMES.map((name) => {
    const presetPlan = usual === undefined || name === 'balanced' ? undefined : planOf(route, facts, BALANCE_PRESETS[name], sizes)
    return {
      value: name,
      label: t(`preset.${name}`),
      description: t(`preset.${name}.description`),
      effect: presetPlan === undefined || usual === undefined ? undefined : planEffect(t, presetPlan, usual),
    }
  }), [facts, route, sizes, t, usual])
  const choose = useCallback((name: BalancePreset): void => { onChange(BALANCE_PRESETS[name]) }, [onChange])
  const isDefault = preset === 'balanced' && plan !== undefined && plan.thresholdTokens === usualPlan?.thresholdTokens
  return (
    <>
      <div className={css.presets}>
        <ChoiceCards name="compaction-preset" label={t('balance.heading')} cards={cards} selected={preset} disabled={disabled} onChange={choose} />
        {preset === undefined ? <p className={css.own}>{t('preset.own')}</p> : null}
      </div>
      <div className={css.estimate} role="group" aria-labelledby="compaction-estimate">
        <div className={css.head}>
          <h4 id="compaction-estimate" className={css.title}>{t('estimate.title')}</h4>
          <EstimateMenu {...props} />
        </div>
        {plan === undefined || usualPlan === undefined
          ? <p className={css.note}>{t('estimate.never')}</p>
          : <Estimate plan={plan} usualPlan={usualPlan} isDefault={isDefault} t={t} />}
        <p className={css.note}>
          {t(estimated.example ? 'estimate.example' : 'estimate.note', { steps: ESTIMATED_STEPS, window: tokenLabel(facts.contextWindow ?? 0) })}
        </p>
      </div>
    </>
  )
}
