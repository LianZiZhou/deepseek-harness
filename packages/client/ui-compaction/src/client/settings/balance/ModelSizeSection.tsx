/** 给选中的一个模型设大小：现在用的是哪一层设置、大窗口模型的几档大小，以及参考依据。 */

import { useCallback, useMemo } from 'react'
import type { ReactNode } from 'react'
import type { CompactionModelFacts } from '@deepseek-ai/dsh-compaction-control/types'
import { sizeAdvice } from '@deepseek-ai/dsh-compaction-insights/model-advice'
import type { CompactionSettingsTranslate } from '../locales.ts'
import type { ModelCatalogState } from '../model-catalog.ts'
import type { ModelNames } from '../model-names.ts'
import { isLargeWindow, LARGE_WINDOW_TOKENS, sizeLabel, tokenLabel, type EffectiveSize, type OwnSize } from '../sizes.ts'
import { priceStepText } from './advice.ts'
import { AdvisedModelList } from './AdvisedModelList.tsx'
import { ChoiceCards, type ChoiceCard } from './ChoiceCards.tsx'
import { planEffect } from './effects.ts'
import type { ModelFacts } from './model-facts.ts'
import { modelSizeOptions, type ModelSizeChoice } from './model-sizes.ts'
import { ModelMenu } from './ModelMenu.tsx'
import { advisedModels, effectiveSizeOf, type ModelRoute } from './plan.ts'
import type { BalanceChoice } from './presets.ts'
import { SizeAdviceList } from './SizeAdviceList.tsx'
import css from './ModelSizeSection.module.css'

/** {@link ModelSizeSection} 的属性。 */
export interface ModelSizeSectionProps {
  /** 选中的模型，和“预计效果”共用。 */
  readonly route: ModelRoute | undefined
  readonly facts: ModelFacts
  readonly choice: BalanceChoice
  /** 页面上暂存的供应商和模型大小。 */
  readonly sizes: readonly OwnSize[]
  readonly catalog: ModelCatalogState
  readonly names: ModelNames
  readonly disabled: boolean
  readonly t: CompactionSettingsTranslate
  /** 暂存一个模型的大小；`''` 表示不单独设置。 */
  readonly onChange: (provider: string, model: string, value: string) => void
  readonly onSelect: (route: ModelRoute) => void
}

/** 每一档的文案键。 */
const TIER_KEYS = { '256k': 'saving', '400k': 'balanced', '800k': 'long' } as const satisfies Record<Exclude<ModelSizeChoice, 'inherit'>, string>

/** 说明模型现在到多少压缩、由哪一层设置决定。 */
function currentText(t: CompactionSettingsTranslate, facts: CompactionModelFacts, size: EffectiveSize): string {
  switch (size.kind) {
    case 'unknown': return t('model.unknown')
    case 'never': return t(facts.maxThresholdTokens === undefined ? 'model.never' : 'model.neverDefault')
    case 'at': return t(`modelSize.now.${size.level}`, { size: tokenLabel(size.tokens) })
  }
}

/** 大窗口模型的几档大小。 */
function SizeCards({ route, facts, choice, sizes, disabled, t, onUse }: Pick<ModelSizeSectionProps, 'choice' | 'sizes' | 'disabled' | 't'> & {
  readonly route: ModelRoute
  readonly facts: CompactionModelFacts
  readonly onUse: (size: string) => void
}): ReactNode {
  const { selected, options, usual } = useMemo(() => modelSizeOptions(route, facts, choice, sizes), [choice, facts, route, sizes])
  const cards = useMemo(() => options.map(({ value, tokens, loweredFrom, step, plan }): ChoiceCard<ModelSizeChoice> => {
    const notes = [
      // “不单独设置”的上限说明属于它跟随的那一层，这里只写实际大小。
      ...loweredFrom === undefined || value === 'inherit'
        ? []
        : [t('model.lowered', { from: tokenLabel(loweredFrom), to: tokenLabel(tokens) })],
      ...step === undefined ? [] : [priceStepText(t, step)],
    ]
    const effect = usual === undefined ? undefined : planEffect(t, plan, usual)
    if (value === 'inherit') {
      return { value, label: t('modelSize.inherit'), description: t('modelSize.inherit.description', { size: tokenLabel(tokens) }), notes, effect }
    }
    const key = TIER_KEYS[value]
    return { value, label: t(`modelSize.${key}`, { size: sizeLabel(value) }), description: t(`modelSize.${key}.description`), notes, effect }
  }), [options, t, usual])
  const choose = useCallback((value: ModelSizeChoice): void => { onUse(value === 'inherit' ? '' : value) }, [onUse])
  return (
    <div className={css.cards}>
      <ChoiceCards
        name="compaction-model-size" label={t('modelSize.cards')} cards={cards} selected={selected}
        disabled={disabled} describedBy="compaction-model-size-note" onChange={choose}
      />
      <p id="compaction-model-size-note" className={css.note}>{t('modelSize.note')}</p>
    </div>
  )
}

