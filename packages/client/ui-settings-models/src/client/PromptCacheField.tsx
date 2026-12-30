/**
 * The prompt-cache lifetime of one provider: the choice, then one row per group of models that says what the
 * group gets under it. A provider that manages its cache alone shows only the rows.
 */

import { useCallback, useEffect, useId, useMemo, useRef } from 'react'
import type { ChangeEvent, KeyboardEvent, PointerEvent, ReactNode } from 'react'
import { SegmentedControl } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { LlmPromptCacheGroup } from '@deepseek-ai/dsh-api-remotes/client'
import {
  CACHE_UNITS, cacheChoice, cacheChoices, cacheDurationLabel, cacheLifetimeValid, cacheOutcome, cacheOutcomeLabel, cacheUnitLabel,
  parseCacheDuration,
} from './prompt-cache.ts'
import type { CacheChoice, CacheOutcome, CacheUnit } from './prompt-cache.ts'
import type { ModelsKey } from './locales.ts'
import { modelCountLabel } from './provider-groups.ts'
import styles from './ModelsSection.module.css'
import css from './PromptCacheField.module.css'

/** Props of {@link PromptCacheField}. */
export interface PromptCacheFieldProps {
  /** The route's prompt-cache groups. */
  groups: readonly LlmPromptCacheGroup[]
  /** The drafted value: a choice, a lifetime, or half-typed custom text; `undefined` inherits. */
  value: unknown
  /** The value beneath the user's, used while `value` is `undefined`. */
  inherited: unknown
  /** Whether requests go to the vendor's own endpoint, whose accepted lifetimes are documented. */
  official: boolean
  /** Section copy. */
  t: (key: ModelsKey) => string
  /** Disable edits. */
  disabled: boolean
  /** Replace the drafted value; `undefined` inherits. */
  onChange: (next: string | undefined) => void
}

/** Copy key naming the models of a group. */
function familyKey(group: LlmPromptCacheGroup): ModelsKey {
  switch (group.family) {
    case 'claude': return 'cacheClaudeModels'
    case 'gpt': return 'cacheGptModels'
    // Chat Completions gives the newer models one lifetime too, so the lifetime tells the two apart.
    case 'gpt-fixed': return group.standard?.duration === '24h' ? 'cacheOlderGptModels' : 'cacheGptModels'
    case 'other': return 'cacheOtherModels'
  }
}

/** The price or the reason beside a group's lifetime. */
function outcomeNote(outcome: CacheOutcome, choice: CacheChoice, official: boolean, t: PromptCacheFieldProps['t']): string | undefined {
  if (outcome.kind === 'off') return undefined
  if (!outcome.follows) {
    if (choice === 'none') return t('cacheAlwaysOn')
    return outcome.kind === 'automatic' ? undefined : t('cacheFixed')
  }
  if (outcome.unlisted !== undefined) {
    if (!official || outcome.unlisted.length === 0) return t('cacheRelayDecides')
    const accepted = new Intl.ListFormat(t('formatLocale'), { type: 'conjunction' })
      .format(outcome.unlisted.map(value => cacheDurationLabel(value, t)))
      // Intl joins a Chinese "and" to the number after it.
      .replace(/(\p{Script=Han})(?=\d)/gu, '$1 ')
    return t('cacheRejected').replace('{accepted}', () => accepted)
  }
  return outcome.writeCost === undefined ? undefined : t('cacheWriteCost').replace('{cost}', () => String(outcome.writeCost))
}

/** What one group of models gets. */
function GroupRow({ group, alone, value, choice, official, t }: {
  group: LlmPromptCacheGroup
  /** Whether the group is all of the route's models, which then need no name. */
  alone: boolean
  value: unknown
  choice: CacheChoice
  official: boolean
  t: PromptCacheFieldProps['t']
}): ReactNode {
  const outcome = cacheOutcome(group, value)
  const note = outcomeNote(outcome, choice, official, t)
  const rejected = official && outcome.unlisted !== undefined && outcome.unlisted.length > 0
  return (
    <li className={css.group}>
      <span className={css.family}>
        {alone ? null : t(familyKey(group))}
        <span className={alone ? undefined : css.count}>{modelCountLabel(group.models, t)}</span>
      </span>
      <span className={css.lifetime} data-follows={outcome.follows || undefined}>{cacheOutcomeLabel(outcome, t)}</span>
      <span className={css.note} data-rejected={rejected || undefined}>{note}</span>
    </li>
  )
}

