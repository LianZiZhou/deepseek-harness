/**
 * The per-session prompt-template switcher, beside the mode chip and drawn as
 * that chip is.
 *
 * It shows the stack of templates the task runs and offers temporary toggles
 * of this task only: the system prompt is re-rendered every step, so a toggle
 * reaches the model on the next turn and rewrites nothing the task has already
 * sent. The copy says exactly that.
 */

import { useCallback, useEffect, useState } from 'react'
import clsx from 'clsx'
import {
  IconChevronDownOutlineRegular, IconContextInjectionOutlineRegular, IconWarningOutlineRegular, Menu, Toast,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: pulls the ui-conversation SlotMap merge (the header actions).
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PromptTemplateStack, PromptTemplateToggleState } from '@deepseek-ai/dsh-prompt-presets/types'
import type { PromptPresetSeatState } from './seat-store.ts'
import css from './PromptPresetSeat.module.css'

/** How long a refused switch stays on screen, matching the agent-preset chip's refusal. */
const REFUSAL_HOLD_MS = 8000

/** Registration-side business face for the switcher. */
export interface PromptPresetSeatInjected {
  hooks: {
    /** Seat state bound by the renderer as usePromptPresetSeat. */
    promptPresetSeat: SnapshotStore<PromptPresetSeatState>
  }
  /** Read the roster the menu offers. */
  load: () => Promise<void>
  /** Make this session run exactly one template; `''` runs none. */
  select: (id: string) => Promise<void>
  /** Turn one template on or off in this session only, or hand it back to the model. */
  toggle: (id: string, state: PromptTemplateToggleState) => Promise<void>
  /** Drop this session's hand-made toggles. */
  reset: () => Promise<void>
  /** Clear the last refusal once its banner has run. */
  clearError: () => void
  /**
   * Which surface the control sits on: the new-task screen's chip row, or
   * the task header, where it takes the header's quieter preset-label size.
   */
  variant: 'hero' | 'header'
}

/**
 * Full component props.
 *
 * The Hero seat is `session-maybe` and the header seat is `session`, so the
 * wider of the two types the component: a Hero shown before any task exists
 * has no session to read a selection from.
 */
export type PromptPresetSeatProps =
  PropsRuntime<'conversation.hero.controls'>
  & PropsLocale<'settings.promptPreset'>
  & InjectFace<PromptPresetSeatInjected>

/** Menu row ids that are not template ids: a template id never starts with `:`. */
const ROW_NONE = ':none'
const ROW_RESET = ':reset'

/** The stack a session row carries, read from its projection; an earlier build's single selection reads as a stack of one. */
function stackOf(values: {
  readonly promptTemplates?: PromptTemplateStack | undefined
  readonly promptPreset?: string | null | undefined
} | undefined): PromptTemplateStack {
  if (values?.promptTemplates !== undefined) return values.promptTemplates
  const single = values?.promptPreset
  return { active: typeof single === 'string' && single !== '' ? [single] : [], manual: null }
}

/**
 * Render this session's prompt-template control.
 * @param props - composed slot props.
 * @returns the control, or null while this deployment stores no templates.
 */
export function PromptPresetSeat({
  sessionId, useSessions, usePromptPresetSeat, load, select, toggle, reset, clearError, variant, t,
}: PromptPresetSeatProps) {
  const [open, setOpen] = useState(false)
  const state = usePromptPresetSeat(value => value)
  const values = useSessions(sessions => sessionId === undefined
    ? undefined
    : sessions.byId[sessionId]?.projectionValues)
  const { active, manual } = stackOf(values)

  useEffect(() => { void load() }, [load])

  const close = useCallback((): void => { setOpen(false) }, [])
  const choose = useCallback((id: string): void => {
    if (id === ROW_NONE || id === ROW_RESET) {
      setOpen(false)
      void (id === ROW_NONE ? select('') : reset())
      return
    }
    // The menu stays open, so several templates can be switched in one visit.
    void toggle(id, active.includes(id) ? 'off' : 'on')
  }, [active, reset, select, toggle])

  if (state.status === 'unavailable' || state.options.length === 0) return null

  const names = active.map(id => state.options.find(option => option.id === id)?.name ?? id)
  const [first] = names
  const label = first === undefined
    ? t('seat.none')
    : names.length === 1 ? first : t('seat.stack', { first, more: String(names.length - 1) })
  const toggled = manual !== null && (manual.only || manual.on.length > 0 || manual.off.length > 0)
  // Name over summary, as the agent-preset menu beside it lists its presets.
  const item = (name: string, description: string, mark?: string) => (
    <span className={css.item}>
      <span className={css.itemHead}>
        <span className={css.itemName}>{name}</span>
        {mark === undefined ? null : <span className={css.itemMark}>{mark}</span>}
      </span>
      <span className={css.itemDesc}>{description}</span>
    </span>
  )
  const markOf = (id: string, enabled: boolean): string | undefined => {
    if (manual?.on.includes(id) === true) return t('seat.markOn')
    if (manual?.off.includes(id) === true) return t('seat.markOff')
    return enabled ? undefined : t('seat.markDisabled')
  }

  return (
    <>
      <Menu
        open={open}
        align="start"
        portal
        className={clsx(css.menuAnchor, variant === 'hero' ? css.heroAnchor : css.headerAnchor)}
        anchor={(
          <button
            type="button"
            className={clsx(css.seat, variant === 'header' && css.header)}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-label={`${t('seat.label')}: ${names.length === 0 ? t('seat.none') : names.join(', ')}`}
            title={t('seat.hint')}
            disabled={state.switching}
            onClick={() => { setOpen(value => !value) }}
          >
            <IconContextInjectionOutlineRegular size={variant === 'header' ? 14 : 16} className={css.seatIcon} />
            <span className={css.seatLabel}>{label}</span>
            <IconChevronDownOutlineRegular size={variant === 'header' ? 12 : 14} className={css.chevron} />
          </button>
        )}
        selectedIds={active.length === 0 ? [ROW_NONE] : active}
        items={[
          { type: 'label' as const, id: ':heading', text: t('seat.heading') },
          ...state.options.map(option => ({
            id: option.id,
            disabled: !option.enabled && !active.includes(option.id),
            label: item(option.name, option.description ?? t('noDescription'), markOf(option.id, option.enabled)),
          })),
          { type: 'separator' as const, id: ':separator' },
          { id: ROW_RESET, disabled: !toggled, label: item(t('seat.reset'), t('seat.resetHint')) },
          { id: ROW_NONE, label: item(t('seat.none'), t('seat.noneHint')) },
        ]}
        footer={[{ type: 'label' as const, id: 'note', text: t('seat.appliesNextTurn') }]}
        onSelect={choose}
        onClose={close}
      />
      {state.error !== null && (
        <Toast
          text={t('seat.switchFailed', { message: state.error })}
          icon={<IconWarningOutlineRegular />}
          holdMs={REFUSAL_HOLD_MS}
          // The composer card this control sits above or beside; absent, the
          // banner centers on the window.
          anchor={document.querySelector<HTMLElement>('[data-composer-card]')}
          onDone={clearError}
        />
      )}
    </>
  )
}
