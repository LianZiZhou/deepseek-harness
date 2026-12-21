/** 累计统计与按 UTC 日期分组的每日节省量。 */
import { useId, useState } from 'react'
import { SegmentedControl } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { WorkspaceTotals } from '@deepseek-ai/dsh-context-mode/types'
import type { NS } from './locales.ts'
import css from './ContextMode.module.css'

interface UsageProps {
  readonly rows: readonly WorkspaceTotals[]
  readonly today: string
  readonly t: PropsLocale<typeof NS>['t']
}

type Range = 'month' | 'quarter' | 'all'
const dayMs = 86_400_000

function bytes(value: number): string {
  return `${value.toLocaleString()} B`
}

function sum(rows: readonly WorkspaceTotals[], key: 'calls' | 'sources' | 'chunks'): number | undefined {
  let total = 0
  for (const row of rows) {
    const count = row[key]
    if (count === undefined) return undefined
    total += count
  }
  return total
}

function trend(rows: readonly WorkspaceTotals[], today: string, range: Range) {
  const end = Date.parse(today)
  const days = range === 'month' ? 30 : 90
  const start = range === 'all' ? -Infinity : end - (days - 1) * dayMs
  const totals = new Map<string, number>()
  for (const row of rows) {
    for (const day of row.days ?? []) {
      const time = Date.parse(day.date)
      if (time < start || time > end) continue
      totals.set(day.date, (totals.get(day.date) ?? 0) + day.originalBytes - day.pointerBytes)
    }
  }
  const samples = [...totals].sort(([a], [b]) => a.localeCompare(b))
  const first = samples[0]
  if (!first) return undefined
  const from = range === 'all' ? Date.parse(first[0]) : start
  const span = (end - from) / dayMs + 1
  const peak = samples.reduce((max, [, value]) => Math.max(max, value), 0)
  return {
    peak: bytes(peak),
    from: new Date(from).toISOString().slice(0, 10),
    samples: samples.map(([date, value]) => ({
      date,
      kept: bytes(Math.max(0, value)),
      left: `${((Date.parse(date) - from) / dayMs + 0.5) * 100 / span}%`,
      width: `${100 / span}%`,
      height: `${Math.max(0, value) * 100 / Math.max(1, peak)}%`,
    })),
  }
}

function Trend({ rows, today, t }: UsageProps) {
  const id = useId()
  const [range, setRange] = useState<Range>('month')
  const data = trend(rows, today, range)
  return (
    <div className={css.group}>
      <div className={css.header}>
        <strong>{t('trend')}</strong>
        <SegmentedControl<Range> id={id} label={t('trend')} value={range} onChange={setRange} options={[
          { value: 'month', label: t('month') },
          { value: 'quarter', label: t('quarter') },
          { value: 'all', label: t('all') },
        ]} />
      </div>
      <div role="tabpanel" id={`${id}-${range}-panel`} aria-labelledby={`${id}-${range}`} className={css.group}>
        {!data ? <p className={css.muted}>{t('noData')}</p> : (
          <>
            <span className={css.muted}>{data.peak}</span>
            <div className={css.chart} aria-hidden="true">
              {data.samples.map(({ date, kept, left, width, height }) => (
                <span key={date} title={`${date} · ${kept}`} style={{ left, width, height }} />
              ))}
            </div>
            <div className={css.axis}>
              {data.from === today ? <span className={css.singleDate}>{today}</span> : <><span>{data.from}</span><span>{today}</span></>}
            </div>
            <details>
              <summary>{t('records')}</summary>
              <dl className={css.records}>
                {data.samples.map(({ date, kept }) => <div key={date}><dt>{date}</dt><dd>{kept}</dd></div>)}
              </dl>
            </details>
          </>
        )}
      </div>
    </div>
  )
}

/**
 * 先汇总字节再计算比例。未使用的项目不影响其他项目已知的计数。
 * @param props - 当前范围的项目、刷新日期和翻译器。
 * @returns 累计统计与有日期记录的趋势。
 */
export function Usage({ rows, today, t }: UsageProps) {
  const active = rows.filter(row => row.updatedAt > 0)
  if (active.length === 0) return <p className={css.muted}>{t('noData')}</p>
  const original = active.reduce((n, row) => n + row.originalBytes, 0)
  const pointers = active.reduce((n, row) => n + row.pointerBytes, 0)
  const kept = Math.max(0, original - pointers)
  const last = active.reduce((latest, row) => Math.max(latest, row.updatedAt), 0)
  const missing = t('noData')
  const metrics = [
    ['keptOut', bytes(kept)],
    ['percent', original ? `${Math.round(1000 * kept / original) / 10}%` : missing],
    ['tokens', Math.round(kept / 4).toLocaleString()],
    ['original', bytes(original)],
    ['calls', sum(active, 'calls') ?? missing],
    ['replaced', active.reduce((n, row) => n + row.replaced, 0)],
    ['sources', sum(active, 'sources') ?? missing],
    ['chunks', sum(active, 'chunks') ?? missing],
  ] as const
  return (
    <>
      <div className={css.group}>
        <dl className={css.totals}>
          {metrics.map(([label, value]) => <div key={label}><dt>{t(label)}</dt><dd>{value}</dd></div>)}
        </dl>
        <p className={css.muted}>{t('last', { time: new Date(last).toLocaleString() })}</p>
        <p className={css.muted}>{t('estimate')}</p>
        {active.some(row => row.legacy) && <p className={css.muted}>{t('legacy')}</p>}
      </div>
      <Trend rows={active} today={today} t={t} />
    </>
  )
}
