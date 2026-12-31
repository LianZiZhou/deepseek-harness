/** 层的列表：从最高到最低，每一格是这一层给某个字段的值；拖动行改变优先次序。 */
import type { ReactNode } from 'react'
import {
  HintMark, IconArrowBigUpOutlineRegular, IconLayersOutlineRegular, OrderedRow, Tooltip, type RowOrder,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { DefaultsScope } from '@deepseek-ai/dsh-session-defaults/types'
import type { Copy } from './catalog.ts'
import type { Highlight } from './Composer.tsx'
import { FIELD_ICONS } from './fields.ts'
import { COMPOSER_FIELDS, LAYERS, type LayerField } from './layers.ts'
import { appliedSource, overriddenSources, type ComposerPreview, type LayerRow } from './preview.ts'
import css from './LayerStack.module.css'

/** 只显示数量的列。 */
const COUNTED: ReadonlySet<LayerField> = new Set(['promptPresets', 'skills', 'mcp'])

/** 层列表的属性。 */
export interface LayerStackProps {
  /** 各行按已经确定的次序排列；拖动中的结果只反映在 `preview` 里。 */
  readonly rows: readonly LayerRow[]
  readonly preview: ComposerPreview
  /** 要显示的列。 */
  readonly fields: readonly LayerField[]
  readonly order: RowOrder
  readonly editingKey: string
  readonly highlight: Highlight
  readonly onHighlight: (highlight: Highlight) => void
  readonly onPick: (scope: DefaultsScope) => void
  readonly t: Copy
}

/**
 * 画层的列表。
 * @param props - 各行、预览、拖动状态和回调。
 * @returns 表头和各行。
 */
export function LayerStack({ rows, preview, fields, order, editingKey, highlight, onHighlight, onPick, t }: LayerStackProps): ReactNode {
  return (
    <div className={css.stack} data-many={fields.length > COMPOSER_FIELDS.length || undefined}>
      <div className={css.header}>
        <span className={css.corner}>
          <IconArrowBigUpOutlineRegular size={14} aria-hidden="true" />
          {t('priority')}
          <HintMark label={t('order.about')} text={t('order.rule')} />
        </span>
        {fields.map((field) => {
          const Icon = FIELD_ICONS[field]
          return (
            <Tooltip key={field} label={t(`label.${field}`)} side="top" delayMs={300} portal>
              <span className={css.column} data-count={COUNTED.has(field) || undefined} data-lit={highlight.field === field || undefined}>
                <span className={css.wide}>{t(`field.${field}`)}</span>
                <span className={css.compact}><Icon size={14} /></span>
              </span>
            </Tooltip>
          )
        })}
      </div>
      <ul className={css.rows}>
        {rows.map(row => (
          <OrderedRow key={row.kind} id={row.kind} order={order} label={row.name} className={css.row}
            gripLabel={t('order.move', { layer: row.name })} gripHint={t('order.drag')}>
            <div className={css.cells} data-current={row.key === editingKey || undefined}
              onPointerEnter={() => { onHighlight(row.key === undefined ? {} : { key: row.key }) }}
              onPointerLeave={() => { onHighlight({}) }}>
              <LayerButton row={row} current={row.key === editingKey} onPick={onPick} t={t} />
              {fields.map(field => <LayerCell key={field} field={field} row={row} preview={preview} onPick={onPick} t={t} />)}
            </div>
          </OrderedRow>
        ))}
      </ul>
    </div>
  )
}

function LayerButton({ row: { kind, scope, name }, current, onPick, t }: {
  readonly row: LayerRow
  readonly current: boolean
  readonly onPick: (scope: DefaultsScope) => void
  readonly t: Copy
}): ReactNode {
  const Icon = LAYERS[kind].icon
  if (kind === 'default') {
    return (
      <span className={css.layer}>
        <Icon size={16} /><span className={css.name}>{name}</span><HintMark label={t('default.about')} text={t('default.hint')} />
      </span>
    )
  }
  return (
    <button type="button" className={css.layer} disabled={scope === undefined} aria-pressed={current}
      /* v8 ignore next -- 没有对象的层不能点。 */
      onClick={() => { if (scope !== undefined) onPick(scope) }}>
      <Icon size={16} /><span className={css.name}>{name}</span>
    </button>
  )
}

function LayerCell({ field, row, preview, onPick, t }: {
  readonly field: LayerField
  readonly row: LayerRow
  readonly preview: ComposerPreview
  readonly onPick: (scope: DefaultsScope) => void
  readonly t: Copy
}): ReactNode {
  const sources = preview.sources[field]
  // 层自己的值盖住它所选套装的值，所以优先显示层自己的。
  const given = sources.find(({ layerKey, via }) => layerKey === row.key && via !== undefined)
  const source = sources.find(({ key }) => key === row.key) ?? given
  const readOnly = row.kind === 'default'
  const count = COUNTED.has(field) || undefined
  if (source === undefined) {
    const unavailable = !readOnly && !LAYERS[row.kind].fields.includes(field)
    return <span className={css.cell} data-count={count}><span className={css.empty} data-unavailable={unavailable || undefined} /></span>
  }
  const covering = source.effect === 'overridden' ? appliedSource(sources) : undefined
  const value = source.text === '' ? t('startText.cleared') : source.text
  const described = describe(value, source.usable, covering?.layer, t)
  // 叠加的字段里，两者一起生效；图标说明套装也给了内容，提示里列出全部。
  const added = given !== source && given?.effect === 'applied' && source.effect === 'applied' ? given : undefined
  const label = source.via !== undefined ? t('value.kit', { value: described })
    : added === undefined ? described
      : [described, t('value.kit', { value: describe(added.text, added.usable, undefined, t) })].join(t('list.separator'))
  // 默认层的值只有盖住别的层时才按生效的值显示，否则保持不起眼。
  const plain = readOnly && (source.effect === 'overridden' || overriddenSources(sources).length === 0)
  const Icon = source.icon ?? FIELD_ICONS[field]
  return (
    <span className={css.cell} data-count={count}>
      <Tooltip label={label} side="top" delayMs={300} portal>
        <button type="button" className={css.value} data-effect={plain ? 'plain' : source.effect}
          data-gone={!source.usable || undefined} aria-disabled={readOnly || undefined}
          aria-label={t('field.named', { field: t(`label.${field}`), value: label })} onClick={() => { if (!readOnly) onPick(source.scope) }}>
          {(source.via !== undefined || added !== undefined) && <span className={css.kit}><IconLayersOutlineRegular size={12} /></span>}
          <span className={css.wide}>{source.text === '' ? value : source.short}</span>
          <span className={css.compact}><Icon size={14} /></span>
        </button>
      </Tooltip>
    </span>
  )
}

function describe(value: string, usable: boolean, covering: string | undefined, t: Copy): string {
  if (covering !== undefined) return t('value.overridden', { value, layer: covering })
  return usable ? value : t('value.unusable', { value })
}
