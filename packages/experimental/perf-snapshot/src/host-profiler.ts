/** Continuous low-rate CPU profile of the Host main thread, cut into consecutive segments. */

import { Session, type Profiler } from 'node:inspector'

/** Title prefix of the console profiles used for the segments. */
const TITLE_PREFIX = 'dsh-perf-recording '

/** One finished segment. */
export interface ProfileSegment {
  /** Unix milliseconds. */
  readonly from: number
  readonly to: number
  readonly profile: Profiler.Profile
}

/**
 * Profiles the thread that created it. V8 rebuilds its function table, which can take 100 ms, whenever no profile is
 * running; overlapping console profiles avoid that, because the next segment starts before the current one ends.
 */
export class HostProfiler {
  readonly #session = new Session()
  #generation = 0
  #from = 0
  #finished: Profiler.Profile | undefined

  /**
   * Start the first segment.
   * @param samplingIntervalUs - V8 sampling interval in microseconds.
   * @throws when the inspector is unavailable in this process.
   */
  constructor(samplingIntervalUs: number) {
    this.#session.connect()
    try {
      this.#session.on('Profiler.consoleProfileFinished', ({ params }) => {
        if (params.title === this.#title()) this.#finished = params.profile
      })
      this.#post('Profiler.enable')
      this.#post('Profiler.setSamplingInterval', { interval: samplingIntervalUs })
      // V8 takes the profile's start time first and builds its function table afterwards.
      this.#from = Date.now()
      this.#evaluate(`profile(${JSON.stringify(this.#title())})`)
    }
    catch (error) {
      this.#session.disconnect()
      throw error
    }
  }

  /**
   * End the current segment and start the next one.
   * @returns The ended segment, or `undefined` when other code ended it early.
   */
  rotate(): ProfileSegment | undefined {
    const ended = this.#title()
    const next = `${TITLE_PREFIX}${String(this.#generation + 1)}`
    const at = Date.now()
    // Both calls run in one evaluation, so the finished event arrives before it returns.
    this.#evaluate(`profile(${JSON.stringify(next)}); profileEnd(${JSON.stringify(ended)})`)
    const segment = this.#take(at)
    this.#generation += 1
    this.#from = at
    return segment
  }

  /**
   * End profiling.
   * @returns The last segment, or `undefined` when other code ended it early.
   */
  stop(): ProfileSegment | undefined {
    try {
      const at = Date.now()
      this.#evaluate(`profileEnd(${JSON.stringify(this.#title())})`)
      return this.#take(at)
    }
    finally {
      this.#session.disconnect()
    }
  }

  #take(to: number): ProfileSegment | undefined {
    const profile = this.#finished
    this.#finished = undefined
    return profile === undefined ? undefined : { from: this.#from, to, profile }
  }

  #title(): string {
    return `${TITLE_PREFIX}${String(this.#generation)}`
  }

  /** Send one request; a session connected to its own thread answers before `post` returns. */
  #post(method: string, params?: object): void {
    const failures: Error[] = []
    this.#session.post(method, params, (error) => { if (error !== null) failures.push(error) })
    for (const failure of failures) throw failure
  }

  // The command-line API reaches V8's console even when the application replaced `globalThis.console`.
  #evaluate(expression: string): void {
    let failure: string | undefined
    this.#session.post('Runtime.evaluate', { expression, includeCommandLineAPI: true, silent: true }, (error, result) => {
      if (error !== null) failure = error.message
      else if (result.exceptionDetails !== undefined) failure = result.exceptionDetails.text
    })
    if (failure !== undefined) throw /* plain-error: the recorder logs it, and no caller reads a code */ new Error(`Host CPU profiling failed: ${failure}`)
  }
}
