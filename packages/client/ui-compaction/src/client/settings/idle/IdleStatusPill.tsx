/** Countdown beside the composer's statistics while the conversation is idle; a click refreshes the cache at once. */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { IconClockOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { IdleRefreshOutcome } from '@deepseek-ai/dsh-idle-context/types'
// Type-only: the SlotMap row the pill registers into.
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { LiveIdleStatus } from './status-source.ts'
import { statusText } from './status-text.ts'
import css from './IdleStatusPill.module.css'

/** How long the answer to a click stays. */
const OUTCOME_MS = 4_000

/** What the pill's registration injects. */
export interface IdleStatusPillInjected {
  hooks: {
    /** Status of the pill's conversation, bound by the renderer as useIdleStatus. */
    idleStatus: ObservableSnapshot<LiveIdleStatus | null>
  }
  /** Refreshes the cache now; a lost request answers `failed`. */
  refreshNow: () => Promise<IdleRefreshOutcome>
}

/** Props the renderer binds for the pill. */
export type IdleStatusPillProps =
  PropsRuntime<'conversation.composer.dock'>
  & PropsLocale<'settings.idle-context'>
  & InjectFace<IdleStatusPillInjected>

/** Read the clock once a second while something counts down. */
function useNow(running: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) return
    setNow(Date.now())
    const timer = setInterval(() => { setNow(Date.now()) }, 1_000)
    return () => { clearInterval(timer) }
  }, [running])
  return now
}

/** Ask for a refresh and hold its answer for a moment. */
function useRefresh(refreshNow: IdleStatusPillInjected['refreshNow']): {
  readonly outcome: IdleRefreshOutcome | undefined
  readonly refresh: () => void
} {
  const [outcome, setOutcome] = useState<IdleRefreshOutcome | undefined>(undefined)
  const asking = useRef(false)
  const refresh = useCallback((): void => {
    if (asking.current) return
    asking.current = true
    void refreshNow().then((answer) => {
      asking.current = false
      setOutcome(answer)
    })
  }, [refreshNow])
  useEffect(() => {
    if (outcome === undefined) return
    const timer = setTimeout(() => { setOutcome(undefined) }, OUTCOME_MS)
    return () => { clearTimeout(timer) }
  }, [outcome])
  return { outcome, refresh }
}

/**
 * Render the pill.
 * @param props - the status of the conversation and the refresh.
 * @returns the pill; nothing while no idle feature applies.
 */
export function IdleStatusPill({ t, useIdleStatus, refreshNow }: IdleStatusPillProps): ReactNode {
  const live = useIdleStatus(snapshot => snapshot)
  const now = useNow(live !== null)
  const { outcome, refresh } = useRefresh(refreshNow)
  if (live === null) return null
  const { parts, details } = statusText(live.status, now + live.skewMs, t)
  if (parts.length === 0) return null
  const text = parts.join(' · ')
  // A compacted conversation has no cached request left to repeat.
  const repeatable = live.status.compact?.done !== true
  const tooltip = [text, ...details, ...repeatable ? [t('pill.refreshNow')] : []].join('\n')
  return (
    <span className={css.anchor}>
      <Tooltip label={outcome === undefined ? tooltip : t(`outcome.${outcome}`)} side="top" portal>
        <button
          type="button"
          className={css.pill}
          data-composer-stat="idle"
          aria-label={`${t('pill.label')}: ${text}`}
          aria-disabled={!repeatable || undefined}
          onClick={repeatable ? refresh : undefined}
        >
          <IconClockOutlineRegular size={14} />
          <span className={css.label}>{outcome === undefined ? text : t(`outcome.${outcome}`)}</span>
        </button>
      </Tooltip>
      <span className={css.live} role="status">{outcome === undefined ? '' : t(`outcome.${outcome}`)}</span>
    </span>
  )
}
