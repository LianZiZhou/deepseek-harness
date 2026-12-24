/** The stop control of a running item: the first press asks, the second one stops. */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import clsx from 'clsx'
import { IconStopFillRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS } from './locales.ts'
import css from './StopControl.module.css'

/** How long a pressed control waits for the second press, shows a failure, or waits for the item to end. */
const RESET_MS = { armed: 4_000, failed: 4_000, stopping: 10_000 } as const

type StopPhase = 'idle' | keyof typeof RESET_MS

/** Props of {@link StopControl}. */
export interface StopControlProps {
  /** Name of the item, for the accessible name. */
  readonly name: string
  /** Whether the Host already reports an accepted stop request. */
  readonly stopping: boolean
  /** Request the stop; resolves to whether the Host accepted it. */
  readonly onStop: () => Promise<boolean>
  readonly t: TranslateNS<typeof NS>
}

/**
 * Render the control. An accepted stop shows as stopping until the item leaves the list, or for ten seconds when the
 * item keeps running.
 * @param props - the item's name, its Host state, and the action.
 * @returns the button, or the stopping text.
 */
export function StopControl({ name, stopping, onStop, t }: StopControlProps): ReactNode {
  const [phase, setPhase] = useState<StopPhase>('idle')
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    if (phase === 'idle') return
    const timer = setTimeout(() => { setPhase('idle') }, RESET_MS[phase])
    return () => { clearTimeout(timer) }
  }, [phase])
  const disarm = useCallback((): void => { setPhase(current => current === 'armed' ? 'idle' : current) }, [])
  const press = useCallback((): void => {
    if (phase !== 'armed') { setPhase('armed'); return }
    setPhase('stopping')
    void onStop().catch((error: unknown) => {
      console.error('[ui-running] stop request failed:', error)
      return false
    }).then((accepted) => { if (!accepted && mounted.current) setPhase('failed') })
  }, [onStop, phase])
  if (stopping || phase === 'stopping') return <span className={css.stopping} role="status">{t('stop.stopping')}</span>
  let label = t('stop')
  if (phase === 'armed') label = t('stop.confirm')
  else if (phase === 'failed') label = t('stop.failed')
  return (
    <Tooltip label={label} side="bottom" delayMs={300} portal>
      <button type="button" className={clsx(css.stop, phase !== 'idle' && css.active)} data-stop-state={phase}
        aria-label={phase === 'idle' ? t('stop.aria', { name }) : label} onClick={press} onBlur={disarm} onPointerLeave={disarm}
      >
        {phase === 'idle' ? <IconStopFillRegular size={12} /> : t(phase === 'armed' ? 'stop' : 'stop.failed')}
      </button>
    </Tooltip>
  )
}
