/** Filter preview section names without filtering out a rule's current selections. */
import { useCallback, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react'
import { IconCloseOutlineRegular, Input, Pill } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import css from './RuleRow.module.css'

interface SectionPickerProps {
  names: readonly string[]
  selected: readonly string[]
  protectedSections?: readonly string[]
  multiple: boolean
  disabled: boolean
  invalid?: boolean
  label: string
  emptySelectionLabel?: string
  onChange: (sections: string[]) => void
  t: TranslateNS<'settings.promptPreset'>
}

function SelectedSection({ name, disabled, onDrop }: {
  readonly name: string
  readonly disabled: boolean
  readonly onDrop: (name: string) => void
}) {
  const drop = useCallback(() => { onDrop(name) }, [name, onDrop])
  return (
    <Pill className={css.pick} active aria-pressed disabled={disabled} onClick={drop}>
      {name}<IconCloseOutlineRegular size={12} />
    </Pill>
  )
}

/**
 * Select exact section IDs from the available names or by entering an ID directly.
 * @param props - available names, current selection, protection policy and localized labels.
 * @returns the filter, removable selections and matching options.
 */
export function SectionPicker({
  names, selected, protectedSections, multiple, disabled, invalid, label, emptySelectionLabel, onChange, t,
}: SectionPickerProps) {
  const [query, setQuery] = useState('')
  const filter = useRef<HTMLInputElement>(null)
  const index = useMemo(() => new TextSearchIndex([...new Set(names)], name => ({ fuzzy: [name] })), [names])
  const matches = index.search(query).filter(name => !selected.includes(name))
  const exact = query.trim()
  const manual = exact !== '' && !names.includes(exact) && !selected.includes(exact)
  const restricted = (name: string) => protectedSections?.includes(name) === true
  const pick = useCallback((name: string) => {
    if (disabled || protectedSections?.includes(name) === true || selected.includes(name)) return
    onChange(multiple ? [...new Set([...selected, name])] : [name])
    setQuery('')
    filter.current?.focus()
  }, [disabled, multiple, onChange, protectedSections, selected])
  const drop = useCallback((name: string) => {
    onChange(selected.filter(id => id !== name))
    filter.current?.focus()
  }, [onChange, selected])
  const search = useCallback((event: ChangeEvent<HTMLInputElement>) => { setQuery(event.target.value) }, [])
  const submit = useCallback((event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || exact === '') return
    event.preventDefault()
    pick(exact)
  }, [exact, pick])
  return (
    <div role="group" aria-label={label} className={css.fields}>
      <label className={css.label}>
        {label}
        <Input
          ref={filter}
          value={query}
          aria-label={t('rule.field.filter')}
          placeholder={t('rule.field.filter')}
          aria-invalid={invalid}
          disabled={disabled}
          spellCheck={false}
          onChange={search}
          onKeyDown={submit}
        />
      </label>
      {selected.length > 0 ? (
        <div className={css.picker}>
          {[...new Set(selected)].map(name => (
            <SelectedSection key={name} name={name} disabled={disabled} onDrop={drop} />
          ))}
        </div>
      ) : emptySelectionLabel !== undefined && <span className={css.hint}>{emptySelectionLabel}</span>}
      {matches.length > 0 && (
        <div className={css.options}>
          {matches.map(name => (
            <button
              key={name}
              type="button"
              className={css.option}
              disabled={disabled || restricted(name)}
              onClick={() => { pick(name) }}
            >
              <span>{name}</span>
              {restricted(name) && <span className={css.hint}>{t('rule.field.protected')}</span>}
            </button>
          ))}
        </div>
      )}
      {query !== '' && matches.length === 0 && !selected.includes(exact) && (
        <span className={css.hint}>{t('rule.field.noMatches')}</span>
      )}
      {manual && (
        <button type="button" className={css.option} disabled={disabled || restricted(exact)} onClick={() => { pick(exact) }}>
          <span>{t('rule.field.addId', { section: exact })}</span>
          {restricted(exact) && <span className={css.hint}>{t('rule.field.protected')}</span>}
        </button>
      )}
    </div>
  )
}
