/** One choice among a few cards, each with a picture of what it causes. */

import { useCallback } from 'react'
import type { ReactNode } from 'react'
import css from './ChoiceCards.module.css'

/** One card. */
export interface ChoiceCard<Value extends string> {
  readonly value: Value
  readonly label: string
  /** What the choice does. */
  readonly description: string
  /** 选之前需要知道的限制，例如被降低的大小或计价阶梯。 */
  readonly notes?: readonly string[]
  /** Estimated effect; absent without an estimate. */
  readonly effect?: string | undefined
  /** Picture of the effect, which the texts describe as well. */
  readonly figure?: ReactNode
}

/** Props of {@link ChoiceCards}. */
export interface ChoiceCardsProps<Value extends string> {
  /** Name of the radio group; unique on the page. */
  readonly name: string
  readonly label: string
  readonly cards: readonly ChoiceCard<Value>[]
  /** The chosen card; `undefined` when none matches. */
  readonly selected: Value | undefined
  readonly disabled: boolean
  readonly describedBy?: string | undefined
  readonly onChange: (value: Value) => void
}

function Card<Value extends string>({ card, name, selected, disabled, onChange }:
Pick<ChoiceCardsProps<Value>, 'name' | 'disabled' | 'onChange'> & { readonly card: ChoiceCard<Value>; readonly selected: boolean }): ReactNode {
  const { value, label, description, notes = [], effect, figure } = card
  const choose = useCallback((): void => { onChange(value) }, [onChange, value])
  const id = `${name}-${value}`
  return (
    <label className={css.card} data-choice={value} data-selected={selected || undefined} data-disabled={disabled || undefined}>
      <input
        type="radio"
        className={css.radio}
        name={name}
        value={value}
        checked={selected}
        disabled={disabled}
        aria-label={label}
        aria-describedby={id}
        onChange={choose}
      />
      {figure === undefined ? null : <span className={css.figure} aria-hidden="true">{figure}</span>}
      <span className={css.name}>{label}</span>
      <span id={id} className={css.texts}>
        <span className={css.description}>{description}</span>
        {notes.map(note => <span key={note} className={css.note}>{note}</span>)}
        {effect === undefined ? null : <span className={css.effect}>{effect}</span>}
      </span>
    </label>
  )
}

/**
 * Render the cards as one radio group.
 * @param props - the cards, the chosen one, and the writer.
 * @returns the group.
 */
export function ChoiceCards<Value extends string>(props: ChoiceCardsProps<Value>): ReactNode {
  const { name, label, cards, selected, disabled, describedBy, onChange } = props
  return (
    <div className={css.cards} role="radiogroup" aria-label={label} aria-describedby={describedBy}>
      {cards.map(card => (
        <Card key={card.value} card={card} name={name} selected={card.value === selected} disabled={disabled} onChange={onChange} />
      ))}
    </div>
  )
}
