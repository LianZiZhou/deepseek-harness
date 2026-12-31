/** 正在编辑的层里没有用上的值：写明被哪一层盖住，并可把这一层提到最上面。 */
import type { ReactNode } from 'react'
import { GlyphButton, IconArrowBigUpOutlineRegular, PageNotice } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { DefaultsScope } from '@deepseek-ai/dsh-session-defaults/types'
import { layerShortName, sourceName, type Copy, type DefaultsCatalog } from './catalog.ts'
import { isEditable, sourceIcon, sourceKey } from './layers.ts'
import type { UnusedGroup } from './preview.ts'
import css from './SessionDefaultsPage.module.css'

/**
 * 画没有用上的值；全部用上时不画。
 * @param props.unused - 按盖住它的层归组的字段。
 * @param props.catalog - 页面目录。
 * @param props.onPick - 转到盖住它的层。
 * @param props.onRaise - 把正在编辑的层提到最上面；不能改或已在最上面时没有。
 * @param props.t - 文案。
 * @returns 提示条。
 */
export function Unused({ unused, catalog, onPick, onRaise, t }: {
  readonly unused: readonly UnusedGroup[]
  readonly catalog: DefaultsCatalog
  readonly onPick: (scope: DefaultsScope) => void
  readonly onRaise: (() => void) | undefined
  readonly t: Copy
}): ReactNode {
  if (unused.length === 0) return null
  const count = unused.reduce((sum, { fields }) => sum + fields.length, 0)
  return (
    <PageNotice tone="warning">
      <div className={css.stripText}>
        <span>{t('unused', { count })}</span>
        {unused.map(({ source, fields }) => {
          const { scope } = source
          const Icon = sourceIcon(source)
          return (
            <button key={sourceKey(source)} type="button" className={css.jump} disabled={!isEditable(scope)} onClick={() => { onPick(scope) }}>
              <Icon size={14} />
              {sourceName(source, catalog, t, layerShortName)}
              <span className={css.jumpFields}>{fields.map(field => t(`field.${field}`)).join(t('list.separator'))}</span>
            </button>
          )
        })}
      </div>
      {onRaise !== undefined && !unused.every(({ fixed }) => fixed === true) && <GlyphButton label={t('unused.raise')} onClick={onRaise}><IconArrowBigUpOutlineRegular size={16} /></GlyphButton>}
    </PageNotice>
  )
}
