/**
 * Folded groups of the pi-ai request settings of one provider: reasoning, connection and headers, model defaults,
 * image limits, and compatibility switches. Every field left alone keeps the default shown in it.
 */

import { Fragment, useCallback, useId, useMemo, useState } from 'react'
import type { ChangeEvent, ReactNode } from 'react'
import { Button, IconChevronRightOutlineRegular, IconPlusOutlineRegular, IconTrashOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { INPUT_CHOICES, numberText, parseNumberText, REQUEST_OPTION_GROUPS } from './request-options.ts'
import type { CompatSwitch, NumberFormat, RequestOption, RequestOptionGroup, RequestOptionsSchema } from './request-options.ts'
import type { ModelsKey } from './locales.ts'
import styles from './ModelsSection.module.css'
import css from './RequestOptions.module.css'

/** Section copy lookup. */
type Translate = (key: ModelsKey) => string

/** Writes one field of the drafted profile; `undefined` returns it to its default. */
export type SetProfileField = (path: readonly string[], value: unknown) => void

/** Props of {@link OptionGroup}. */
export interface OptionGroupProps {
  /** Id reported to `onToggle`. */
  id: string
  /** Heading text. */
  title: string
  /** Number of fields the user has set; zero shows none. */
  changed: number
  /** Whether the group is unfolded. */
  open: boolean
  /** Called with the group's id and the requested state. */
  onToggle: (id: string, open: boolean) => void
  /** Section copy. */
  t: Translate
  /** The group's fields; they stay mounted while folded. */
  children: ReactNode
}

/**
 * Render one folded group of settings with the number of changed fields on its heading.
 * @param props - heading, state, and fields.
 * @returns the group.
 */
export function OptionGroup({ id, title, changed, open, onToggle, t, children }: OptionGroupProps): ReactNode {
  const body = useId()
  return (
    <section className={css.group} aria-label={title}>
      <button type="button" className={css.head} aria-expanded={open} aria-controls={body} onClick={() => { onToggle(id, !open) }}>
        <span className={css.title}>{title}</span>
        {changed === 0 ? null : <span className={css.changed}>{t('optionsChanged').replace('{count}', () => String(changed))}</span>}
        <span className={css.chevron} aria-hidden="true"><IconChevronRightOutlineRegular size={14} /></span>
      </button>
      <div id={body} className={css.body} hidden={!open}>{children}</div>
    </section>
  )
}

/** A numeric field that keeps the typed text, such as `1.` or `256K`, while it is edited. */
function NumberField({ label, value, inherited, format, invalid, disabled, t, onChange }: {
  label: string
  value: unknown
  inherited: unknown
  format: NumberFormat
  invalid: boolean
  disabled: boolean
  t: Translate
  onChange: (next: number | string | undefined) => void
}): ReactNode {
  const id = useId()
  const [typed, setTyped] = useState('')
  // The text is shown only while it still means the drafted value, so a reset or a reload replaces it.
  const text = parseNumberText(typed, format) === value ? typed : numberText(value, format)
  const change = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    setTyped(event.target.value)
    onChange(parseNumberText(event.target.value, format))
  }, [format, onChange])
  return (
    <div className={css.field}>
      <label className={css.label} htmlFor={id}>{label}</label>
      <span className={css.control}>
        <input
          id={id}
          className={`${styles['input']} ${css.number}`}
          data-unit={format.unit === undefined ? undefined : true}
          type="text"
          inputMode={format.compact === true ? 'text' : 'decimal'}
          value={text}
          placeholder={numberText(inherited, format) || t('optionAutomatic')}
          aria-invalid={invalid}
          aria-describedby={invalid ? `${id}-error` : undefined}
          disabled={disabled}
          onChange={change}
        />
        {format.unit === undefined ? null : <span className={css.unit}>{t(format.unit)}</span>}
      </span>
      {invalid ? <p id={`${id}-error`} className={`${styles['error']} ${css.error}`}>{t('optionInvalid')}</p> : null}
    </div>
  )
}

/** A camel-case key that may wrap before each of its words. */
function wrappingKey(key: string): ReactNode[] {
  return key.split(/(?=[A-Z])/).map((word, index) => <Fragment key={index}>{index === 0 ? null : <wbr />}{word}</Fragment>)
}

