/** 选择自动更新等待的空闲条件；每张卡片用动态示意图说明更新何时执行。 */
import { useCallback, useId, useState, type FocusEvent, type KeyboardEvent, type PointerEvent, type ReactElement } from 'react'
import clsx from 'clsx'
import { ChoiceMenu, Tag, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { DesktopIdleCondition, DesktopUpdatePreferences } from '../types.ts'
import type { DesktopUpdateRowProps, DesktopUpdateRowsInjected } from './DesktopUpdateRows.tsx'
import { IdlePreview, IdlePreviewLegend } from './IdlePreview.tsx'
import { formatHour, type SettingsTranslate } from './update-copy.ts'
import rows from './DesktopChannelRow.module.css'
import updateCss from './DesktopUpdateRows.module.css'
import css from './IdleConditionRow.module.css'

/** 按等待时间从短到长排列。 */
const CONDITIONS = ['safe-point', 'agents', 'quiet', 'away', 'night'] as const satisfies readonly DesktopIdleCondition[]
/** 桌面壳没有保存过选择时使用的条件。 */
const DEFAULT_CONDITION: DesktopIdleCondition = 'safe-point'
const AWAY_MINUTES = [5, 10, 15, 30, 60] as const
const HOURS: readonly number[] = Array.from({ length: 24 }, (_, hour) => hour)
const HOUR_ITEMS: readonly MenuEntry[] = HOURS.map(hour => ({ id: String(hour), label: formatHour(hour) }))
const IDLE_KEYS = ['idle', 'awayMinutes', 'nightStartHour', 'nightEndHour'] as const satisfies readonly (keyof DesktopUpdatePreferences)[]

const ARROW_STEPS: Readonly<Record<string, number>> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }

function conditionDescription(condition: DesktopIdleCondition, preferences: DesktopUpdatePreferences, t: SettingsTranslate): string {
  if (condition === 'away') return t('desktop.idle.away.description', { minutes: preferences.awayMinutes })
  if (condition !== 'night') return t(`desktop.idle.${condition}.description`)
  if (preferences.nightStartHour === preferences.nightEndHour) return t('desktop.idle.night.wholeDay')
  return t('desktop.idle.night.description', { start: formatHour(preferences.nightStartHour), end: formatHour(preferences.nightEndHour) })
}

function ConditionCard({ condition, title, description, tag, checked, busy, onSelect, onStep }: {
  readonly condition: DesktopIdleCondition
  readonly title: string
  readonly description: string
  readonly tag: string | undefined
  readonly checked: boolean
  readonly busy: boolean
  readonly onSelect: (condition: DesktopIdleCondition) => void
  readonly onStep: (event: KeyboardEvent<HTMLButtonElement>, from: DesktopIdleCondition) => void
}): ReactElement {
  const titleId = useId()
  const descriptionId = useId()
  // 触摸不会产生悬停；点按直接选中卡片，选中后同样会播放。
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const select = useCallback(() => { if (!busy) onSelect(condition) }, [busy, condition, onSelect])
  const step = useCallback((event: KeyboardEvent<HTMLButtonElement>) => { onStep(event, condition) }, [condition, onStep])
  const enter = useCallback((event: PointerEvent) => { setHovered(event.pointerType !== 'touch') }, [])
  const leave = useCallback(() => { setHovered(false) }, [])
  const focus = useCallback((event: FocusEvent) => { setFocused(event.currentTarget.matches(':focus-visible')) }, [])
  const blur = useCallback(() => { setFocused(false) }, [])
  return <button type="button" role="radio" data-condition={condition} aria-checked={checked} aria-labelledby={titleId}
    aria-describedby={descriptionId} aria-disabled={busy || undefined} tabIndex={checked ? 0 : -1}
    className={clsx(css.card, checked && css.selected)} onClick={select} onKeyDown={step}
    onPointerEnter={enter} onPointerLeave={leave} onFocus={focus} onBlur={blur}>
    <IdlePreview condition={condition} playing={checked || hovered || focused} />
    <span className={css.cardText}>
      <span className={css.cardHeading}>
        <span id={titleId} className={css.cardTitle}>{title}</span>
        {tag !== undefined && <Tag tone="outline">{tag}</Tag>}
      </span>
      <span id={descriptionId} className={css.cardDescription}>{description}</span>
    </span>
  </button>
}

