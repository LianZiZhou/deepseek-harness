/** Input components. A control shows the user's edit at once and returns to the program's value when that is published. */
import { useCallback, useId, useMemo, useRef, useState, type ChangeEvent, type CSSProperties, type ReactNode } from 'react'
import {
  Button, Checkbox, IconChevronDownOutlineRegular, Input, Menu, SegmentedControl, Switch,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS } from '../locales.ts'
import { choicesOf, handlerOf, numberOf, textOf, type Attributes } from './props.ts'
import css from './AnswerUi.module.css'

/** Deliver a control event; settles once the changed interface is shown. */
export type Fire = (handler: string, value?: unknown) => Promise<void>

interface ControlProps {
  readonly attributes: Attributes
  readonly fire: Fire
}

/**
 * Keep one edit on screen until the program answered the latest one.
 * @param attributes - attributes of the control.
 * @param fire - delivers the edit.
 * @param name - attribute that holds the handler.
 * @returns the edit still on its way, and the function that makes one; `sent` replaces the value the program receives.
 */
export function useEdit<Value>(attributes: Attributes, fire: Fire, name = 'onChange'): {
  readonly edit: Value | undefined
  readonly change: (value: Value, sent?: unknown) => void
} {
  const [edit, setEdit] = useState<{ readonly value: Value }>()
  const latest = useRef(0)
  const handler = handlerOf(attributes[name])
  const change = useCallback((value: Value, sent: unknown = value): void => {
    if (handler === undefined) return
    const turn = ++latest.current
    setEdit({ value })
    void fire(handler, sent).then(() => { if (turn === latest.current) setEdit(undefined) })
  }, [fire, handler])
  return { edit: edit?.value, change }
}

const isPrefix = (unit: string): boolean => /^\p{Sc}$/u.test(unit)

/** Write a number with its unit where readers expect it. */
function withUnit(value: number, unit: string): string {
  const text = value.toLocaleString(undefined, { maximumFractionDigits: 6 })
  if (unit === '') return text
  return isPrefix(unit) ? unit + text : text + (/^[a-z]/i.test(unit) ? ' ' : '') + unit
}

/* v8 ignore start -- the stylesheet defines both classes */
const INPUT_CLASS = css.input ?? ''
const CHOICE_CLASS = css.choice ?? ''
/* v8 ignore stop */
/** Rows a drop-down list shows before it scrolls. */
const MAX_MENU_ROWS = 8

/** Show a control's label, unless the program gave none. */
function Label({ text, htmlFor, id }: { readonly text: string; readonly htmlFor?: string; readonly id?: string }) {
  if (text === '') return null
  return htmlFor === undefined ? <span id={id} className={css.fieldLabel}>{text}</span>
    : <label id={id} htmlFor={htmlFor} className={css.fieldLabel}>{text}</label>
}

function StepIcon({ path }: { readonly path: string }) {
  return <svg width={14} height={14} viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth={1.2} strokeLinecap="round" aria-hidden>
    <path d={path} /></svg>
}

/**
 * Render a slider with its label, its current value, and a button at each end for one step.
 * @param props - `label`, `min`, `max`, `step`, `unit`, `value`, and `onChange`; `t` names the buttons.
 * @returns the control.
 */
export function SliderControl({ attributes, fire, t }: ControlProps & { readonly t: PropsLocale<typeof NS>['t'] }) {
  const id = useId()
  const { edit, change } = useEdit<number>(attributes, fire)
  const min = numberOf(attributes.min) ?? 0
  const max = Math.max(min, numberOf(attributes.max) ?? 100)
  const value = Math.min(max, Math.max(min, edit ?? numberOf(attributes.value) ?? min))
  const onChange = useCallback((event: ChangeEvent<HTMLInputElement>): void => { change(event.target.valueAsNumber) }, [change])
  const step = Math.abs(numberOf(attributes.step) ?? 1) || 1
  /** Move to the next step in a direction; the tolerance and the rounding absorb the error of steps such as 0.1. */
  const move = (direction: 1 | -1): void => {
    const steps = (value - min) / step
    const next = direction > 0 ? Math.floor(steps + 1e-9) + 1 : Math.ceil(steps - 1e-9) - 1
    change(Math.min(max, Math.max(min, Number((min + next * step).toPrecision(12)))))
  }
  const label = textOf(attributes.label)
  const text = withUnit(value, textOf(attributes.unit))
  const style = useMemo(() => ({ '--answer-ui-fill': `${max === min ? 0 : (value - min) / (max - min) * 100}%` }) as CSSProperties, [value, min, max])
  return <div className={css.field}>
    <Label text={label} htmlFor={id} />
    <div className={css.track}>
      <button type="button" className={css.step} tabIndex={-1} aria-label={t('decrease', { label })} disabled={value <= min}
        onClick={() => { move(-1) }}><StepIcon path="M3 7h8" /></button>
      <input id={id} type="range" className={css.slider} min={min} max={max} step={step} value={value}
        aria-valuetext={text} style={style} onChange={onChange} />
      <button type="button" className={css.step} tabIndex={-1} aria-label={t('increase', { label })} disabled={value >= max}
        onClick={() => { move(1) }}><StepIcon path="M3 7h8M7 3v8" /></button>
    </div>
    <output htmlFor={id} className={css.fieldValue}>{text}</output>
  </div>
}

/**
 * Render a number box. Unfinished text such as `1.` stays until the box loses focus.
 * @param props - `label`, `unit`, `min`, `max`, `step`, `value`, and `onChange`.
 * @returns the control.
 */
