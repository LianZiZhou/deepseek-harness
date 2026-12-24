// @vitest-environment jsdom
/** The performance tab over a fake Remote: live stream, periods, selection, lists, saving, and failures. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HotspotView, PerfFrame, RecordingStatus, Stall, TimelinePoint, TimeRange } from '../src/types.ts'
import { en } from '../src/client/locales.ts'
import { PerfModel } from '../src/client/model.ts'
import { PerformanceTab, type PerformanceTabProps } from '../src/client/PerformanceTab.tsx'

const NOW = Date.UTC(2026, 0, 2, 12)
const HOUR = 3_600_000
const models: PerfModel[] = []
beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setInterval', 'clearInterval'] }) })
afterEach(() => { cleanup(); for (const model of models.splice(0)) model.dispose(); vi.useRealTimers() })

const status: RecordingStatus = { recording: true, since: NOW - 2 * HOUR, bytes: 3 * 1024 * 1024, retentionHours: 24, error: undefined }
const point = (at: number, more: Partial<TimelinePoint> = {}): TimelinePoint => (
  { at, spanMs: 1_000, cpuPercent: 30, rssBytes: 512 * 1024 * 1024, heapBytes: 1024 * 1024, hostBusyPercent: 12, hostDelayMs: 20, ...more }
)
const stall: Stall = {
  id: 'one', source: 'window', at: NOW - 60_000, durationMs: 640,
  scripts: [{ invoker: 'BUTTON.onclick', url: 'http://h/plugins/@deepseek-ai/dsh-demo/client.js', functionName: 'open', durationMs: 600 }],
}
const hotspots: HotspotView = {
  host: [{ name: '', url: '/x/node_modules/@deepseek-ai/dsh-session/lib/index.js', line: 120, selfMs: 400, totalMs: 900 }],
  window: stall.scripts, hostBusyMs: 400, profiledMs: 5_000, partial: true,
}
const processes = [
  { pid: 9, ppid: 1, cpuPercent: 40, rssBytes: 1024 * 1024, command: '/opt/app/electron --type=renderer' },
  { pid: 7, ppid: 1, cpuPercent: 10, rssBytes: 1024 * 1024, command: 'node host.js' },
]
const opening: PerfFrame = { type: 'opening', status, points: [point(NOW - 1_000), point(NOW)], stalls: [stall], processes, hostPid: 7 }

function draw() {
  const pending: PerfFrame[] = [opening]
  let wake = (): void => {}
  let end: Error | undefined
  const push = async (frame: PerfFrame): Promise<void> => { await act(async () => { pending.push(frame); wake() }) }
  const fail = async (): Promise<void> => { await act(async () => { end = new Error('gone'); wake() }) }
  const closed = vi.fn(async () => {})
  const openStream = vi.fn(() => ({
    async *[Symbol.asyncIterator]() {
      while (true) {
        const value = pending.shift()
        if (value !== undefined) yield { value, accept: () => {} }
        else if (end !== undefined) { const error = end; end = undefined; throw error }
        else await new Promise<void>((resolve) => { wake = resolve })
      }
    },
    dispose: closed,
  }))
  const ok = <T,>(value: T) => ({ ok: true as const, value })
  const remote = {
    watch: vi.fn(),
    status: vi.fn(async () => ok(status)),
    timeline: vi.fn(async (_range: TimeRange) => ok({ points: [point(NOW - HOUR / 2, { cpuPercent: 77 })], stalls: [] as Stall[] })),
    hotspots: vi.fn(async (_range: TimeRange, _signal: AbortSignal): Promise<unknown> => ok(hotspots)),
    processes: vi.fn(async (_at: number) => ok([processes[1]])),
    snapshots: vi.fn(async () => ok([{ directory: '/s/snapshot-1-busy', at: NOW, reason: 'busy' }, { directory: '/s/snapshot-0-new', at: NOW, reason: 'new' }])),
    setRecording: vi.fn(async (recording: boolean) => ok({ ...status, recording })),
    save: vi.fn(async (_request: object): Promise<unknown> => ok({ directory: '/s/snapshot-2-range', errors: [] })),
  }
  const model = new PerfModel(remote as never, openStream as never)
  models.push(model)
  const props = (visible: boolean): PerformanceTabProps => ({
    ...model.actions, t: makeTranslate(en), usePerformance: bindSnapshotSelector(model.state), useTabInfo: () => ({ tab: { visible } }),
  }) as never
  const view = render(<PerformanceTab {...props(true)} />)
  const hide = (): void => { view.rerender(<PerformanceTab {...props(false)} />) }
  return { remote, openStream, closed, push, fail, hide, model }
}

const lane = (id: string) => within(document.querySelector<HTMLElement>(`[data-lane="${id}"]`)!)
const tab = (name: string) => { fireEvent.click(screen.getByRole('tab', { name })) }
const chart = (): HTMLElement => {
  const slider = screen.getByRole('slider')
  slider.getBoundingClientRect = () => ({ left: 0, width: 300 }) as DOMRect
  slider.setPointerCapture = () => {}
  return slider
}
const drag = (from: number, to: number): void => {
  const slider = chart()
  fireEvent.pointerDown(slider, { button: 0, clientX: from })
  fireEvent.pointerMove(slider, { clientX: to })
  fireEvent.pointerUp(slider, { clientX: to })
}

it('shows the live load and follows new observations', async () => {
  const page = draw()
  expect(await lane('cpu').findByText('30%', { selector: '[class*=number]' })).toBeTruthy()
  expect(lane('window').getByText(en['lane.windowAbsent'])).toBeTruthy()
  await page.push({ type: 'sample', status, point: point(NOW + 1_000, { cpuPercent: 210, windowBusyPercent: 5 }), processes })
  expect(lane('cpu').getByText('210%', { selector: '[class*=number]' })).toBeTruthy()
  expect(lane('window').queryByText(en['lane.windowAbsent'])).toBeNull()
  expect(screen.getByText(/2 h recorded · 3/u)).toBeTruthy()
})

it('streams only while the tab is visible', async () => {
  const page = draw()
  await lane('cpu').findByText('30%', { selector: '[class*=number]' })
  expect(page.openStream).toHaveBeenCalledOnce()
  page.hide()
  expect(page.closed).toHaveBeenCalledOnce()
})

it('opens a stall as the functions that ran during it', async () => {
  const page = draw()
  fireEvent.click(await screen.findByRole('button', { name: /BUTTON\.onclick/u }))
  expect(await screen.findByText('dsh-session/lib/index.js:120')).toBeTruthy()
  expect(page.remote.hotspots.mock.lastCall?.[0]).toEqual({ from: stall.at - 500, to: stall.at + 1_140 })
  expect(screen.getByText('open · dsh-demo/client.js')).toBeTruthy()
  expect(screen.getByRole('button', { name: en['save.range'] })).toBeTruthy()
})

it('selects by dragging, saves the selection, and clears it with a click', async () => {
  const page = draw()
  await lane('cpu').findByText('30%', { selector: '[class*=number]' })
  drag(200, 100)
  const range = { from: NOW - 200_000, to: NOW - 100_000 }
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['save.range'] })) })
  expect(page.remote.save).toHaveBeenCalledExactlyOnceWith({ range })
  expect(screen.getByText(/snapshot-2-range/u)).toBeTruthy()
  drag(150, 150)
  expect(screen.queryByRole('button', { name: en.clearSelection })).toBeNull()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['save.now'] })) })
  expect(page.remote.save).toHaveBeenLastCalledWith({})
})

it('extends a selection from the keyboard and clears it with Escape', async () => {
  const page = draw()
  await lane('cpu').findByText('30%', { selector: '[class*=number]' })
  const slider = chart()
  fireEvent.keyDown(slider, { key: 'ArrowLeft' })
  expect(page.model.state.getSnapshot().selection).toBeUndefined()
  fireEvent.keyDown(slider, { key: 'ArrowLeft', shiftKey: true })
  fireEvent.keyDown(slider, { key: 'ArrowLeft', shiftKey: true })
  const { from, to } = page.model.state.getSnapshot().selection!
  expect([Math.round(NOW - from), Math.round(NOW - to)]).toEqual([9_000, 3_000])
  fireEvent.keyDown(slider, { key: 'Escape' })
  expect(page.model.state.getSnapshot().selection).toBeUndefined()
})

it('reads older periods from the recording and refreshes them', async () => {
  const page = draw()
  await lane('cpu').findByText('30%', { selector: '[class*=number]' })
  await act(async () => { fireEvent.click(screen.getByRole('radio', { name: en['period.hour'] })) })
  expect(page.remote.timeline.mock.lastCall?.[0]).toEqual({ from: NOW - HOUR, to: NOW })
  expect(lane('cpu').getByText('77%', { selector: '[class*=number]' })).toBeTruthy()
  await act(async () => { vi.advanceTimersByTime(10_000) })
  expect(page.remote.timeline).toHaveBeenCalledTimes(2)
  await act(async () => { fireEvent.click(screen.getByRole('radio', { name: en['period.all'] })) })
  expect(page.remote.timeline.mock.lastCall?.[0].from).toBe(status.since)
})

it('names processes by role and reads the recorded ones for a selection', async () => {
  const page = draw()
  await lane('cpu').findByText('30%', { selector: '[class*=number]' })
  tab(en['detail.processes'])
  expect(screen.getByText(`${en['processes.window']} · 9`)).toBeTruthy()
  expect(screen.getByText(`${en['processes.host']} · 7`)).toBeTruthy()
  drag(100, 200)
  await waitFor(() => { expect(screen.queryByText(`${en['processes.window']} · 9`)).toBeNull() })
  expect(page.remote.processes).toHaveBeenCalledExactlyOnceWith(NOW - 100_000)
})

it('lists snapshots, including one whose reason it does not know', async () => {
  draw()
  tab(en['detail.snapshots'])
  expect(await screen.findByText(new RegExp(en['reason.busy'], 'u'))).toBeTruthy()
  expect(screen.getByText(/· new$/u)).toBeTruthy()
})

it('keeps the last functions when a refresh fails and offers a retry', async () => {
  const page = draw()
  tab(en['detail.functions'])
  await screen.findByText('dsh-session/lib/index.js:120')
  page.remote.hotspots.mockResolvedValueOnce({ ok: false, error: new Error('gone') })
  await act(async () => { vi.advanceTimersByTime(10_000) })
  expect(screen.getByText(en.readFailed)).toBeTruthy()
  expect(screen.getByText('dsh-session/lib/index.js:120')).toBeTruthy()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.retry })) })
  expect(screen.queryByText(en.readFailed)).toBeNull()
})

it('tells a busy save from a failed one', async () => {
  const page = draw()
  await lane('cpu').findByText('30%', { selector: '[class*=number]' })
  const save = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: en['save.now'] })) })
  page.remote.save.mockResolvedValueOnce({ ok: false, error: { code: 'perfSnapshot/busy' } })
  await save()
  expect(screen.getByText(en['save.busy'])).toBeTruthy()
  page.remote.save.mockResolvedValueOnce({ ok: false, error: { code: 'perfSnapshot/storage' } })
  await save()
  expect(screen.getByRole('alert').textContent).toBe(en['save.failed'])
})

it('pauses the recording and shows a write failure', async () => {
  const page = draw()
  await lane('cpu').findByText('30%', { selector: '[class*=number]' })
  await act(async () => { fireEvent.click(screen.getByRole('switch', { name: en.recording })) })
  expect(page.remote.setRecording).toHaveBeenCalledExactlyOnceWith(false)
  expect(screen.getByText(en.paused)).toBeTruthy()
  await page.push({ type: 'sample', status: { ...status, error: 'ENOSPC' }, point: point(NOW + 1), processes })
  expect(screen.getByText(en.writeFailed)).toBeTruthy()
})

it('reconnects on request after the stream ended for good', async () => {
  const page = draw()
  await lane('cpu').findByText('30%', { selector: '[class*=number]' })
  await page.fail()
  expect(screen.getByText(en.lost)).toBeTruthy()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.retry })) })
  expect(page.openStream).toHaveBeenCalledTimes(2)
  await page.push(opening)
  expect(screen.queryByText(en.lost)).toBeNull()
})
