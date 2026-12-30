/** What one window measures and sends, driven by delivered performance entries and a manual clock. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { WindowReport, WindowReportReply } from '../src/types.ts'
import { startWindowReports } from '../src/client/window-reports.ts'

type Deliver = (list: { getEntries: () => object[] }) => void

function fakeWindow(supported = ['long-animation-frame', 'event']) {
  const observers = new Map<string, Deliver>()
  const disconnect = vi.fn()
  class Observer {
    static readonly supportedEntryTypes = supported
    constructor(private readonly deliver: Deliver) {}
    observe({ type }: { type: string }): void { observers.set(type, this.deliver) }
    disconnect = disconnect
  }
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  const fetch = vi.fn(async (_url: string) => new Response(''))
  const target = {
    PerformanceObserver: Observer, document, performance: { now: () => Date.now() }, fetch,
    setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout,
  } as never
  const deliver = (type: string, ...entries: object[]): void => { observers.get(type)?.({ getEntries: () => entries }) }
  return { target, document, deliver, fetch, disconnect, observers }
}

const reply: WindowReportReply = { intervalMs: 1_000, stallThresholdMs: 100 }
const accept = () => vi.fn(async (_report: WindowReport) => ({ ok: true as const, value: reply }))
const script = (more = {}) => ({ invoker: 'BUTTON.onclick', sourceURL: 'http://h/a.js', sourceFunctionName: 'f', duration: 90.4, ...more })

beforeEach(() => { vi.useFakeTimers({ now: 0 }) })
afterEach(() => { vi.useRealTimers() })

it('reports blocked time, input delay, and stalls, then follows the interval and threshold of the reply', async () => {
  const page = fakeWindow()
  const send = accept()
  const stop = startWindowReports(page.target, send)
  page.deliver('long-animation-frame',
    { startTime: 4_000, duration: 300, blockingDuration: 250, scripts: [script({ duration: 10 }), script()] },
    { startTime: 4_400, duration: 150, blockingDuration: 100, scripts: [] },
    { startTime: 4_600, duration: 900, blockingDuration: 0, scripts: [] })
  page.deliver('event', { duration: 72 }, { duration: 48 })
  await vi.advanceTimersByTimeAsync(5_000)
  expect(send).toHaveBeenCalledExactlyOnceWith({
    spanMs: 5_000, blockedMs: 450, inputDelayMs: 72,
    stalls: [{
      agoMs: 1_000, durationMs: 300,
      scripts: [
        { invoker: 'BUTTON.onclick', url: 'http://h/a.js', functionName: 'f', durationMs: 90 },
        { invoker: 'BUTTON.onclick', url: 'http://h/a.js', functionName: 'f', durationMs: 10 },
      ],
    }],
  })
  page.deliver('long-animation-frame', { startTime: 5_100, duration: 150, blockingDuration: 100, scripts: [] })
  await vi.advanceTimersByTimeAsync(1_000)
  expect(send.mock.lastCall?.[0]).toMatchObject({ spanMs: 1_000, blockedMs: 150, inputDelayMs: 0, stalls: [{ durationMs: 150 }] })
  stop()
  expect(page.disconnect).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(20_000)
  expect(send).toHaveBeenCalledTimes(2)
})

it('names the plugin inside a joined script and reads that script once', async () => {
  const page = fakeWindow()
  const text = 'window.__ModuleLoader__.load({id:`@x/one`,f(){}});\nwindow.__ModuleLoader__.load({id:`@x/two`,f(){}});'
  page.fetch.mockImplementation(async () => new Response(text))
  const send = accept()
  const stop = startWindowReports(page.target, send)
  const joined = 'http://h/plugins/??@x/one/client.js,@x/two/client.js&rev=1'
  const frame = { startTime: 0, duration: 300, blockingDuration: 250 }
  page.deliver('long-animation-frame', { ...frame, scripts: [
    script({ sourceURL: joined, sourceCharPosition: 60, duration: 3 }), script({ sourceURL: joined, sourceCharPosition: 30, duration: 2 }),
    script({ sourceURL: joined, sourceCharPosition: -1, duration: 1 }),
  ] })
  await vi.advanceTimersByTimeAsync(5_000)
  stop()
  expect(send.mock.lastCall?.[0].stalls[0]?.scripts.map(entry => entry.url))
    .toEqual(['http://h/plugins/@x/two/client.js', 'http://h/plugins/@x/one/client.js', joined])
  expect(page.fetch).toHaveBeenCalledTimes(1)
})

it('still reports a stall when the joined script cannot be read', async () => {
  const page = fakeWindow()
  page.fetch.mockRejectedValue(new TypeError('offline'))
  const send = accept()
  const stop = startWindowReports(page.target, send)
  page.deliver('long-animation-frame', { startTime: 0, duration: 300, blockingDuration: 250, scripts: [script({ sourceURL: 'http://h/??a,b', sourceCharPosition: 5 })] })
  await vi.advanceTimersByTimeAsync(5_000)
  stop()
  expect(send.mock.lastCall?.[0].stalls[0]?.scripts[0]?.url).toBe('http://h/??a,b')
})

it('sends nothing while hidden and drops what was measured across the change', async () => {
  const page = fakeWindow()
  const send = accept()
  const stop = startWindowReports(page.target, send)
  page.deliver('long-animation-frame', { startTime: 0, duration: 300, blockingDuration: 250, scripts: [] })
  page.document.visibilityState = 'hidden'
  page.document.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(10_000)
  expect(send).not.toHaveBeenCalled()
  page.document.visibilityState = 'visible'
  page.document.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(5_000)
  stop()
  expect(send.mock.lastCall?.[0]).toMatchObject({ blockedMs: 0, stalls: [] })
})

it('keeps reporting after a refused report', async () => {
  const page = fakeWindow()
  const send = vi.fn(async (_report: WindowReport) => ({ ok: false as const, error: new Error('gone') }))
  const stop = startWindowReports(page.target, send as never)
  await vi.advanceTimersByTimeAsync(10_000)
  stop()
  expect(send).toHaveBeenCalledTimes(2)
})

it('measures nothing in a browser without long animation frames', async () => {
  const page = fakeWindow(['event'])
  const send = accept()
  startWindowReports(page.target, send)()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(send).not.toHaveBeenCalled()
  expect(page.observers.size).toBe(0)
})
