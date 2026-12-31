/** 聊天框外观的编辑器：给一个套装设会话模式、权限、模型、推理强度和开场文字；没有设的字段沿用。 */
import { useCallback, type ReactNode } from 'react'
import type { FactoryComponentPropsOf } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionDefaultsView, StartText } from '@deepseek-ai/dsh-session-defaults/types'
import type { DefaultsCatalog } from './catalog.ts'
import { StartTextArea, StartTextMode } from './Composer.tsx'
import { ComposerFrame, FieldMenu } from './ComposerParts.tsx'
import { FIELDS, type FieldPlace } from './fields.ts'
import { COMPOSER_FIELDS, type ComposerField } from './layers.ts'
import { useCatalog } from './use-catalog.ts'
import css from './Composer.module.css'

/** 编辑器的完整属性。 */
export type KitComposerProps = FactoryComponentPropsOf<'sessionDefaults.kitComposer'>

const NO_GROUPS: SessionDefaultsView['groups'] = []
const MENU_FIELDS = COMPOSER_FIELDS.filter(field => FIELDS[field].place !== 'text')

/**
 * 画套装的聊天框编辑器。
 * @param props - 套装自己的值、引用的套装给出的值和回调。
 * @returns 聊天框。
 */
export function KitComposer(props: KitComposerProps): ReactNode {
  const { values, inherited, disabled, onChange, t } = props
  const catalog = useCatalog(props, NO_GROUPS)
  const write = useCallback((startText: StartText | undefined): void => {
    const { startText: _previous, ...others } = values
    onChange(startText === undefined ? others : { ...others, startText })
  }, [onChange, values])
  const controls = (place: FieldPlace): ReactNode => MENU_FIELDS
    .filter(field => FIELDS[field].place === place)
    .map(field => <KitField key={field} {...props} field={field} catalog={catalog} />)
  const { startText } = values
  const lower = startText?.mode === 'replace' ? '' : inherited.startText?.text ?? ''
  return (
    <ComposerFrame above={controls('above')} start={controls('start')} end={controls('end')} text={(
      <div className={css.draft}>
        {lower !== '' && <div className={css.segment}><span className={css.segmentText} data-inherited="">{lower}</span></div>}
        <div className={css.segment}>
          <StartTextArea value={startText} disabled={disabled} onChange={write} t={t} />
          {/* 只在写了文字，或者有引用来的文字可以清除时，才需要选择叠加方式。 */}
          {(startText !== undefined || lower !== '') && <StartTextMode value={startText} disabled={disabled} onChange={write} t={t} />}
        </div>
      </div>
    )} />
  )
}

function KitField({ field, catalog, values, inherited, disabled, onChange, confirmPermission, t }: KitComposerProps & {
  readonly field: ComposerField
  readonly catalog: DefaultsCatalog
}): ReactNode {
  const spec = FIELDS[field]
  const route = values.model ?? inherited.model
  const own = spec.idOf(values)
  const lower = spec.idOf(inherited)
  const shown = own ?? lower
  const choices = spec.choices(catalog, route)
  const choose = useCallback((id: string | undefined): void => {
    const apply = (): void => {
      const { [field]: _previous, ...others } = values
      onChange(id === undefined ? others : { ...others, ...spec.valuesOf(id) })
    }
    if (field !== 'permission' || id === undefined) apply()
    else void confirmPermission(id).then((confirmed) => { if (confirmed) apply() })
  }, [confirmPermission, field, onChange, spec, values])
  const unset = spec.glyph ? { text: t('inherit'), short: t('inherit'), usable: true } : undefined
  const name = shown === undefined ? unset : spec.nameOf(shown, catalog, route)
  // 选定的模型没有可选的强度，也没有设过强度时，不显示这个控件。
  if (shown === undefined && choices.every(group => group.choices.length === 0)) return null
  return (
    <span className={css.seat} data-field={field}>
      <FieldMenu field={field} shown={name} muted={own === undefined}
        choices={choices} selected={own} inherited={lower === undefined ? '' : spec.nameOf(lower, catalog, route).text}
        disabled={disabled} onChoose={choose} t={t} />
    </span>
  )
}
