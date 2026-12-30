/** The four lists below the timeline: stalls, busy functions, processes, and saved snapshots. */
import { useMemo, type CSSProperties, type ReactNode } from 'react'
import { Button, FailureNotice, useClipboardCopy } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HotspotView, ProcessView, SnapshotRow, Stall } from '../types.ts'
import { durationText, functionText, locationText, memoryText, percentText, scriptText, timeText, type PerfTranslate } from './format.ts'
import type { Loaded, PerfState } from './model.ts'
import css from './DetailPanel.module.css'

/** Rows a list draws at most; the longest or newest ones. */
const MAX_ROWS = 100

function StallList({ stalls, openStall, t }: {
  readonly stalls: readonly Stall[]
  readonly openStall: (stall: Stall) => void
  readonly t: PerfTranslate
}) {
  if (stalls.length === 0) return <p className={css.empty}>{t('stalls.empty')}</p>
  return (
    <ul className={css.list}>
      {stalls.slice(-MAX_ROWS).reverse().map((stall) => {
        const [script] = stall.scripts.map(entry => scriptText(entry, t))
        return (
          <li key={stall.id}>
            <button type="button" className={css.stall} onClick={() => { openStall(stall) }}>
              <span className={css.time}>{timeText(stall.at, t)}</span>
              <span className={css.what}>
                <span>{t(stall.source === 'host' ? 'stalls.host' : 'stalls.window')}</span>
                {script !== undefined && <span className={css.where}>{[script.name, script.where].filter(Boolean).join(' · ')}</span>}
              </span>
              <span className={css.figure}>{durationText(stall.durationMs, t)}</span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

interface Row {
  readonly key: string
  readonly name: string
  readonly where: string
  readonly value: number
  readonly figures: readonly string[]
}

/** A list of measured rows whose bar shows each value against the largest one. */
function MeasuredTable({ caption, headers, rows }: {
  readonly caption?: string
  readonly headers: readonly [string, ...string[]]
  readonly rows: readonly Row[]
}) {
  const largest = rows.reduce((left, row) => Math.max(left, row.value), 0)
  return (
    <table className={css.table}>
      {caption !== undefined && <caption>{caption}</caption>}
      <thead><tr>{headers.map(header => <th key={header} scope="col">{header}</th>)}</tr></thead>
      <tbody>
        {rows.map(row => (
          <tr key={row.key}>
            <td>
              <span className={css.name}>{row.name}</span>
              {row.where !== '' && <span className={css.where} title={row.where}>{row.where}</span>}
              <span className={css.bar} aria-hidden="true" style={{ '--bar': largest === 0 ? 0 : row.value / largest } as CSSProperties} />
            </td>
            {row.figures.map((figure, index) => <td key={headers[index + 1]} className={css.figure}>{figure}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function Hotspots({ view, t }: { readonly view: HotspotView; readonly t: PerfTranslate }) {
  const host = view.host.map((row, index): Row => ({
    key: String(index), name: functionText(row.name, t), where: locationText(row.url, row.line), value: row.selfMs,
    figures: [durationText(row.selfMs, t), durationText(row.totalMs, t)],
  }))
  const scripts = view.window.map((row, index): Row => ({
    key: String(index), ...scriptText(row, t), value: row.durationMs,
    figures: [durationText(row.durationMs, t)],
  }))
  const quiet = view.profiledMs === 0 ? 'fn.noProfile' : 'fn.idle'
  return (
    <div className={css.tables}>
      {scripts.length > 0 && <MeasuredTable caption={t('fn.window')} headers={[t('fn.script'), t('fn.time')]} rows={scripts} />}
      {host.length === 0
        ? <p className={css.empty}>{t(quiet)}</p>
        : <MeasuredTable caption={t('fn.host')} headers={[t('fn.function'), t('fn.self'), t('fn.total')]} rows={host} />}
      {view.profiledMs > 0 && (
        <p className={css.note}>
          {t('fn.coverage', { busy: durationText(view.hostBusyMs, t), covered: durationText(view.profiledMs, t) })}
          {view.partial && ` ${t('fn.partial')}`}
        </p>
      )}
    </div>
  )
}

function Processes({ rows, hostPid, t }: {
  readonly rows: readonly ProcessView[]
  readonly hostPid: number | undefined
  readonly t: PerfTranslate
}) {
  if (rows.length === 0) return <p className={css.empty}>{t('processes.empty')}</p>
  return (
    <MeasuredTable headers={[t('processes.command'), 'CPU', t('lane.memory')]} rows={rows.map((row): Row => ({
      key: String(row.pid), name: `${processName(row, hostPid, t)} · ${String(row.pid)}`, where: row.command, value: row.cpuPercent,
      figures: [percentText(row.cpuPercent), memoryText(row.rssBytes)],
    }))} />
  )
}

/** Name a process by its role: the Host, a Chromium process type, or its executable. */
function processName(row: ProcessView, hostPid: number | undefined, t: PerfTranslate): string {
  if (row.pid === hostPid) return t('processes.host')
  const type = /--type=([\w-]+)/u.exec(row.command)?.[1]
  if (type === 'renderer') return t('processes.window')
  if (type === 'gpu-process') return t('processes.gpu')
  if (type !== undefined) return type
  const executable = /^"([^"]+)"/u.exec(row.command)?.[1] ?? row.command.split(' ')[0] ?? ''
  return executable.split(/[\\/]/u).at(-1) ?? executable
}

function SnapshotItem({ row, t }: { readonly row: SnapshotRow; readonly t: PerfTranslate }) {
  const { copied, onCopy } = useClipboardCopy(row.directory)
  return (
    <li className={css.snapshot}>
      <span className={css.what}>
        <span>{timeText(row.at, t)} · {reasonText(row.reason, t)}</span>
        <span className={css.where} title={row.directory}>{row.directory}</span>
      </span>
      <Button size="sm" variant="outline" onClick={onCopy}>{t(copied ? 'copied' : 'copyPath')}</Button>
    </li>
  )
}

function reasonText(reason: string, t: PerfTranslate): string {
  switch (reason) {
    case 'manual': return t('reason.manual')
    case 'range': return t('reason.range')
    case 'cpu': return t('reason.cpu')
    case 'memory': return t('reason.memory')
    case 'busy': return t('reason.busy')
    // A directory written by a newer version can carry a reason unknown here.
    default: return reason
  }
}

/** Show a read value, keeping the previous one while a newer one loads. */
function LoadedView<Value>({ loaded, refresh, t, children }: {
  readonly loaded: Loaded<Value>
  readonly refresh: () => void
  readonly t: PerfTranslate
  readonly children: (value: Value) => ReactNode
}) {
  return (
    <div className={css.loaded} aria-busy={loaded.loading}>
      {loaded.failed && <FailureNotice message={t('readFailed')} retryLabel={t('retry')} retryBusy={loaded.loading} onRetry={refresh} />}
      {loaded.value === undefined ? !loaded.failed && <p className={css.empty}>{t('loading')}</p> : children(loaded.value)}
    </div>
  )
}

/**
 * Render the chosen list for the selection, or for the period on screen without one.
 * @param props - page state, operations, and the translator.
 * @returns the list.
 */
export function DetailPanel({ state, openStall, refresh, t }: {
  readonly state: PerfState
  readonly openStall: (stall: Stall) => void
  readonly refresh: () => void
  readonly t: PerfTranslate
}) {
  const { detail, stalls, selection, shown, hostPid } = state
  const range = selection ?? shown
  const inRange = useMemo(
    () => stalls.filter(stall => stall.at <= range.to && stall.at + stall.durationMs >= range.from), [stalls, range.from, range.to],
  )
  switch (detail) {
    case 'stalls': return <StallList stalls={inRange} openStall={openStall} t={t} />
    case 'functions':
      return <LoadedView loaded={state.hotspots} refresh={refresh} t={t}>{view => <Hotspots view={view} t={t} />}</LoadedView>
    case 'processes':
      return (
        <LoadedView loaded={state.processes} refresh={refresh} t={t}>
          {rows => <Processes rows={rows} hostPid={hostPid} t={t} />}
        </LoadedView>
      )
    case 'snapshots': return (
      <LoadedView loaded={state.snapshots} refresh={refresh} t={t}>
        {rows => rows.length === 0
          ? <p className={css.empty}>{t('snapshots.empty')}</p>
          : <ul className={css.list}>{rows.map(row => <SnapshotItem key={row.directory} row={row} t={t} />)}</ul>}
      </LoadedView>
    )
  }
}