/** 所选条件自己的参数；其他条件没有参数。 */
function ConditionOptions({ preferences, setUpdatePreferences, t }: {
  readonly preferences: DesktopUpdatePreferences
  readonly setUpdatePreferences: DesktopUpdateRowsInjected['setUpdatePreferences']
  readonly t: SettingsTranslate
}): ReactElement | null {
  const { idle, awayMinutes, nightStartHour, nightEndHour } = preferences
  const setMinutes = useCallback((id: string) => { setUpdatePreferences({ awayMinutes: Number(id) }) }, [setUpdatePreferences])
  const setStart = useCallback((id: string) => { setUpdatePreferences({ nightStartHour: Number(id) }) }, [setUpdatePreferences])
  const setEnd = useCallback((id: string) => { setUpdatePreferences({ nightEndHour: Number(id) }) }, [setUpdatePreferences])
  if (idle === 'away') return <div className={css.options}>
    <ChoiceMenu label={t('desktop.idle.awayMinutes')} value={t('desktop.idle.minutes', { minutes: awayMinutes })} selected={String(awayMinutes)}
      items={AWAY_MINUTES.map(minutes => ({ id: String(minutes), label: t('desktop.idle.minutes', { minutes }) }))} onSelect={setMinutes} />
  </div>
  if (idle === 'night') return <div className={css.options}>
    <ChoiceMenu label={t('desktop.idle.nightStart')} value={formatHour(nightStartHour)} selected={String(nightStartHour)}
      items={HOUR_ITEMS} onSelect={setStart} />
    <ChoiceMenu label={t('desktop.idle.nightEnd')} value={formatHour(nightEndHour)} selected={String(nightEndHour)}
      items={HOUR_ITEMS} onSelect={setEnd} />
  </div>
  return null
}

/**
 * 空闲条件同时用于自动更新和 `/restart` 的延后重启。
 * @param props - 桌面更新状态、偏好保存操作和当前语言。
 * @returns 五张可选卡片、图例和所选条件的参数；没有更新偏好时不显示。
 */
export function IdleConditionRow({ useDesktopUpdate, setUpdatePreferences, t }: DesktopUpdateRowProps): ReactElement | null {
  const { presentation, saving, savingKeys } = useDesktopUpdate(value => value)
  const titleId = useId()
  const descriptionId = useId()
  const busy = saving === 'saving'
  const select = useCallback((idle: DesktopIdleCondition) => { setUpdatePreferences({ idle }) }, [setUpdatePreferences])
  const step = useCallback((event: KeyboardEvent<HTMLButtonElement>, from: DesktopIdleCondition) => {
    const direction = ARROW_STEPS[event.key]
    if (direction === undefined) return
    event.preventDefault()
    if (busy) return
    const index = (CONDITIONS.indexOf(from) + direction + CONDITIONS.length) % CONDITIONS.length
    const next = CONDITIONS[index as 0 | 1 | 2 | 3 | 4]
    select(next)
    event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`[data-condition="${next}"]`)?.focus()
  }, [busy, select])
  const preferences = presentation?.preferences
  if (preferences === undefined) return null
  const failed = saving === 'failed' && IDLE_KEYS.some(key => savingKeys?.includes(key))
  return <div className={css.row}>
    <div className={css.heading}>
      <div id={titleId} className={rows.title}>{t('desktop.idle.title')}</div>
      <div id={descriptionId} className={rows.description}>{t('desktop.idle.description')}</div>
      {failed && <div role="alert" className={updateCss.error}>{t('desktop.update.saveFailed')}</div>}
    </div>
    <div className={css.grid}>
      <div className={css.cards} role="radiogroup" aria-labelledby={titleId} aria-describedby={descriptionId}>
        {CONDITIONS.map(condition => <ConditionCard key={condition} condition={condition} title={t(`desktop.idle.${condition}`)}
          description={conditionDescription(condition, preferences, t)}
          tag={condition === DEFAULT_CONDITION ? t('desktop.idle.default') : undefined}
          checked={preferences.idle === condition} busy={busy} onSelect={select} onStep={step} />)}
      </div>
      <IdlePreviewLegend t={t} />
    </div>
    <ConditionOptions preferences={preferences} setUpdatePreferences={setUpdatePreferences} t={t} />
  </div>
}
