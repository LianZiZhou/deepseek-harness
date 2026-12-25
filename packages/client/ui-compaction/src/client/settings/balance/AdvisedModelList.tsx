/** 默认大小会越过价格拐点，或有论文数据的模型。每个型号单独列出，点名字切换到它。 */

import { useCallback } from 'react'
import type { ReactNode } from 'react'
import { Pill, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CompactionSettingsTranslate } from '../locales.ts'
import type { ModelNames } from '../model-names.ts'
import { adviceText } from './advice.ts'
import type { AdvisedModels, ModelRoute } from './plan.ts'
import { SourceLink } from './SourceLink.tsx'
import css from './SizeAdviceList.module.css'

/** {@link AdvisedModelList} 的属性。 */
export interface AdvisedModelListProps {
  readonly advised: readonly AdvisedModels[]
  /** 选中的模型。 */
  readonly route: ModelRoute | undefined
  readonly names: ModelNames
  readonly t: CompactionSettingsTranslate
  readonly onSelect: (route: ModelRoute) => void
}

function ModelButton({ provider, model, route, names, t, onSelect }: Omit<AdvisedModelListProps, 'advised'> & ModelRoute): ReactNode {
  const select = useCallback((): void => { onSelect({ provider, model }) }, [model, onSelect, provider])
  const active = route?.provider === provider && route.model === model
  const name = names.model(provider, model)
  return (
    <Pill className={css.model} active={active} aria-pressed={active} aria-label={t('advice.show', { name })} title={model} onClick={select}>
      {name}
    </Pill>
  )
}

/**
 * 渲染列表。选中的模型留在原位，切换时键盘焦点不会丢失。
 * @param props - 按依据分组的模型、选中的模型和回调。
 * @returns 列表；没有这样的模型时不渲染。
 */
export function AdvisedModelList({ advised, ...rest }: AdvisedModelListProps): ReactNode {
  const { names, t } = rest
  if (advised.length === 0) return null
  return (
    <div className={css.advice}>
      <h5 id="compaction-advised-models" className={css.title}>{t('advice.others')}</h5>
      <p className={css.hint}>{t('advice.others.hint')}</p>
      <ul className={css.rows} aria-labelledby="compaction-advised-models">
        {advised.map(({ provider, models, advice }) => {
          const { kind, text } = adviceText(t, advice)
          return (
            <li key={JSON.stringify([provider, advice])} className={css.text}>
              <span className={css.head}>
                <span className={css.provider}>{names.provider(provider)}</span>
                <Tag>{kind}</Tag>
              </span>
              <span className={css.reason}>
                {text}
                {' '}
                <SourceLink url={advice.source} t={t} />
              </span>
              <span className={css.models}>
                {models.map(model => <ModelButton key={model} provider={provider} model={model} {...rest} />)}
              </span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
