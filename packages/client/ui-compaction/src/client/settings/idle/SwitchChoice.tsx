/** One on/off field of a rule: a switch for every model, and a menu with the inherited value for a provider or model. */

import { useCallback, useMemo } from 'react'
import type { ReactNode } from 'react'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { SelectMenu } from '../SelectMenu.tsx'
import type { IdleTranslate } from './locales.ts'

const INHERIT = 'inherit'

/** Props of {@link SwitchChoice}. */
export interface SwitchChoiceProps {
  readonly id: string
  readonly label: string
  /** The value the scope sets itself; `undefined` when it takes the inherited one. */
  readonly value: boolean | undefined
  /** What the scope follows without a value of its own; absent for the rule of every model. */
  readonly inherited?: boolean | undefined
  readonly disabled: boolean
  readonly describedBy: string
  readonly t: IdleTranslate
  /** Called with the choice, or `undefined` to take the inherited one. */
  readonly onChange: (value: boolean | undefined) => void
}

/**
 * Render the control.
 * @param props - the value, what it falls back to, and the writer.
 * @returns the switch or the menu.
 */
export function SwitchChoice(props: SwitchChoiceProps): ReactNode {
  const { id, label, value, inherited, disabled, describedBy, t, onChange } = props
  const inherit = t('inherit', { value: t(inherited === true ? 'on' : 'off') })
  const items = useMemo(() => [
    { id: INHERIT, label: inherit },
    { type: 'separator' as const, id: 'values' },
    { id: 'on', label: t('on') },
    { id: 'off', label: t('off') },
  ], [inherit, t])
  const select = useCallback((row: string): void => { onChange(row === INHERIT ? undefined : row === 'on') }, [onChange])
  if (inherited === undefined) {
    return <Switch checked={value === true} label={label} disabled={disabled} describedBy={describedBy} onChange={onChange} />
  }
  const own = value === true ? 'on' : 'off'
  return (
    <SelectMenu
      id={id}
      label={label}
      value={value === undefined ? inherit : t(own)}
      items={items}
      selected={value === undefined ? INHERIT : own}
      disabled={disabled}
      describedBy={describedBy}
      onSelect={select}
    />
  )
}
