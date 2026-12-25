/** 选中模型的参考依据：每条写明类别、说明和来源，能直接用作阈值的带应用按钮。 */

import { useCallback } from 'react'
import type { ReactNode } from 'react'
import { ADVICE_CHECKED, type SizeAdvice } from '@deepseek-ai/dsh-compaction-insights/model-advice'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CompactionSettingsTranslate } from '../locales.ts'
import { sameSize, sizeLabel } from '../sizes.ts'
import { adviceText } from './advice.ts'
import { SourceLink } from './SourceLink.tsx'
import { UseSizeButton } from './UseSizeButton.tsx'
import css from './SizeAdviceList.module.css'

/** {@link SizeAdviceList} 的属性。 */
export interface SizeAdviceListProps {
  readonly advice: readonly SizeAdvice[]
  /** 这个模型自己的大小；没有时为 `''`。 */
  readonly own: string
  /** 模型名称。 */
  readonly name: string
  readonly disabled: boolean
  readonly t: CompactionSettingsTranslate
  readonly onUse: (size: string) => void
}

function AdviceRow({ advice, own, name, disabled, t, onUse }: Omit<SizeAdviceListProps, 'advice'> & { readonly advice: SizeAdvice }): ReactNode {
  const use = useCallback((): void => { onUse(advice.size) }, [advice.size, onUse])
  const { kind, text, usable } = adviceText(t, advice)
  const size = sizeLabel(advice.size)
  return (
    <li className={css.row}>
      <span className={css.text}>
        <span className={css.head}>
          <span className={css.size}>{size}</span>
          <Tag>{kind}</Tag>
        </span>
        <span className={css.reason}>
          {text}
          {' '}
          <SourceLink url={advice.source} t={t} />
        </span>
      </span>
      {usable
        ? <UseSizeButton size={size} name={name} used={sameSize(own, advice.size)} disabled={disabled} t={t} onUse={use} />
        : null}
    </li>
  )
}

/**
 * 渲染依据列表。
 * @param props - 依据、模型当前的大小和写入函数。
 * @returns 列表；没有收录依据时说明这一点。
 */
export function SizeAdviceList({ advice, ...row }: SizeAdviceListProps): ReactNode {
  const { t } = row
  return (
    <div className={css.advice}>
      <h5 id="compaction-advice" className={css.title}>{t('advice.title')}</h5>
      <p className={css.hint}>{advice.length === 0 ? t('advice.none') : t('advice.hint', { date: ADVICE_CHECKED })}</p>
      {advice.length === 0
        ? null
        : (
          <ul className={css.rows} aria-labelledby="compaction-advice">
            {advice.map(entry => <AdviceRow key={JSON.stringify([entry.reason, entry.size, entry.source])} advice={entry} {...row} />)}
          </ul>
        )}
    </div>
  )
}
