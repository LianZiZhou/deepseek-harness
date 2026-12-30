/** Bars of the bytes kept out: a readable chart for a card and a small sparkline for a row. */
import { useCallback, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import { fileSizeText } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS } from './locales.ts'
import { bucketLabel, type UsageBucket } from './usage.ts'
import css from './Trend.module.css'

function peakOf(buckets: readonly UsageBucket[]): number {
  return buckets.reduce((max, bucket) => Math.max(max, bucket.kept ?? 0), 0)
}

function barHeight(bucket: UsageBucket, peak: number): CSSProperties {
  return { '--bar': bucket.kept ? bucket.kept / peak : 0 } as CSSProperties
}

/**
 * Draw one bar per bucket with a readout for the bar under the pointer. The chart is a slider: arrow keys, Home, and
 * End move the readout between bars.
 * @param props - the bars, their size, and the translator.
 * @returns the chart, or one line when the period kept nothing out.
 */
export function Trend({ buckets, compact = false, t }: {
  readonly buckets: readonly UsageBucket[]
  readonly compact?: boolean
  readonly t: PropsLocale<typeof NS>['t']
}) {
  const [active, setActive] = useState<number>()
  const last = buckets.length - 1
  const onPointer = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    if (box.width === 0) return
    setActive(Math.min(last, Math.max(0, Math.floor((event.clientX - box.left) / box.width * (last + 1)))))
  }, [last])
  const onLeave = useCallback(() => { setActive(undefined) }, [])
  const onFocus = useCallback(() => { setActive(current => current ?? last) }, [last])
  const onKey = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    const from = active ?? last
    const next = { ArrowLeft: from - 1, ArrowRight: from + 1, Home: 0, End: last }[event.key]
    if (next === undefined) return
    event.preventDefault()
    setActive(Math.min(last, Math.max(0, next)))
  }, [active, last])
  const peak = peakOf(buckets)
  const first = buckets[0]
  const final = buckets[last]
  if (first === undefined || final === undefined || peak === 0) return <p className={css.quiet}>{t('quiet')}</p>
  const locale = t('dateLocale')
  // A shorter period replaces the bars under a readout that is still showing.
  const position = active === undefined ? undefined : Math.min(active, last)
  const shown = (position === undefined ? undefined : buckets[position]) ?? final
  const readout = { date: bucketLabel(shown, locale), size: shown.kept === undefined ? t('noRecord') : fileSizeText(shown.kept) }
  return (
    <div className={css.trend} data-compact={compact || undefined}>
      <div className={css.plot} data-active={position !== undefined || undefined} role="slider" tabIndex={0}
        aria-label={t('trend')} aria-valuemin={0} aria-valuemax={last} aria-valuenow={position ?? last}
        aria-valuetext={`${readout.date} · ${readout.size}`}
        onPointerMove={onPointer} onPointerDown={onPointer} onPointerLeave={onLeave} onFocus={onFocus} onBlur={onLeave} onKeyDown={onKey}>
        {buckets.map((bucket, index) => (
          <span key={bucket.to} className={css.slot} data-active={index === position || undefined} style={barHeight(bucket, peak)} />
        ))}
        {position !== undefined && (
          <span className={css.readout} aria-hidden="true" style={{ '--at': (position + 0.5) / buckets.length } as CSSProperties}>
            <span className={css.size}>{readout.size}</span> {readout.date}
          </span>
        )}
      </div>
      <div className={css.axis} aria-hidden="true">
        <span>{bucketLabel({ from: first.from, to: first.from }, locale)}</span>
        <span>{t('peak', { size: fileSizeText(peak) })}</span>
        <span>{bucketLabel({ from: final.to, to: final.to }, locale)}</span>
      </div>
    </div>
  )
}

/**
 * Draw a row's bars without a readout; the row's own figure states the amount.
 * @param props - the bars.
 * @returns a decorative sparkline.
 */
export function Sparkline({ buckets }: { readonly buckets: readonly UsageBucket[] }) {
  const peak = peakOf(buckets)
  return (
    <span className={css.spark} data-spark="" aria-hidden="true">
      {peak > 0 && buckets.map(bucket => <span key={bucket.to} className={css.slot} style={barHeight(bucket, peak)} />)}
    </span>
  )
}
