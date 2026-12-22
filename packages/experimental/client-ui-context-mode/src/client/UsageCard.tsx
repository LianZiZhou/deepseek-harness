/** The headline figure, its trend, and the supporting counts of one period. */
import { useMemo } from 'react'
import { fileSizeText, IconInfoOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { WorkspaceTotals } from '@deepseek-ai/dsh-context-mode/types'
import type { ContextModeKey, NS } from './locales.ts'
import { Trend } from './Trend.tsx'
import { keptShare, usageBuckets, usageTotals, type UsageRange } from './usage.ts'
import css from './ContextMode.module.css'

/** Most bars a card's chart draws; a longer period puts several days in one bar. */
const CARD_BARS = 90
/** Bytes counted as one token in the savings estimate. */
const BYTES_PER_TOKEN = 4

/**
 * List labeled figures; an unrecorded one shows a dash instead of zero.
 * @param props - the figures in order and the translator.
 * @returns the description list.
 */
export function Facts({ items, t }: {
  readonly items: readonly (readonly [ContextModeKey, string | number | undefined])[]
  readonly t: PropsLocale<typeof NS>['t']
}) {
  const format = new Intl.NumberFormat(t('dateLocale'))
  return (
    <dl className={css.facts}>
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{t(label)}</dt>
          <dd title={value === undefined ? t('noData') : undefined}>{typeof value === 'number' ? format.format(value) : value ?? '—'}</dd>
        </div>
      ))}
    </dl>
  )
}

/**
 * Render the usage of every project together.
 * @param props - the projects, the reading's day, the period, and the translator.
 * @returns the card's content.
 */
export function UsageCard({ rows, today, range, t }: {
  readonly rows: readonly WorkspaceTotals[]
  readonly today: string
  readonly range: UsageRange
  readonly t: PropsLocale<typeof NS>['t']
}) {
  const totals = useMemo(() => usageTotals(rows, today, range), [rows, today, range])
  const buckets = useMemo(() => usageBuckets(rows, today, range, CARD_BARS), [rows, today, range])
  const tokens = new Intl.NumberFormat(t('dateLocale'), { notation: 'compact', maximumFractionDigits: 1 }).format(Math.round(totals.kept / BYTES_PER_TOKEN))
  const note = range === 'all' && rows.some(row => row.legacy) ? `${t('estimate')}\n${t('legacy')}` : t('estimate')
  return (
    <div className={css.usage}>
      <div>
        <div className={css.caption}>
          {t('keptOut')}
          <Tooltip label={note} side="top" maxWidth={300} openOnClick portal>
            <button type="button" className={css.info} aria-label={t('estimateLabel')}><IconInfoOutlineRegular size={14} /></button>
          </Tooltip>
        </div>
        <p className={css.headline}>
          <span className={css.figure}>{fileSizeText(totals.kept)}</span>
          {totals.kept > 0 && <span className={css.muted}>{t('tokens', { count: tokens })}</span>}
        </p>
      </div>
      <Trend buckets={buckets} t={t} />
      <Facts t={t} items={[
        ['percent', keptShare(totals)],
        ['original', fileSizeText(totals.original)],
        ['calls', totals.calls],
        ['replaced', totals.replaced],
      ]} />
    </div>
  )
}