/** The amount and unit of a custom lifetime. */
function CustomLifetime({ value, takeFocus, t, disabled, errorId, onChange }: {
  value: string
  /** Whether the amount takes the keyboard, selected, when the fields appear. */
  takeFocus: boolean
  t: PromptCacheFieldProps['t']
  disabled: boolean
  errorId: string
  onChange: (next: string) => void
}): ReactNode {
  const { amount, unit } = parseCacheDuration(value) ?? { amount: '', unit: 'm' as const }
  const invalid = !cacheLifetimeValid(value)
  const amountField = useRef<HTMLInputElement>(null)
  const focusOnMount = useRef(takeFocus)
  useEffect(() => {
    if (!focusOnMount.current) return
    amountField.current?.focus()
    amountField.current?.select()
  }, [])
  const setAmount = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    onChange(`${event.target.value.replace(/\D/g, '')}${unit}`)
  }, [onChange, unit])
  const step = useCallback((event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    event.preventDefault()
    onChange(`${String(Math.max(1, Number(amount) + (event.key === 'ArrowUp' ? 1 : -1)))}${unit}`)
  }, [amount, onChange, unit])
  const setUnit = useCallback((event: ChangeEvent<HTMLSelectElement>): void => {
    onChange(`${amount}${event.target.value}`)
  }, [amount, onChange])
  // Vendors document minutes and hours; seconds stay available only for a value written in the configuration file.
  const units: readonly CacheUnit[] = unit === 's' ? CACHE_UNITS : CACHE_UNITS.filter(candidate => candidate !== 's')
  return (
    <span className={css.custom}>
      <input
        ref={amountField}
        className={`${styles['input']} ${css.amount}`}
        type="text"
        inputMode="numeric"
        value={amount}
        aria-label={t('cacheCustomAmount')}
        aria-invalid={invalid}
        aria-describedby={invalid ? errorId : undefined}
        disabled={disabled}
        onChange={setAmount}
        onKeyDown={step}
      />
      <select
        className={`${styles['input']} ${styles['selectInput']} ${css.unit}`}
        value={unit}
        aria-label={t('cacheCustomUnit')}
        disabled={disabled}
        onChange={setUnit}
      >
        {units.map(candidate => <option key={candidate} value={candidate}>{cacheUnitLabel(candidate, t)}</option>)}
      </select>
    </span>
  )
}

/**
 * Render the lifetime choice and its effect on each group of models.
 * @param props - the groups, the drafted and inherited values, and the draft writer.
 * @returns the control, or only the rows when the provider offers no choice.
 */
export function PromptCacheField(props: PromptCacheFieldProps): ReactNode {
  const { groups, value, inherited, official, t, disabled, onChange } = props
  const id = useId()
  const effective = value ?? inherited
  const choice = cacheChoice(effective)
  const choices = useMemo(() => cacheChoices(groups), [groups])
  // The first group has the most choices, so its lifetimes name the segments.
  const [lead] = groups
  /** The custom lifetime typed before another choice was made, restored when custom is chosen again. */
  const lastCustom = useRef<string | undefined>(undefined)
  if (choice === 'custom' && typeof effective === 'string') lastCustom.current = effective
  // A mouse click on custom goes on to the amount. Arrow keys stay on the segments, and touch opens no keyboard unasked.
  const clicked = useRef(false)
  const onPointerDown = useCallback((event: PointerEvent): void => { clicked.current = event.pointerType === 'mouse' }, [])
  const onKeyDown = useCallback((): void => { clicked.current = false }, [])

  const pick = useCallback((next: CacheChoice): void => {
    if (next === 'custom') {
      // The field starts from the lifetime in effect, so it is valid before anything is typed.
      const current = choice === 'long' ? lead?.extended ?? lead?.standard : lead?.standard ?? lead?.extended
      onChange(lastCustom.current ?? current?.duration ?? '1h')
      return
    }
    // The default is stored as no value, so it follows the provider, unless a lower layer sets another one.
    onChange(next === 'short' && cacheChoice(inherited) === 'short' ? undefined : next)
  }, [choice, inherited, lead, onChange])

  const labelOf = (candidate: CacheChoice): string => {
    switch (candidate) {
      case 'none': return t('cacheChoiceOff')
      case 'short': return lead?.standard === undefined ? t('cacheDefault') : cacheDurationLabel(lead.standard.duration, t)
      case 'long': return lead?.extended === undefined ? t('cacheChoiceLongest') : cacheDurationLabel(lead.extended.duration, t)
      case 'custom': return t('cacheChoiceCustom')
    }
  }
  const invalid = !cacheLifetimeValid(value)
  const defaultNote = lead?.standard === undefined ? undefined : t('cacheDefault')
  const segments = choices.map(candidate => ({
    value: candidate,
    label: labelOf(candidate),
    ...candidate === 'short' && defaultNote !== undefined ? { note: defaultNote } : {},
  }))
  const picker = (
    <div className={css.choice} onPointerDownCapture={onPointerDown} onKeyDownCapture={onKeyDown}>
      <SegmentedControl
        id={id}
        kind="radio"
        label={t('cacheLifetime')}
        value={choice}
        options={segments}
        onChange={pick}
        disabled={disabled}
        className={css.segments}
      />
      {choice === 'custom' && typeof effective === 'string'
        ? (
          <CustomLifetime
            value={effective}
            takeFocus={clicked.current}
            t={t}
            disabled={disabled}
            errorId={`${id}-error`}
            onChange={onChange}
          />
        )
        : null}
      {invalid ? <p id={`${id}-error`} className={`${styles['error']} ${css.error}`}>{t('cacheCustomInvalid')}</p> : null}
    </div>
  )
  return (
    <div className={css.root} data-page-row>
      {choices.length === 0 ? null : picker}
      <ul className={css.groups}>
        {groups.map(group => (
          <GroupRow
            key={`${group.family}-${group.standard?.duration ?? ''}-${group.extended?.duration ?? ''}`}
            group={group}
            alone={groups.length === 1}
            value={invalid ? undefined : effective}
            choice={choice}
            official={official}
            t={t}
          />
        ))}
      </ul>
    </div>
  )
}
