/**
 * Run a full garbage collection while no Agent works. V8 starts one only after further allocation, so an idle Host
 * otherwise keeps the garbage of its last turns until the next one.
 * @see [Use this package](../README.md#use-this-package)
 */

import type { Context } from '@deepseek-ai/cordis'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'

/** Longest interval between two checks, in milliseconds. */
const MAX_CHECK_INTERVAL_MS = 60_000

/** Heap growth since the previous collection below which another one is not worth its pause. */
const MIN_GROWTH_BYTES = 32 * 1024 * 1024

/** Collects all garbage of this process and returns the freed pages to the operating system. */
export type CollectGarbage = () => Promise<void>

/**
 * Obtain V8's collector without starting the process with `--expose-gc`.
 * @returns the collector, or undefined in a runtime without V8 flag access, such as the browser Worker.
 */
export function garbageCollector(): CollectGarbage | undefined {
  try {
    setFlagsFromString('--expose-gc')
    const gc = runInNewContext('gc') as NodeJS.GCFunction
    // Later contexts, such as those of plugins, do not receive the global.
    setFlagsFromString('--no-expose-gc')
    // Only the last-resort flavor also releases the emptied pages.
    return async () => { await gc({ type: 'major', execution: 'async', flavor: 'last-resort' }) }
  } catch (_flagsUnavailable) {
    return undefined
  }
}

/** Runs one full collection per idle period in which the heap has grown. */
export class IdleCollection {
  private lastActivity = performance.now()
  private collectedHeap = 0
  /** Whether an Agent worked, or a caller asked, since the previous collection. */
  private due = true
  private collecting = false

  /**
   * @param ctx - Host context carrying the Agent registry.
   * @param idleMs - milliseconds without Agent activity before a collection; 0 leaves collection to V8.
   * @param collect - collector of this process, or undefined when the runtime has none.
   * @param heapUsed - current heap use in bytes, garbage included.
   */
  constructor(
    private readonly ctx: Context,
    private readonly idleMs: number,
    private readonly collect: CollectGarbage | undefined,
    private readonly heapUsed: () => number = () => process.memoryUsage().heapUsed,
  ) {}

  /** Register activity observers and the periodic check; both end with the context's fiber. */
  start(): void {
    if (this.idleMs === 0 || this.collect === undefined) return
    const { ctx } = this
    const active = (): void => {
      this.lastActivity = performance.now()
      this.due = true
    }
    ctx.on('agent/status', active, { global: true })
    ctx.on('session/event', active, { global: true })
    ctx.effect(() => {
      const timer = setInterval(() => {
        void this.check().catch((error: unknown) => {
          ctx.logger.warn(`session-controller: idle garbage collection failed: ${String(error)}`)
        })
      }, Math.min(MAX_CHECK_INTERVAL_MS, this.idleMs))
      timer.unref()
      return () => { clearInterval(timer) }
    }, 'session-controller: idle garbage collection')
  }

  /** Collect at the next idle check even if the heap has not grown, because live objects became garbage. */
  request(): void {
    this.collectedHeap = 0
    this.due = true
  }

  /**
   * Collect when every Agent has been idle long enough and the heap has grown since the previous collection. Growth
   * without Agent work, such as from a plugin's timer, is left to V8: a full collection blocks the Host in proportion
   * to its live heap, and would otherwise repeat at every check.
   */
  async check(): Promise<void> {
    if (this.collect === undefined || this.collecting || !this.due
      || performance.now() - this.lastActivity < this.idleMs
      || this.ctx.agents.list().some(agent => agent.status !== 'idle')
      || this.heapUsed() - this.collectedHeap < MIN_GROWTH_BYTES) return
    this.collecting = true
    this.due = false
    try {
      // A request during the collection replaces this marker and asks for another one.
      this.collectedHeap = Infinity
      await this.collect()
      if (this.collectedHeap === Infinity) this.collectedHeap = this.heapUsed()
    } finally {
      this.collecting = false
    }
  }
}
