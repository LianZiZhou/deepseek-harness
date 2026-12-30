/** A simulated absence under the open rule: when the cache is refreshed, when the conversation is compacted, and what that costs. */

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, CSSProperties, ReactNode } from 'react'
import clsx from 'clsx'
import {
  IconClockOutlineRegular, IconPauseOutlineRegular, IconPlayOutlineRegular, Switch,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { CACHED_PRICE, planIdle } from '@deepseek-ai/dsh-idle-context/plan'
import type { IdleStatus, ResolvedIdleRule } from '@deepseek-ai/dsh-idle-context/types'
import { SelectMenu } from '../SelectMenu.tsx'
import { tokenLabel } from '../sizes.ts'
import { planAway, priceReturn, type AwayPlan, type Return, type Stretch } from './estimate.ts'
import { durationLabel, elapsedLabel, stopLabel } from './labels.ts'
import type { IdleTranslate } from './locales.ts'
import { EXAMPLE_MODELS, EXAMPLE_SIZES, type PreviewModel } from './preview-facts.ts'
import { statusText } from './status-text.ts'
import css from './IdlePreview.module.css'

/** Time the whole absence takes on screen. */
const PLAY_MS = 9_000

/** Where a preview that must not move stops: late enough to show refreshes and the compaction. */
const STILL_AT = 0.9

const MINUTE = 60_000

/** Distances between two labels of the axis, and the most labels it holds. */
const TICKS = [30 * MINUTE, 60 * MINUTE, 120 * MINUTE, 180 * MINUTE]
const MOST_TICKS = 5

/** From this many on, single refreshes cannot be told apart. */
const MOST_MARKS = 60

/** Props of {@link IdlePreview}. */
export interface IdlePreviewProps {
  /** The open rule with every inherited value. */
  readonly rule: ResolvedIdleRule
  /** The model that the open rule means, when one is known. */
  readonly model: PreviewModel | undefined
  /** Whether the user asked for less motion. */
  readonly still: boolean
  readonly t: IdleTranslate
}

/** Time since the user left, which runs once to the end of the timeline and can be dragged. */
function usePlayhead(still: boolean, spanMs: number): {
  readonly awayMs: number
  readonly playing: boolean
  readonly move: (awayMs: number) => void
  readonly toggle: () => void
} {
  const [placedMs, setPlacedMs] = useState(still ? STILL_AT * spanMs : 0)
  const [playing, setPlaying] = useState(!still)
  // A choice can shorten the timeline; the time stays when it still fits.
  const awayMs = Math.min(placedMs, spanMs)
  const position = useRef(awayMs)
  position.current = awayMs
  useEffect(() => {
    if (!playing) return
    let last: number | undefined
    let frame = requestAnimationFrame(function step(now) {
      const next = Math.min(spanMs, position.current + (last === undefined ? 0 : (now - last) / PLAY_MS * spanMs))
      last = now
      position.current = next
      setPlacedMs(next)
      if (next < spanMs) frame = requestAnimationFrame(step)
      else setPlaying(false)
    })
    return () => { cancelAnimationFrame(frame) }
  }, [playing, spanMs])
  const move = useCallback((next: number): void => {
    setPlaying(false)
    setPlacedMs(next)
  }, [])
  const toggle = useCallback((): void => {
    if (!playing && position.current >= spanMs) setPlacedMs(0)
    setPlaying(!playing)
  }, [playing, spanMs])
  return { awayMs, playing, move, toggle }
}

/** The status that the composer would show at a moment of the absence. */
function statusAt(
  plan: AwayPlan, result: Return, rule: ResolvedIdleRule, size: number, awayMs: number,
): IdleStatus {
  const { lifetimeMs, steps, compactMs } = plan
  const nextAt = steps.find(({ kind, atMs }) => kind === 'refresh' && atMs > awayMs)?.atMs
  const touched = steps.findLast(({ kind, atMs }) => kind === 'refresh' && atMs <= awayMs)?.atMs ?? 0
  const refresh = {
    running: false, sent: result.refreshes, cachedTokens: result.refreshes * size, ...nextAt === undefined ? {} : { nextAt },
  }
  const compact = { running: false, done: result.compacted, ...compactMs === undefined ? {} : { at: compactMs } }
  return {
    provider: '', model: '', answeredAt: 0,
    ...lifetimeMs === undefined ? {} : { cache: { lifetimeMs, expiresAt: touched + lifetimeMs } },
    ...rule.refresh ? { refresh } : {},
    ...rule.compact ? { compact } : {},
  }
}

/** Describe what the user comes back to. */
function returnText(result: Return, t: IdleTranslate): string {
  if (result.compacted) return t('preview.state.compacted')
  if (result.expiresInMs === undefined) return t('preview.state.cold')
  return t('preview.state.cached', { time: elapsedLabel(result.expiresInMs, t), count: result.refreshes })
}

/** Place one stretch of time on the track. */
function span({ fromMs, toMs }: Stretch, spanMs: number): CSSProperties {
  return { insetInlineStart: `${String(fromMs / spanMs * 100)}%`, width: `${String((Math.min(toMs, spanMs) - fromMs) / spanMs * 100)}%` }
}

/** The track with cached and compacted stretches; the part that has passed is drawn stronger. */
function Track({ plan, at }: { readonly plan: AwayPlan; readonly at: number }): ReactNode {
  const { cached, compactMs, spanMs, steps } = plan
  const refreshes = steps.filter(({ kind }) => kind === 'refresh')
  const stretches = (
    <>
      {cached.filter(({ fromMs }) => fromMs < spanMs)
        .map(stretch => <span key={stretch.fromMs} className={css.cached} style={span(stretch, spanMs)} />)}
      {compactMs === undefined || compactMs >= spanMs
        ? null
        : <span className={css.compacted} style={span({ fromMs: compactMs, toMs: spanMs }, spanMs)} />}
    </>
  )
  return (
    <span className={css.track} aria-hidden="true">
      <span className={css.ahead}>{stretches}</span>
      <span className={css.passed} style={{ clipPath: `inset(0 ${String((1 - at) * 100)}% 0 0)` }}>{stretches}</span>
      {refreshes.length > MOST_MARKS
        ? null
        : refreshes.map(({ atMs }) => (
          <span key={atMs} className={css.mark} data-passed={atMs <= at * spanMs || undefined}
            style={{ insetInlineStart: `${String(atMs / spanMs * 100)}%` }} />
        ))}
    </span>
  )
}

/** Hours below the track. */
function Axis({ spanMs, t }: { readonly spanMs: number; readonly t: IdleTranslate }): ReactNode {
  const step = TICKS.find(tick => spanMs / tick <= MOST_TICKS) ?? Math.max(...TICKS)
  const ticks = Array.from({ length: Math.floor(spanMs / step) }, (_, index) => (index + 1) * step)
  return (
    <span className={css.axis} aria-hidden="true">
      {ticks.map(ms => (
        <span key={ms} className={css.tick} data-end={ms === spanMs || undefined}
          style={{ insetInlineStart: `${String(ms / spanMs * 100)}%` }}>{durationLabel(ms, t)}</span>
      ))}
    </span>
  )
}

/** Compare the two costs in words. */
function difference({ cost, costOff }: Return, t: IdleTranslate): string {
  const percent = Math.round((1 - cost / costOff) * 100)
  if (percent === 0) return t('preview.same')
  return percent > 0 ? t('preview.saved', { percent }) : t('preview.more', { percent: -percent })
}

/** One cost as a bar. */
function CostRow({ label, tokens, most, own = false, t }: {
  readonly label: string
  readonly tokens: number
  readonly most: number
  readonly own?: boolean
  readonly t: IdleTranslate
}): ReactNode {
  return (
    <div className={css.costRow}>
      <dt className={css.costLabel}>{label}</dt>
      <dd className={css.costValue}>
        <span className={css.costTrack} aria-hidden="true">
          <span className={clsx(css.costBar, own && css.costOwn)} style={{ width: `${String(tokens / most * 100)}%` }} />
        </span>
        <span className={css.amount}>{t('preview.tokens', { tokens: tokenLabel(Math.round(tokens)) })}</span>
      </dd>
    </div>
  )
}

/** The choices that belong to the preview alone. */
function usePreviewChoices({ rule, model, t }: Omit<IdlePreviewProps, 'still'>) {
  const id = useId()
  // With both features off the preview shows what they would do.
  const idle = !rule.refresh && !rule.compact
  const [refresh, setRefresh] = useState<boolean | undefined>(undefined)
  const [compact, setCompact] = useState<boolean | undefined>(undefined)
  const [chosen, setChosen] = useState<string | undefined>(undefined)
  const [size, setSize] = useState<number>(200_000)
  const models = useMemo(() => [...model === undefined ? [] : [model], ...EXAMPLE_MODELS], [model])
  const shown = models.find(candidate => candidate.id === chosen) ?? model ?? EXAMPLE_MODELS[1]
  const shownRule: ResolvedIdleRule = { ...rule, refresh: refresh ?? (idle || rule.refresh), compact: compact ?? (idle || rule.compact) }
  const lifetime = ({ facts }: PreviewModel): string => {
    if (facts.cacheOff === true) return t('off')
    return facts.lifetimeMs === undefined ? '—' : durationLabel(facts.lifetimeMs, t)
  }
  const pickSize = useCallback((row: string): void => { setSize(Number(row)) }, [])
  const controls = (
    <div className={css.controls}>
      <span className={css.toggle}>
        <Switch checked={shownRule.refresh} label={t('preview.refresh')} onChange={setRefresh} />
        <span aria-hidden="true">{t('preview.refresh')}</span>
      </span>
      <span className={css.toggle}>
        <Switch checked={shownRule.compact} label={t('preview.compact')} onChange={setCompact} />
        <span aria-hidden="true">{t('preview.compact')}</span>
      </span>
      <span className={css.menus}>
        <SelectMenu
          id={`${id}-cache`}
          label={t('preview.cache')}
          value={`${shown.name} · ${lifetime(shown)}`}
          items={models.map(candidate => ({ id: candidate.id, label: `${candidate.name} · ${lifetime(candidate)}` }))}
          selected={shown.id}
          disabled={false}
          onSelect={setChosen}
        />
        <SelectMenu
          id={`${id}-size`}
          label={t('preview.size')}
          value={tokenLabel(size)}
          items={EXAMPLE_SIZES.map(tokens => ({ id: String(tokens), label: tokenLabel(tokens) }))}
          selected={String(size)}
          disabled={false}
          onSelect={pickSize}
        />
      </span>
    </div>
  )
  return { rule: shownRule, facts: useMemo(() => ({ ...shown.facts, contextTokens: size }), [shown, size]), size, controls }
}

/**
 * Render the preview. It reads the open rule, sends no request, and changes no setting.
 * @param props - the rule, the model it means, and copy.
 * @returns the card content.
 */
export function IdlePreview(props: IdlePreviewProps): ReactNode {
  const { still, t } = props
  const { rule, facts, size, controls } = usePreviewChoices(props)
  const plan = planAway(rule, facts)
  const { awayMs, playing, move, toggle } = usePlayhead(still, plan.spanMs)
  const result = priceReturn(plan, facts, awayMs)
  const drag = useCallback((event: ChangeEvent<HTMLInputElement>): void => { move(Number(event.target.value)) }, [move])
  const { refresh, compact } = planIdle(rule, facts, { answeredAt: 0, touchedAt: 0, refreshes: 0 })
  const skips = [...new Set([refresh?.skip, compact?.skip].flatMap(skip => skip === undefined ? [] : [stopLabel(skip, t)]))]
  const pill = rule.refresh || rule.compact ? statusText(statusAt(plan, result, rule, size, awayMs), awayMs, t).parts : []
  const returned = t('preview.returned', { time: elapsedLabel(awayMs, t) })
  // Both bars keep one scale while the playhead moves.
  const most = Math.max(result.cost, result.costOff, size * (facts.writeCost ?? 1), size * CACHED_PRICE)
  return (
    <div className={css.preview}>
      {controls}
      <div className={css.stage}>
        <div className={css.timeline}>
          <Track plan={plan} at={awayMs / plan.spanMs} />
          <input
            className={css.range}
            type="range"
            min={0}
            max={plan.spanMs}
            step={MINUTE}
            value={awayMs}
            aria-label={t('preview.away')}
            aria-valuetext={returned}
            onChange={drag}
          />
          <Axis spanMs={plan.spanMs} t={t} />
        </div>
        <button type="button" className={css.play} aria-label={t(playing ? 'preview.pause' : 'preview.play')}
          title={t(playing ? 'preview.pause' : 'preview.play')} onClick={toggle}>
          {playing ? <IconPauseOutlineRegular size={16} /> : <IconPlayOutlineRegular size={16} />}
        </button>
      </div>
      <ul className={css.legend}>
        <li className={css.key} data-kind="cached">{t('preview.legend.cached')}</li>
        <li className={css.key} data-kind="refresh">{t('preview.refresh')}</li>
        <li className={css.key} data-kind="cold">{t('preview.legend.cold')}</li>
        <li className={css.key} data-kind="compacted">{t('preview.legend.compacted')}</li>
      </ul>
      <div className={css.result}>
        <div className={css.moment}>
          <span className={css.returned}>{returned}</span>
          {pill.length === 0
            ? null
            : <span className={css.pill}><IconClockOutlineRegular size={14} />{pill.join(' · ')}</span>}
        </div>
        <p className={css.state}>{returnText(result, t)}</p>
        {skips.map(skip => <p key={skip} className={css.skip}>{skip}</p>)}
      </div>
      <div className={css.costs}>
        <div className={css.costHead}>
          <span>{t('preview.cost')}</span>
          <span className={css.difference} data-more={result.cost > result.costOff * 1.005 || undefined}>{difference(result, t)}</span>
        </div>
        <dl className={css.costList}>
          <CostRow label={t('preview.costOff')} tokens={result.costOff} most={most} t={t} />
          <CostRow label={t('preview.costOn')} tokens={result.cost} most={most} own t={t} />
        </dl>
        <p className={css.note}>{t('preview.note')}</p>
      </div>
    </div>
  )
}
