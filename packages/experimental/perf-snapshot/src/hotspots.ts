/** Merges V8 CPU profiles of one period into a list of functions by self time. */

import type { HotFunction } from './types.ts'

/** Call-frame fields read from a V8 profile. */
export interface ProfileFrame {
  readonly functionName: string
  readonly url: string
  /** 0-based, -1 when unknown. */
  readonly lineNumber: number
}

/** The parts of a V8 `Profiler.Profile` used here. */
export interface CpuProfile {
  readonly nodes: readonly { readonly id: number; readonly callFrame: ProfileFrame; readonly children?: readonly number[] | undefined }[]
  /** Microseconds on the profiler's own clock. */
  readonly startTime: number
  readonly endTime: number
  readonly samples?: readonly number[] | undefined
  /** Microseconds between successive samples; the first counts from `startTime`. */
  readonly timeDeltas?: readonly number[] | undefined
}

/** A profile placed on the wall clock. */
export interface PlacedProfile {
  /** Unix milliseconds of the profile's `startTime`. */
  readonly from: number
  readonly profile: CpuProfile
}

const IDLE = '(idle)'
const ROOT = '(root)'

/** Adds profiles one at a time, so the caller can release each before it reads the next. */
export class HotspotAccumulator {
  readonly #functions = new Map<string, { name: string; url: string; line: number; self: number; total: number }>()
  #busyUs = 0
  #coveredUs = 0

  /**
   * @param from - Start of the period in Unix milliseconds.
   * @param to - End of the period.
   */
  constructor(private readonly from: number, private readonly to: number) {}

  /**
   * Add the samples of one profile that fall inside the period.
   * @param placed - The profile and its start on the wall clock.
   */
  add(placed: PlacedProfile): void {
    const { from, profile } = placed
    const { nodes, samples = [], timeDeltas = [] } = profile
    const self = new Map<number, number>()
    let elapsed = 0
    for (let index = 0; index < samples.length; index++) {
      elapsed += timeDeltas[index] ?? 0
      // A sample stands for the time until the next one.
      const duration = Math.max(0, timeDeltas[index + 1] ?? profile.endTime - profile.startTime - elapsed)
      const at = from + elapsed / 1_000
      const node = samples[index]
      if (node === undefined || at < this.from || at > this.to) continue
      self.set(node, (self.get(node) ?? 0) + duration)
      this.#coveredUs += duration
    }
    const byId = new Map(nodes.map(node => [node.id, node]))
    const isChild = new Set(nodes.flatMap(node => node.children ?? []))
    // Post-order walk without recursion: generated code can nest deeper than the JavaScript stack allows.
    const total = new Map<number, number>()
    const stack = nodes.filter(node => !isChild.has(node.id)).map(node => ({ id: node.id, done: false }))
    const active = new Map<string, number>()
    while (stack.length > 0) {
      const top = stack[stack.length - 1]
      const node = top === undefined ? undefined : byId.get(top.id)
      if (top === undefined || node === undefined) { stack.pop(); continue }
      const { callFrame } = node
      const key = `${callFrame.functionName}\0${callFrame.url}\0${String(callFrame.lineNumber)}`
      if (!top.done) {
        top.done = true
        active.set(key, (active.get(key) ?? 0) + 1)
        for (const child of node.children ?? []) stack.push({ id: child, done: false })
        continue
      }
      stack.pop()
      const own = self.get(node.id) ?? 0
      const sum = own + (node.children ?? []).reduce((acc, child) => acc + (total.get(child) ?? 0), 0)
      total.set(node.id, sum)
      const depth = (active.get(key) ?? 1) - 1
      active.set(key, depth)
      if (sum === 0 || callFrame.functionName === IDLE || callFrame.functionName === ROOT) continue
      this.#busyUs += own
      let entry = this.#functions.get(key)
      if (entry === undefined) {
        entry = { name: callFrame.functionName, url: callFrame.url, line: callFrame.lineNumber + 1, self: 0, total: 0 }
        this.#functions.set(key, entry)
      }
      entry.self += own
      // Only the outermost frame of a recursive function adds its total.
      if (depth === 0) entry.total += sum
    }
  }

  /**
   * Read the merged result.
   * @param limit - Number of functions kept.
   * @returns Functions by self time, the busy time, and the time covered by the added samples.
   */
  result(limit: number): { functions: HotFunction[]; busyMs: number; coveredMs: number } {
    const functions = [...this.#functions.values()]
      .sort((left, right) => right.self - left.self || right.total - left.total)
      .slice(0, limit)
      .map(({ name, url, line, self, total }): HotFunction => ({
        name, url, line: Math.max(0, line), selfMs: tenth(self / 1_000), totalMs: tenth(total / 1_000),
      }))
    return { functions, busyMs: tenth(this.#busyUs / 1_000), coveredMs: tenth(this.#coveredUs / 1_000) }
  }
}

/**
 * Sum the time a whole profile spent outside `(idle)`.
 * @param profile - A V8 CPU profile.
 * @returns Busy milliseconds.
 */
export function busyMs(profile: CpuProfile): number {
  const idle = new Set(profile.nodes.filter(node => node.callFrame.functionName === IDLE).map(node => node.id))
  const { samples = [], timeDeltas = [] } = profile
  let busy = 0
  for (let index = 0; index < samples.length; index++) {
    const node = samples[index]
    if (node !== undefined && !idle.has(node)) busy += Math.max(0, timeDeltas[index + 1] ?? 0)
  }
  return busy / 1_000
}

function tenth(value: number): number {
  return Math.round(value * 10) / 10
}