export function NumberControl({ attributes, fire }: ControlProps) {
  const id = useId()
  const [draft, setDraft] = useState<string>()
  const handler = handlerOf(attributes.onChange)
  const onChange = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    setDraft(event.target.value)
    const value = numberOf(event.target.value)
    if (value !== undefined && handler !== undefined) void fire(handler, value)
  }, [fire, handler])
  const onBlur = useCallback((): void => { setDraft(undefined) }, [])
  const unit = textOf(attributes.unit)
  return <div className={css.field}>
    <Label text={textOf(attributes.label)} htmlFor={id} />
    <div className={css.number} data-prefix={isPrefix(unit) || undefined}>
      <Input id={id} className={INPUT_CLASS} inputMode="decimal" value={draft ?? textOf(attributes.value)} onChange={onChange} onBlur={onBlur} />
      {unit !== '' && <span>{unit}</span>}
    </div>
  </div>
}

/**
 * Render a text box.
 * @param props - `label`, `placeholder`, `value`, and `onChange`.
 * @returns the control.
 */
export function TextControl({ attributes, fire }: ControlProps) {
  const id = useId()
  const { edit, change } = useEdit<string>(attributes, fire)
  const onChange = useCallback((event: ChangeEvent<HTMLInputElement>): void => { change(event.target.value) }, [change])
  return <div className={css.field}>
    <Label text={textOf(attributes.label)} htmlFor={id} />
    <Input id={id} className={INPUT_CLASS} placeholder={textOf(attributes.placeholder)}
      value={edit ?? textOf(attributes.value)} onChange={onChange} />
  </div>
}

/** The choices of a control and the id of the selected one. */
function useChoices({ attributes, fire }: ControlProps) {
  const choices = useMemo(() => choicesOf(attributes.options), [attributes.options])
  const { edit, change } = useEdit<string>(attributes, fire)
  const selected = edit ?? choices.find(choice => Object.is(choice.value, attributes.value))?.id
    ?? choices.find(choice => textOf(choice.value) === textOf(attributes.value))?.id ?? ''
  const choose = useCallback((id: string): void => {
    change(id, choices.find(choice => choice.id === id)?.value)
  }, [choices, change])
  return { choices, selected, choose }
}

/**
 * Render a drop-down list.
 * @param props - `label`, `options`, `value`, and `onChange`.
 * @returns the control.
 */
export function SelectControl(props: ControlProps) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const { choices, selected, choose } = useChoices(props)
  const items = useMemo(() => choices.map(({ id: item, label }) => ({ id: item, label })), [choices])
  const toggle = useCallback((): void => { setOpen(shown => !shown) }, [])
  const close = useCallback((): void => { setOpen(false) }, [])
  const onSelect = useCallback((item: string): void => {
    setOpen(false)
    choose(item)
  }, [choose])
  return <div className={css.field}>
    <Label text={textOf(props.attributes.label)} id={`${id}-label`} />
    <Menu className={CHOICE_CLASS} open={open} onClose={close} portal align="end" minWidthFromAnchor maxVisibleRows={MAX_MENU_ROWS}
      selectedId={selected} items={items} onSelect={onSelect}
      anchor={<button id={id} type="button" className={css.select} aria-labelledby={`${id}-label ${id}`} aria-haspopup="menu" aria-expanded={open}
        onClick={toggle}>
        <span>{choices.find(choice => choice.id === selected)?.label}</span><IconChevronDownOutlineRegular size={16} /></button>} />
  </div>
}

/**
 * Render choices side by side, as tabs or as a labeled choice.
 * @param props - `label`, `options`, `value`, and `onChange`.
 * @returns the control.
 */
export function SegmentedChoice(props: ControlProps) {
  const id = useId()
  const { choices, selected, choose } = useChoices(props)
  const options = useMemo(() => choices.map(({ id: value, label }) => ({ value, label })), [choices])
  const label = textOf(props.attributes.label)
  if (options.length < 2) return null
  return <div className={css.field}>
    <Label text={label} />
    <SegmentedControl id={id} className={css.segments} label={label} value={selected} options={options} onChange={choose} />
  </div>
}

/**
 * Render an on/off control.
 * @param props - `label`, `checked`, `onChange`, and `box` for the check-box form.
 * @returns the control.
 */
export function ToggleControl({ attributes, fire, box }: ControlProps & { readonly box: boolean }) {
  const { edit, change } = useEdit<boolean>(attributes, fire)
  const checked = edit ?? Boolean(attributes.checked ?? attributes.value)
  const label = textOf(attributes.label)
  const onChange = useCallback((next: boolean): void => { change(next) }, [change])
  if (box) return <div className={css.check}><Checkbox checked={checked} label={label} onChange={onChange} /></div>
  return <div className={css.field}><Label text={label} />
    <span className={css.fieldValue}><Switch checked={checked} label={label} onChange={onChange} /></span></div>
}

/**
 * Render a button.
 * @param props - `label` when there is no content, `variant`, `disabled`, and `onClick`.
 * @returns the control.
 */
export function ButtonControl({ attributes, fire, children }: ControlProps & { readonly children: ReactNode }) {
  const handler = handlerOf(attributes.onClick)
  /* v8 ignore next -- a button without a handler is disabled */
  const onClick = useCallback((): void => { if (handler !== undefined) void fire(handler) }, [fire, handler])
  return <Button size="sm" variant={attributes.variant === 'primary' ? 'primary' : 'outline'} disabled={handler === undefined || attributes.disabled === true}
    onClick={onClick}>{children ?? textOf(attributes.label)}</Button>
}
