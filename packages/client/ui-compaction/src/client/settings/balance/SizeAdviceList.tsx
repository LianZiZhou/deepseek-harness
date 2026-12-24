/** Sizes that suit some of the listed models better than the default, each with its reason, its source, and a button that stages it. */

import { useCallback } from 'react'
import type { ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CompactionSettingsTranslate } from '../locales.ts'
import type { ModelNames } from '../model-names.ts'
import { sizeLabel, tokenLabel, type OwnSize } from '../sizes.ts'
import { ADVICE_CHECKED, type SizeAdvice } from '@deepseek-ai/dsh-compaction-insights/model-advice'
import type { AdvisedModels } from './plan.ts'
import { SourceLink } from './SourceLink.tsx'
import css from './SizeAdviceList.module.css'

/** Props of {@link SizeAdviceList}. */
export interface SizeAdviceListProps {
  readonly advised: readonly AdvisedModels[]
  /** Staged sizes of single providers and models. */
  readonly sizes: readonly OwnSize[]
  readonly names: ModelNames
  readonly disabled: boolean
  readonly t: CompactionSettingsTranslate
  readonly onChange: (provider: string, model: string, value: string) => void
}

/** Say why a size is better. */
function reasonText(t: CompactionSettingsTranslate, { figures }: SizeAdvice): string {
  return 'above' in figures
    ? t('advice.price', { above: tokenLabel(figures.above), factor: figures.factor })
    : t('advice.accuracy', { short: figures.short, long: figures.long })
}

function AdviceRow({ entry, sizes, names, disabled, t, onChange }: Omit<SizeAdviceListProps, 'advised'> & { readonly entry: AdvisedModels }): ReactNode {
  const { provider, models, advice } = entry
  const use = useCallback((): void => {
    for (const model of models) onChange(provider, model, advice.size)
  }, [advice.size, models, onChange, provider])
  const used = models.every(model => sizes.some(size => size.provider === provider && size.model === model && size.value === advice.size))
  const first = names.model(provider, models[0])
  const name = models.length === 1 ? first : t('advice.models', { name: first, count: models.length })
  return (
    <li className={css.row}>
      <span className={css.text}>
        <span className={css.name}>{name}</span>
        <span className={css.reason}>
          {reasonText(t, advice)}
          {' '}
          <SourceLink url={advice.source} t={t} />
        </span>
      </span>
      {used
        ? <span className={css.used}>{t('advice.used', { size: sizeLabel(advice.size) })}</span>
        : (
          <Button
            variant="outline" size="sm" disabled={disabled} onClick={use}
            aria-label={t('advice.useFor', { size: sizeLabel(advice.size), name })}
          >
            {t('advice.use', { size: sizeLabel(advice.size) })}
          </Button>
        )}
    </li>
  )
}

/**
 * Render the advice.
 * @param props - the advised models, the staged sizes, and the writer.
 * @returns the rows, or a line that the default fits every listed model.
 */
export function SizeAdviceList({ advised, ...row }: SizeAdviceListProps): ReactNode {
  const { t } = row
  return (
    <div className={css.advice}>
      <div className={css.title}>{t('advice.title')}</div>
      <p className={css.hint}>{advised.length === 0 ? t('advice.none') : t('advice.hint', { date: ADVICE_CHECKED })}</p>
      {advised.length === 0
        ? null
        : (
          <ul className={css.rows}>
            {advised.map(entry => (
              <AdviceRow key={JSON.stringify([entry.provider, entry.models[0], entry.advice.size])} entry={entry} {...row} />
            ))}
          </ul>
        )}
    </div>
  )
}