/** 选中模型的现状、档位和依据。 */
function SelectedModel({ route, facts, ...props }: Omit<ModelSizeSectionProps, 'route' | 'facts' | 'catalog' | 'onSelect'> & {
  readonly route: ModelRoute
  readonly facts: CompactionModelFacts
}): ReactNode {
  const { choice, sizes, names, disabled, t, onChange } = props
  const { provider, model } = route
  const { contextWindow, maxThresholdTokens, defaultThresholdTokens } = facts
  const use = useCallback((size: string): void => { onChange(provider, model, size) }, [model, onChange, provider])
  const size = effectiveSizeOf(route, facts, choice, sizes)
  const own = sizes.find(entry => entry.provider === provider && entry.model === model)?.value ?? ''
  const settable = contextWindow !== undefined && maxThresholdTokens !== undefined
  return (
    <>
      <p className={css.now}>{currentText(t, facts, size)}</p>
      {size.kind === 'at' && size.loweredFrom !== undefined
        ? <p className={css.note}>{t('model.lowered', { from: tokenLabel(size.loweredFrom), to: tokenLabel(size.tokens) })}</p>
        : null}
      {settable
        ? (
          <>
            <p className={css.note}>{t('modelSize.window', { window: tokenLabel(contextWindow), max: tokenLabel(maxThresholdTokens) })}</p>
            {isLargeWindow(facts)
              ? <SizeCards route={route} facts={facts} choice={choice} sizes={sizes} disabled={disabled} t={t} onUse={use} />
              : <p className={css.note}>{t('modelSize.small', { window: tokenLabel(LARGE_WINDOW_TOKENS) })}</p>}
            <SizeAdviceList
              advice={sizeAdvice(model, defaultThresholdTokens ?? maxThresholdTokens, { contextWindow, maxThresholdTokens, provider })}
              own={own} name={names.model(provider, model)} disabled={disabled} t={t} onUse={use}
            />
          </>
        )
        : null}
    </>
  )
}

/**
 * 渲染这一块。所有选择都暂存在页面上，只写选中模型自己的大小。
 * @param props - 选中的模型、已读到的模型信息、暂存的设置和回调。
 * @returns “何时压缩”卡片中的一块。
 */
export function ModelSizeSection(props: ModelSizeSectionProps): ReactNode {
  const { route, facts, catalog, names, t, onSelect, ...rest } = props
  const advised = useMemo(() => advisedModels(catalog.groups, facts), [catalog.groups, facts])
  const models = route === undefined ? undefined : facts.get(route.provider)
  const own = models?.find(candidate => candidate.model === route?.model)
  return (
    <div className={css.block} role="group" aria-labelledby="compaction-model-size-title">
      <div className={css.head}>
        <h4 id="compaction-model-size-title" className={css.title}>{t('modelSize.title')}</h4>
        <ModelMenu
          id="compaction-model-size-model" label={t('modelSize.model')} route={route} catalog={catalog} names={names} quiet t={t} onSelect={onSelect}
        />
      </div>
      <p className={css.note}>{t('modelSize.hint')}</p>
      {route === undefined
        ? null
        : own === undefined
          ? <p className={css.now} role="status">{t(models === undefined ? 'model.loading' : 'modelSize.missing')}</p>
          : <SelectedModel route={route} facts={own} names={names} t={t} {...rest} />}
      <AdvisedModelList advised={advised} route={route} names={names} t={t} onSelect={onSelect} />
    </div>
  )
}
