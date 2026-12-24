/** Measures this window's long frames and input delay and reports them to the Host. */
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { WindowReport, WindowReportReply, WindowScript, WindowStallReport } from '../types.ts'

/** Script timing of a long animation frame; the DOM library does not declare it yet. */
interface ScriptTiming {
  readonly invoker?: string
  readonly sourceURL?: string
  readonly sourceFunctionName?: string
  /** Offset of the function in the script, -1 when unknown. */
  readonly sourceCharPosition?: number
  readonly duration: number
}

/** A `long-animation-frame` performance entry. */
interface LongFrame extends PerformanceEntry {
  readonly blockingDuration: number
  readonly scripts: readonly ScriptTiming[]
}

/** Interval until the Host answers with its own. */
const FIRST_INTERVAL_MS = 5_000
/** Input delays below this are not noticeable; it is also the shortest the Event Timing API can report cheaply. */
const INPUT_THRESHOLD_MS = 40
/** Stalls and scripts one report carries; the longest are kept. */
const MAX_STALLS = 10
const MAX_SCRIPTS = 5

/** Text that starts one plugin in a script the Host joined from several plugin bundles. */
const PLUGIN_START = /__ModuleLoader__\.load\(\{\s*id:\s*[`'"]([^`'"]+)[`'"]/gu

/** Finds the plugin a function of a joined script belongs to; without it every plugin would show the same long URL. */
class PluginLocator {
  readonly #starts = new Map<string, Promise<readonly { readonly at: number; readonly id: string }[]>>()

  /**
   * @param target - the window whose HTTP cache holds the scripts.
   */
  constructor(private readonly target: Window) {}

  /**
   * Locate one function.
   * @param url - the script's URL.
   * @param position - offset of the function in the script.
   * @returns the URL of the plugin's own bundle, or `url` when it is not a joined script or cannot be read.
   */
  async locate(url: string, position: number): Promise<string> {
    const joined = url.indexOf('/??')
    if (joined < 0 || position < 0) return url
    let starts = this.#starts.get(url)
    if (starts === undefined) { starts = this.#read(url); this.#starts.set(url, starts) }
    const found = (await starts).findLast(start => start.at <= position)
    return found === undefined ? url : `${url.slice(0, joined)}/${found.id}/client.js`
  }

  async #read(url: string): Promise<{ at: number; id: string }[]> {
    try {
      const text = await (await this.target.fetch(url, { cache: 'force-cache' })).text()
      return [...text.matchAll(PLUGIN_START)].map(match => ({ at: match.index, id: match[1] ?? '' }))
    }
    catch (_unreadable) {
      // The report then carries the joined URL.
      return []
    }
  }
}

/**
 * Report at the interval the Host asks for while the page is visible. A hidden page draws no frames, so it sends
 * nothing. Browsers without long-animation-frame entries never report.
 * @param target - the window to measure.
 * @param send - delivers one report.
 * @returns stops measuring and reporting.
 */
export function startWindowReports(
  target: Window & typeof globalThis, send: (report: WindowReport) => Promise<RemoteResult<WindowReportReply>>,
): () => void {
  if (!target.PerformanceObserver.supportedEntryTypes.includes('long-animation-frame')) return () => {}
  const { document, performance } = target
  let frames: LongFrame[] = []
  let inputDelayMs = 0
  let since = performance.now()
  let stallThresholdMs = 200
  let timer: number | undefined
  const plugins = new PluginLocator(target)
  let stopped = false

  const longFrames = new target.PerformanceObserver((list) => {
    // The entry type was checked above; frames that only waited for the display have no blocking time.
    for (const entry of list.getEntries() as LongFrame[]) if (entry.blockingDuration > 0) frames.push(entry)
  })
  longFrames.observe({ type: 'long-animation-frame' })
  const inputs = new target.PerformanceObserver((list) => {
    for (const entry of list.getEntries()) inputDelayMs = Math.max(inputDelayMs, entry.duration)
  })
  inputs.observe({ type: 'event', durationThreshold: INPUT_THRESHOLD_MS } as PerformanceObserverInit)

  const describeScript = async (script: ScriptTiming): Promise<WindowScript> => ({
    invoker: script.invoker ?? '', url: await plugins.locate(script.sourceURL ?? '', script.sourceCharPosition ?? -1),
    functionName: script.sourceFunctionName ?? '', durationMs: Math.round(script.duration),
  })
  const describeStall = async (frame: LongFrame, now: number): Promise<WindowStallReport> => ({
    agoMs: Math.round(now - frame.startTime), durationMs: Math.round(frame.duration),
    scripts: await Promise.all(
      [...frame.scripts].sort((left, right) => right.duration - left.duration).slice(0, MAX_SCRIPTS).map(describeScript),
    ),
  })
  const reset = (): void => { frames = []; inputDelayMs = 0; since = performance.now() }
  const take = async (): Promise<WindowReport> => {
    const now = performance.now()
    const stalls = frames
      .filter(frame => frame.duration >= stallThresholdMs)
      .sort((left, right) => right.duration - left.duration)
      .slice(0, MAX_STALLS)
    const report = {
      spanMs: Math.round(now - since), inputDelayMs: Math.round(inputDelayMs),
      blockedMs: Math.round(frames.reduce((sum, frame) => sum + Math.min(frame.duration, frame.startTime + frame.duration - since), 0)),
    }
    reset()
    return { ...report, stalls: await Promise.all(stalls.map(frame => describeStall(frame, now))) }
  }
  const schedule = (delay: number): void => {
    if (!stopped) timer = target.setTimeout(() => { void run() }, delay)
  }
  const run = async (): Promise<void> => {
    if (document.visibilityState === 'hidden') { reset(); schedule(FIRST_INTERVAL_MS); return }
    // A failed report is lost; the next one covers the time after it.
    const result = await send(await take())
    if (result.ok) stallThresholdMs = result.value.stallThresholdMs
    schedule(result.ok ? result.value.intervalMs : FIRST_INTERVAL_MS)
  }
  document.addEventListener('visibilitychange', reset)
  schedule(FIRST_INTERVAL_MS)
  return () => {
    stopped = true
    target.clearTimeout(timer)
    longFrames.disconnect()
    inputs.disconnect()
    document.removeEventListener('visibilitychange', reset)
  }
}
