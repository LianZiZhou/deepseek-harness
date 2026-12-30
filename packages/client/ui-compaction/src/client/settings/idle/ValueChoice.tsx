/** One duration, size, or count of a rule: a menu of common values, and a field for any other one. */

import { useCallback, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, KeyboardEvent, ReactNode } from 'react'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from '../CompactAtChoice.module.css'
import { SelectMenu } from '../SelectMenu.tsx'
import { presetItems, valueLabel, type ValueField } from './labels.ts'
import { kindOf, valueProblem } from './limits.ts'
import type { IdleTranslate } from './locales.ts'

/** Menu rows that are not values; no stored value is spelled like them. */
const CUSTOM = 'custom'
const INHERIT = 'inherit'
const AUTO = 'auto'

/** Fields whose blank value lets the Host choose. */
const AUTOMATIC: ReadonlySet<ValueField> = new Set(['cacheLifetime', 'refreshLead', 'refreshFor', 'compactAfter'])

/** Example in the empty text field of each kind. */
const PLACEHOLDERS = {
  duration: 'placeholder.duration', size: 'placeholder.size', count: 'placeholder.count',
} as const

/** Props of {@link ValueChoice}. */
export interface ValueChoiceProps {
  /** Id of the menu button. */
  readonly id: string
  readonly field: ValueField
  /** What the value is for; names the controls. */
  readonly label: string
  /** The value the scope sets itself; `undefined` when it takes the inherited one. */
  readonly value: string | undefined
  /** What the scope follows without a value of its own; absent for the rule of every model. */
  readonly inherited?: string | undefined
  readonly disabled: boolean
  readonly describedBy: string
  readonly t: IdleTranslate
  /** Called with a valid value, or `undefined` to take the inherited one. */
  readonly onChange: (field: ValueField, value: string | undefined) => void
}

/** Text typed into the field, and the value it was typed over. */
interface Draft {
  readonly text: string
  readonly over: string | undefined
}

/**
 * Render the choice.
 * @param props - the value, what it falls back to, and the writer.
 * @returns the menu button, with the text field beside it for a value of the user's own.
 */
export function ValueChoice(props: ValueChoiceProps): ReactNode {
  const { id, field, label, value, inherited, disabled, describedBy, t, onChange } = props
  const [draft, setDraft] = useState<Draft | undefined>(undefined)
  /** Whether the field was left since the last keystroke; a value half typed is not called wrong. */
  const [settled, setSettled] = useState(true)
  const input = useRef<HTMLInputElement>(null)
  // A value that changed elsewhere replaces what was typed.
  if (draft !== undefined && draft.over !== value) setDraft(undefined)

  const presets = useMemo(() => presetItems(field, t), [field, t])
  const offered = value === undefined || value === '' || presets.some(preset => preset.id === value)
  const custom = draft !== undefined || !offered
  const text = draft?.text ?? value ?? ''
  const problem = settled ? valueProblem(field, text, t) : undefined
  const inheritLabel = inherited === undefined ? undefined : t('inherit', { value: valueLabel(field, inherited, t) })

  const items = useMemo((): MenuEntry[] => [
    ...inheritLabel === undefined ? [] : [{ id: INHERIT, label: inheritLabel }, { type: 'separator' as const, id: 'values' }],
    ...AUTOMATIC.has(field) ? [{ id: AUTO, label: t('auto') }] : [],
    ...presets,
    { type: 'separator', id: 'own' },
    { id: CUSTOM, label: t('custom') },
  ], [field, inheritLabel, presets, t])

  const select = useCallback((row: string): void => {
    setSettled(true)
    if (row === CUSTOM) {
      setDraft(current => current ?? { text: value ?? '', over: value })
      // The menu hands the keyboard back to its button first.
      setTimeout(() => {
        input.current?.focus()
        input.current?.select()
      })
      return
    }
    setDraft(undefined)
    if (row === INHERIT) onChange(field, undefined)
    else onChange(field, row === AUTO ? '' : row)
  }, [field, onChange, value])

  const type = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    setSettled(false)
    setDraft({ text: event.target.value, over: value })
  }, [value])

  const leave = useCallback((): void => {
    setSettled(true)
    const next = text.trim()
    if (valueProblem(field, next, t) !== undefined) return
    // A field left empty makes no choice, so the menu shows the value from before.
    if (next === '' || next === value) setDraft(undefined)
    else onChange(field, next)
  }, [field, onChange, t, text, value])

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      leave()
      return
    }
    if (event.key !== 'Escape' || draft === undefined) return
    // Escape gives the typed value up, and must not also close the settings.
    event.stopPropagation()
    setSettled(true)
    setDraft(undefined)
  }, [draft, leave])

  const errorId = `${id}-error`
  const chosen = value === undefined && inheritLabel !== undefined
    ? { row: INHERIT, label: inheritLabel }
    : { row: value || AUTO, label: valueLabel(field, value ?? '', t) }
  const shown = custom ? { row: CUSTOM, label: t('custom') } : chosen
  const invalid = problem !== undefined
  const fieldDescription = invalid ? errorId : describedBy
  return (
    <span className={css.choice}>
      <span className={css.controls}>
        {custom
          ? (
            <input
              ref={input}
              className={css.field}
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={text}
              placeholder={t(PLACEHOLDERS[kindOf(field)])}
              aria-label={t('field', { label })}
              aria-invalid={invalid || undefined}
              aria-describedby={fieldDescription}
              disabled={disabled}
              onChange={type}
              onBlur={leave}
              onKeyDown={onKeyDown}
            />
          )
          : null}
        <SelectMenu
          id={id}
          label={label}
          value={shown.label}
          items={items}
          selected={shown.row}
          disabled={disabled}
          describedBy={describedBy}
          onSelect={select}
        />
      </span>
      {problem === undefined ? null : <span id={errorId} className={css.error} role="alert">{problem}</span>}
    </span>
  )
}