/** A field with fixed choices; the empty choice is the default. */
function ChoiceField({ label, value, defaultLabel, choices, mono = false, disabled, onChange }: {
  label: string
  value: string
  defaultLabel: string
  choices: readonly { readonly value: string; readonly label: string }[]
  /** Whether the label is a configuration key. */
  mono?: boolean
  disabled: boolean
  onChange: (next: string | undefined) => void
}): ReactNode {
  const id = useId()
  return (
    <div className={css.field}>
      <label className={css.label} data-mono={mono || undefined} htmlFor={id}>{mono ? wrappingKey(label) : label}</label>
      <span className={css.control}>
        <select
          id={id}
          className={`${styles['input']} ${styles['selectInput']}`}
          value={value}
          disabled={disabled}
          onChange={(event) => { onChange(event.target.value === '' ? undefined : event.target.value) }}
        >
          <option value="">{defaultLabel}</option>
          {choices.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
        </select>
      </span>
    </div>
  )
}

/** One header being edited; a row without a name is not stored yet. */
interface HeaderRow {
  readonly name: string
  readonly value: string
}

/** The stored dict of the edited rows. */
function headersOf(rows: readonly HeaderRow[]): Record<string, string> | undefined {
  const named = rows.filter(row => row.name.trim().length > 0)
  return named.length === 0 ? undefined : Object.fromEntries(named.map(row => [row.name.trim(), row.value]))
}

/** Props of {@link HeadersField}. */
export interface HeadersFieldProps {
  /** The drafted headers, by name. */
  value: unknown
  /** Disable edits. */
  disabled: boolean
  /** Section copy. */
  t: Translate
  /** Called with the path `headers` and the new headers. */
  onChange: SetProfileField
}

/**
 * Render request headers as name and value rows.
 * @param props - the drafted headers and the change callback.
 * @returns the rows with their add action.
 */
export function HeadersField({ value, disabled, t, onChange }: HeadersFieldProps): ReactNode {
  const stored = useMemo((): HeaderRow[] => typeof value === 'object' && value !== null
    ? Object.entries(value).map(([name, text]) => ({ name, value: String(text) }))
    : [], [value])
  const [edited, setEdited] = useState<readonly HeaderRow[]>([])
  // Unnamed and repeated rows exist only here; the rows are kept while they still mean the drafted headers.
  const rows = JSON.stringify(headersOf(edited)) === JSON.stringify(headersOf(stored)) ? edited : stored
  const write = (next: readonly HeaderRow[]): void => {
    setEdited(next)
    onChange(['headers'], headersOf(next))
  }
  const add = useCallback((): void => { setEdited([...rows, { name: '', value: '' }]) }, [rows])
  const patch = (index: number, change: Partial<HeaderRow>): void => {
    write(rows.map((row, position) => position === index ? { ...row, ...change } : row))
  }
  return (
    <div className={css.headers} role="group" aria-label={t('optionHeaders')}>
      <span className={css.label}>{t('optionHeaders')}</span>
      {rows.map((row, index) => (
        <div key={index} className={css.header}>
          <input
            className={styles['input']}
            type="text"
            value={row.name}
            placeholder={t('optionHeaderName')}
            aria-label={t('optionHeaderName')}
            disabled={disabled}
            onChange={(event) => { patch(index, { name: event.target.value }) }}
          />
          <input
            className={styles['input']}
            type="text"
            value={row.value}
            placeholder={t('optionHeaderValue')}
            aria-label={t('optionHeaderValue')}
            disabled={disabled}
            onChange={(event) => { patch(index, { value: event.target.value }) }}
          />
          <button
            type="button"
            className={`${styles['iconButton']} ${styles['iconButtonDanger']}`}
            aria-label={t('optionHeaderRemove')}
            title={t('optionHeaderRemove')}
            disabled={disabled}
            onClick={() => { write(rows.filter((_, position) => position !== index)) }}
          >
            <IconTrashOutlineRegular size={14} />
          </button>
        </div>
      ))}
      <Button
        size="sm"
        variant="outline"
        className={css.addHeader}
        icon={<IconPlusOutlineRegular size={12} />}
        disabled={disabled}
        onClick={add}
      >
        {t('optionHeaderAdd')}
      </Button>
    </div>
  )
}

/** Props of {@link RequestOptions}. */
export interface RequestOptionsProps {
  /** The drafted user layer of the profile. */
  draft: Readonly<Record<string, unknown>>
  /** Schema reads over the profile. */
  schema: RequestOptionsSchema
  /** Drafted fields that cannot be saved, by dotted path. */
  invalid: ReadonlySet<string>
  /** Compatibility switches the route's models read. */
  compatSwitches: readonly string[]
  /** Section copy. */
  t: Translate
  /** Disable edits. */
  disabled: boolean
  /** Ids of the unfolded groups. */
  open: ReadonlySet<string>
  /** Called with a group's id and its requested state. */
  onToggle: (id: string, open: boolean) => void
  /** Write one field of the draft. */
  onChange: SetProfileField
  /** A further group placed before the compatibility switches. */
  children?: ReactNode
}

function fieldAt(draft: Readonly<Record<string, unknown>>, path: readonly string[]): unknown {
  return path.reduce<unknown>((node, key) => typeof node === 'object' && node !== null ? (node as Record<string, unknown>)[key] : undefined, draft)
}

/** The names of the stored transports, keyed by their schema identifier. */
const TRANSPORT_LABEL_KEYS: Readonly<Record<string, ModelsKey>> = {
  auto: 'optionAutomatic',
  sse: 'optionTransportSse',
  websocket: 'optionTransportWebSocket',
  'websocket-cached': 'optionTransportCached',
}

/** The name of a stored transport; other stored values are shown as they are. */
function choiceLabel(choice: string, t: Translate): string {
  const key = TRANSPORT_LABEL_KEYS[choice]
  return key === undefined ? choice : t(key)
}

/** One field of a group, by the kind its option names. */
function OptionField({ option, draft, schema, invalid, t, disabled, onChange }: Pick<
  RequestOptionsProps, 'draft' | 'schema' | 'invalid' | 't' | 'disabled' | 'onChange'
> & { option: RequestOption }): ReactNode {
  const { path } = option
  const value = fieldAt(draft, path)
  const inherited = schema.inherited(path)
  const set = useCallback((next: unknown): void => { onChange(path, next) }, [onChange, path])
  const setList = useCallback((next: string | undefined): void => { set(next?.split(',')) }, [set])
  if (option.number !== undefined) {
    return (
      <NumberField
        label={t(option.label)} value={value} inherited={inherited} format={option.number}
        invalid={invalid.has(path.join('.'))} disabled={disabled} t={t} onChange={set}
      />
    )
  }
  if (path[0] === 'defaultInput') {
    const labels = { 'text': t('modelInputText'), 'text,image': t('optionInputTextImage') }
    const choices = INPUT_CHOICES.map(choice => ({ value: choice, label: labels[choice] }))
    const fallback = choices.find(choice => Array.isArray(inherited) && choice.value === inherited.join(','))?.label
    return (
      <ChoiceField
        label={t(option.label)} value={Array.isArray(value) ? value.join(',') : ''} choices={choices} disabled={disabled}
        defaultLabel={fallback === undefined ? t('cacheDefault') : t('optionDefault').replace('{value}', () => fallback)}
        onChange={setList}
      />
    )
  }
  // Without an inherited value the empty choice already stands for `auto`; a stored `auto` stays listed.
  const listed = schema.choices(path).filter(choice => choice !== 'auto' || inherited !== undefined || value === 'auto')
  return (
    <ChoiceField
      label={t(option.label)} value={typeof value === 'string' ? value : ''} disabled={disabled}
      choices={listed.map(choice => ({ value: choice, label: choiceLabel(choice, t) }))}
      defaultLabel={typeof inherited === 'string' ? t('optionDefault').replace('{value}', () => choiceLabel(inherited, t)) : t('optionAutomatic')}
      onChange={set}
    />
  )
}

/** One compatibility switch with its default, on, and off choices, or its named values. */
function CompatField({ compat, value, t, disabled, onChange }: {
  compat: CompatSwitch
  value: unknown
  t: Translate
  disabled: boolean
  onChange: SetProfileField
}): ReactNode {
  const { name } = compat
  const flag = compat.choices === 'boolean'
  const set = useCallback((next: string | undefined): void => {
    onChange(['compat', name], next !== undefined && flag ? next === 'true' : next)
  }, [flag, name, onChange])
  const choices = compat.choices === 'boolean'
    ? [{ value: 'true', label: t('optionOn') }, { value: 'false', label: t('optionOff') }]
    : compat.choices.map(choice => ({ value: choice, label: choice }))
  return (
    <ChoiceField
      mono label={name} value={typeof value === 'string' || typeof value === 'boolean' ? String(value) : ''} choices={choices}
      defaultLabel={t('optionAutomatic')} disabled={disabled} onChange={set}
    />
  )
}

/**
 * Render every request setting of a pi-ai provider in folded groups.
 * @param props - the draft, its schema, and the draft writer.
 * @returns the groups.
 */
export function RequestOptions(props: RequestOptionsProps): ReactNode {
  const { draft, schema, compatSwitches, t, disabled, open, onToggle, onChange } = props
  const switches = useMemo(() => schema.switches(compatSwitches), [compatSwitches, schema])
  const headers = fieldAt(draft, ['headers'])
  const changedIn = (group: RequestOptionGroup): number =>
    group.options.filter(option => fieldAt(draft, option.path) !== undefined).length
      + (group.id === 'connection' && headers !== undefined ? 1 : 0)
  const changedSwitches = switches.filter(item => fieldAt(draft, ['compat', item.name]) !== undefined).length
  return (
    <>
      {REQUEST_OPTION_GROUPS.map(group => (
        <OptionGroup
          key={group.id} id={group.id} title={t(group.title)} changed={changedIn(group)} t={t}
          open={open.has(group.id)} onToggle={onToggle}
        >
          <div className={css.fields}>
            {group.options.map(option => <OptionField key={option.path.join('.')} {...props} option={option} />)}
          </div>
          {group.id === 'connection'
            ? <HeadersField value={headers} disabled={disabled} t={t} onChange={onChange} />
            : null}
          {group.id === 'defaults' ? <p className={styles['advancedHint']}>{t('optionsDefaultsHint')}</p> : null}
        </OptionGroup>
      ))}
      {props.children}
      {switches.length === 0
        ? null
        : (
          <OptionGroup
            id="compat" title={t('optionsCompat')} changed={changedSwitches} t={t}
            open={open.has('compat')} onToggle={onToggle}
          >
            <p className={styles['advancedHint']}>{t('optionsCompatHint')}</p>
            <div className={css.fields}>
              {switches.map(item => (
                <CompatField key={item.name} compat={item} value={fieldAt(draft, ['compat', item.name])} t={t} disabled={disabled} onChange={onChange} />
              ))}
            </div>
          </OptionGroup>
        )}
    </>
  )
}
