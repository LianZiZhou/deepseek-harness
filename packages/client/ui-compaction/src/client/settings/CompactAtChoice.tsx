/**
 * The compact-at choice: a menu of common sizes and shares of the window, and a field for any other
 * size. The settings page and the provider pages use the same one.
 */

import { useCallback, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, KeyboardEvent, ReactNode } from 'react'
import clsx from 'clsx'
import { parseCompactAt } from '@deepseek-ai/dsh-compaction/compact-at'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CompactionSettingsTranslate } from './locales.ts'
import { SelectMenu } from './SelectMenu.tsx'
import { isBlank, offeredSizes, PERCENT_PRESETS, presetOf, sizeLabel } from './sizes.ts'
import css from './CompactAtChoice.module.css'

/** Menu row that opens the field; no size starts with a letter. */
const CUSTOM = 'custom'

/** Props of {@link CompactAtChoice}. */
export interface CompactAtChoiceProps {
  /** Id of the menu button. */
  readonly id: string
  /** What the size is for; names the controls. */
  readonly label: string
  /** The stored or staged size; blank makes no choice. */
  readonly value: string
  /** The menu row that makes no choice, such as "Default". */
  readonly inherit: string
  readonly disabled: boolean
  /** Report every keystroke. Without it, a typed size is reported when it is valid and the field is left or Enter is pressed. */
  readonly live?: boolean
  /** Draw the button without a fill, for a table. */
  readonly quiet?: boolean
  /** 是否提供只适合大窗口模型的大小；只在控件对应一个已知的大窗口模型时设置。 */
  readonly large?: boolean
  /** Id of the text that explains the choice. */
  readonly describedBy?: string | undefined
  readonly t: CompactionSettingsTranslate
  /** Called with the chosen size, or `''` for no choice. */
  readonly onChange: (value: string) => void
}

/** Text typed into the field, and the value it was typed over. */
interface Draft {
  readonly text: string
  readonly over: string
}

/**
 * Render the choice.
 * @param props - the size, its label, and the writer.
 * @returns the menu button, with the field beside it for a size of the user's own.
 */
export function CompactAtChoice(props: CompactAtChoiceProps): ReactNode {
  const { id, label, value, inherit, disabled, live = false, quiet = false, large = false, describedBy, t, onChange } = props
  const [draft, setDraft] = useState<Draft | undefined>(undefined)
  /** Whether the field was left since the last keystroke; a size half typed is not called wrong. */
  const [settled, setSettled] = useState(true)
  const field = useRef<HTMLInputElement>(null)
  // A value that changed elsewhere, such as by a discard, replaces what was typed.
  if (draft !== undefined && draft.over !== value) setDraft(undefined)
  const preset = presetOf(value)
  const custom = draft !== undefined || (!isBlank(value) && preset === undefined)
  const text = draft?.text ?? value
  const invalid = parseCompactAt(text) === null

  const items = useMemo((): MenuEntry[] => [
    { id: '', label: inherit },
    { type: 'label', id: 'sizes', text: t('compactAt.sizes') },
    ...offeredSizes(large, preset).map(size => ({ id: size, label: sizeLabel(size) })),
    { type: 'label', id: 'percents', text: t('compactAt.percents') },
    ...PERCENT_PRESETS.map(percent => ({ id: percent, label: percent })),
    { type: 'separator', id: 'own' },
    { id: CUSTOM, label: t('compactAt.custom') },
  ], [inherit, large, preset, t])

  const select = useCallback((next: string): void => {
    setSettled(true)
    if (next !== CUSTOM) {
      setDraft(undefined)
      if (next !== value) onChange(next)
      return
    }
    setDraft(current => current ?? { text: value, over: value })
    // The menu hands the keyboard back to its button first.
    setTimeout(() => {
      field.current?.focus()
      field.current?.select()
    })
  }, [onChange, value])

  const type = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    const next = event.target.value
    setSettled(false)
    setDraft({ text: next, over: live ? next : value })
    if (live) onChange(next)
  }, [live, onChange, value])

  const leave = useCallback((): void => {
    setSettled(true)
    if (parseCompactAt(text) === null) return
    // A field left empty makes no choice, which the menu shows.
    if (text.trim() === '') setDraft(undefined)
    if (!live && text.trim() !== value) onChange(text.trim())
  }, [live, onChange, text, value])

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      leave()
      return
    }
    if (event.key !== 'Escape' || live || draft === undefined) return
    // Escape gives the typed size up, and must not also close the surface around the field.
    event.stopPropagation()
    setSettled(true)
    setDraft(undefined)
  }, [draft, leave, live])

  const errorId = `${id}-error`
  const failed = invalid && settled
  const fieldDescribedBy = failed ? errorId : describedBy
  // The menu shows a typed size as "Custom", an offered one by its label, and no choice as the inherited one.
  const offered = preset === undefined ? { row: '', label: inherit } : { row: preset, label: sizeLabel(preset) }
  const choice = custom ? { row: CUSTOM, label: t('compactAt.custom') } : offered
  return (
    <span className={css.choice}>
      <span className={css.controls}>
        {custom
          ? (
            <input
              ref={field}
              className={clsx(css.field, quiet && css.small)}
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={text}
              placeholder={t('compactAt.placeholder')}
              aria-label={t('compactAt.field', { label })}
              aria-invalid={failed || undefined}
              aria-describedby={fieldDescribedBy}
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
          value={choice.label}
          items={items}
          selected={choice.row}
          disabled={disabled}
          quiet={quiet}
          bare={quiet && custom}
          describedBy={describedBy}
          onSelect={select}
        />
      </span>
      {failed ? <span id={errorId} className={css.error} role="alert">{t('compactAt.invalid')}</span> : null}
    </span>
  )
}
