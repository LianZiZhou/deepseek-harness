/** Token meters: input with its cached share, output with its reasoning share, speed, and output cap share. */

import type { ReactNode } from 'react'
import type { ProgressSample } from '../contract/progress.ts'
import { averageSpeed, formatEstimate, formatTokens, outputSpeed, percentOf, speedLine } from './facts.ts'
import type { DisplayProps } from './parts.tsx'
import css from './progress.module.css'

/** One part of a gauge, as a percentage of its width. */
interface GaugePart {
  readonly percent: number
  readonly tone: 'accent' | 'quiet'
}

function Gauge({ parts }: { parts: readonly GaugePart[] }): ReactNode {
  return (
    <span className={css.gauge} aria-hidden="true">
      {parts.map(part => <span key={part.tone} className={css.gaugePart} data-tone={part.tone} style={{ width: `${part.percent}%` }} />)}
    </span>
  )
}

/** Drawing box of the speed line; the margin keeps its highest point clear of the value above. */
const LINE_WIDTH = 100
const LINE_HEIGHT = 16
const LINE_MARGIN = 4

/** Speed over time; the highest shown speed reaches the top. */
function SpeedLine({ samples }: { samples: readonly ProgressSample[] }): ReactNode {
  const speeds = speedLine(samples)
  const highest = Math.max(1, ...speeds)
  const points = speeds.map((speed, index) => {
    const x = index * LINE_WIDTH / Math.max(1, speeds.length - 1)
    return `${x.toFixed(1)},${(LINE_HEIGHT - 1 - speed / highest * (LINE_HEIGHT - 1 - LINE_MARGIN)).toFixed(1)}`
  })
  return (
    <svg className={css.speedLine} viewBox={`0 0 ${LINE_WIDTH} ${LINE_HEIGHT}`} preserveAspectRatio="none" aria-hidden="true">
      {points.length > 1 && <polyline points={points.join(' ')} vectorEffect="non-scaling-stroke" />}
    </svg>
  )
}

function Meter({ name, value, detail, children }: {
  name: string
  value: string
  /** Text below the gauge; the line keeps its height without one. */
  detail: string
  children: ReactNode
}): ReactNode {
  return (
    <div className={css.meter}>
      <dt className={css.meterName}>{name}</dt>
      <dd className={css.meterValue}>{value}</dd>
      <dd className={css.meterGauge}>{children}</dd>
      <dd className={css.meterDetail}>{detail}</dd>
    </div>
  )
}

/**
 * Render the token meters.
 * @param props - run facts and the output over time.
 * @returns four meters.
 */
export function MeterDisplay({ run, split, samples, t }: DisplayProps & { samples: readonly ProgressSample[] }): ReactNode {
  const { usage, request } = run
  const cached = usage.cachedInputTokens
  const cap = request?.maxOutputTokens
  const speed = outputSpeed(samples)
  const average = averageSpeed(samples)
  const cachedPercent = percentOf(cached ?? 0, usage.inputTokens)
  const reasoningPercent = percentOf(split.reasoning, usage.outputTokens)
  return (
    <dl className={css.meters}>
      <Meter
        name={t('usage.input')}
        value={request === undefined ? '—' : `↑ ${formatEstimate(usage.inputTokens, usage.exact, t)}`}
        detail={cached === undefined ? t('meter.cachedUnknown') : t('meter.cached', { percent: cachedPercent })}
      >
        <Gauge parts={[{ percent: cachedPercent, tone: 'accent' }]} />
      </Meter>
      <Meter
        name={t('usage.output')}
        value={request === undefined ? '—' : `↓ ${formatEstimate(usage.outputTokens, usage.exact, t)}`}
        detail={t('meter.reasoning', { tokens: formatEstimate(split.reasoning, usage.reasoningTokens !== undefined, t) })}
      >
        <Gauge parts={usage.outputTokens === 0
          ? []
          : [{ percent: reasoningPercent, tone: 'quiet' }, { percent: 100 - reasoningPercent, tone: 'accent' }]} />
      </Meter>
      <Meter
        name={t('usage.speed')}
        value={speed === undefined ? '—' : t('meter.speed', { value: Math.round(speed) })}
        detail={average === undefined ? '' : t('meter.average', { value: Math.round(average) })}
      >
        <SpeedLine samples={samples} />
      </Meter>
      <Meter
        name={t('usage.cap')}
        value={cap === undefined ? '—' : `${percentOf(usage.outputTokens, cap)}%`}
        detail={cap === undefined ? t('meter.capNone') : t('meter.capOf', { tokens: formatTokens(cap, t) })}
      >
        <Gauge parts={[{ percent: percentOf(usage.outputTokens, cap ?? 0), tone: 'accent' }]} />
      </Meter>
    </dl>
  )
}
