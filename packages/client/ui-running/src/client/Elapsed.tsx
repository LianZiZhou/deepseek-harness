/** The time an item has been running, counted up every second. */

import { useEffect, useState, type ReactNode } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS } from './locales.ts'

/**
 * Format a duration in at most two adjacent units.
 * @param ms - duration in milliseconds; a negative one counts as zero.
 * @param t - `running` dictionary translator.
 * @returns the localized duration.
 */
export function formatElapsed(ms: number, t: TranslateNS<typeof NS>): string {
  const total = Math.floor(Math.max(0, ms) / 1_000)
  const seconds = total % 60
  const minutes = Math.floor(total / 60) % 60
  const hours = Math.floor(total / 3_600) % 24
  const days = Math.floor(total / 86_400)
  if (days > 0) return t('duration.days', { days, hours })
  if (hours > 0) return t('duration.hours', { hours, minutes })
  if (minutes > 0) return t('duration.minutes', { minutes, seconds })
  return t('duration.seconds', { seconds })
}

/**
 * Render the time since `since`.
 * @param props.since - epoch ms of the start.
 * @param props.className - class of the text.
 * @param props.t - `running` dictionary translator.
 * @returns the counting text.
 */
export function Elapsed({ since, className, t }: {
  readonly since: number
  readonly className?: string | undefined
  readonly t: TranslateNS<typeof NS>
}): ReactNode {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => { setNow(Date.now()) }, 1_000)
    return () => { clearInterval(timer) }
  }, [])
  return <span className={className}>{formatElapsed(now - since, t)}</span>
}
