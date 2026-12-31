/** 来源标记：值来自哪一层、盖住了哪些层；点开可以看到每一层的值，并转到那一层。 */
import type { ReactNode } from 'react'
import { Menu, Tooltip, useMenuState, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { DefaultsScope } from '@deepseek-ai/dsh-session-defaults/types'
import type { Copy } from './catalog.ts'
import { sourceIcon } from './layers.ts'
import { appliedSource, overriddenSources, type ValueSource } from './preview.ts'
import css from './Composer.module.css'

/** 来源标记的属性。 */
export interface SourceMarkProps {
  /** 字段的名称。 */
  readonly label: string
  /** 这个字段的来源，从最低到最高。 */
  readonly sources: readonly ValueSource[]
  /** 正在编辑的层。 */
  readonly editing?: string | undefined
  /** 没有时来源只能查看。 */
  readonly onJump?: ((scope: DefaultsScope) => void) | undefined
  readonly t: Copy
}

/**
 * 画来源标记；值来自默认层且没有盖住别的层时不画。
 * @param props - 字段、来源和跳转回调。
 * @returns 标记和它的菜单。
 */
export function SourceMark({ label, sources, editing, onJump, t }: SourceMarkProps): ReactNode {
  const menu = useMenuState((key) => {
    const source = sources.find(entry => entry.key === key)
    /* v8 ignore next -- 菜单只列出这些来源。 */
    if (source !== undefined) onJump?.(source.scope)
  })
  const top = appliedSource(sources)
  const covered = overriddenSources(sources)
  if (top === undefined || (top.scope.kind === 'default' && covered.length === 0)) return null
  const Icon = sourceIcon(top)
  const origin = covered.length === 0
    ? t('source.from', { layer: top.layer })
    : t('source.over', { layer: top.layer, layers: covered.map(({ layer }) => layer).join(t('list.separator')) })
  const items = sources.toReversed().map((source): MenuEntry => {
    const LayerIcon = sourceIcon(source)
    return {
      id: source.key,
      icon: <LayerIcon size={16} />,
      disabled: source.scope.kind === 'default',
      label: <TraceLabel name={source.layer} value={source.text} effect={source.effect} />,
    }
  })
  return (
    <Menu open={menu.open} portal autoFocus align="end" items={items} selectedIds={[top.key]} onSelect={menu.select} onClose={menu.close}
      anchor={(
        <Tooltip label={origin} side="top" delayMs={300} portal disabled={menu.open}>
          <button type="button" className={css.mark} data-own={top.key === editing || undefined} aria-haspopup="menu" aria-expanded={menu.open}
            aria-label={t('field.named', { field: label, value: origin })} onClick={menu.toggle}>
            <Icon size={14} />
            {covered.length > 0 && <span className={css.over} />}
          </button>
        </Tooltip>
      )} />
  )
}

/**
 * 菜单里名称在左、值在右的一行。
 * @param props.name - 层或操作的名称。
 * @param props.value - 值。
 * @param props.effect - 被盖住的值带删除线。
 * @returns 行内容。
 */
export function TraceLabel({ name, value, effect }: {
  readonly name: string
  readonly value: string
  readonly effect?: ValueSource['effect']
}): ReactNode {
  return (
    <span className={css.traceRow}>
      <span className={css.traceName}>{name}</span>
      <span className={css.traceValue} data-effect={effect}>{value}</span>
    </span>
  )
}
