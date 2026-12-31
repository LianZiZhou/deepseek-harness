/**
 * 有等待上限的模型目录读取。
 * 供应商的目录可能来自网络，会话的创建不能一直等它。超过上限时先用上一次的结果，读取在后台继续。
 */
import { isDeepStrictEqual } from 'node:util'
import type { ModelRoute } from './types.ts'

/** 一次读取的结果；读取失败时带有原因。 */
export type Reading<Value> = { readonly value: Value } | { readonly error: unknown }

/** 一次正在进行的读取，由同时需要它的调用者共用。 */
interface Run {
  /** 读取结束或等待超时后完成。 */
  readonly wait: Promise<void>
  readonly release: () => void
  readonly timer: ReturnType<typeof setTimeout>
  /** 等待已经超时。 */
  late: boolean
}

/** 按模型读取一种信息，记住每个模型的上一次结果。 */
export class BoundedReads<Value> {
  private readonly latest = new Map<string, Reading<Value>>()
  private readonly running = new Map<string, Run>()
  /** 目录变化的次数。 */
  private changes = 0

  /**
   * @param load - 读取一个模型的信息。
   * @param waitMs - 等待的上限，从读取开始时计算。
   * @param arrived - 超时的读取带回了不同的结果。
   */
  constructor(
    private readonly load: (route: ModelRoute) => Promise<Value>,
    private readonly waitMs: () => number,
    private readonly arrived: () => void,
  ) {}

  /**
   * 读取一个模型的信息，最多等到上限。
   * @param route - 模型。
   * @returns 最新的结果；超时后为上一次的结果，从未读到过时为 undefined。
   */
  async read(route: ModelRoute): Promise<Reading<Value> | undefined> {
    const key = JSON.stringify([route.provider, route.model])
    await (this.running.get(key) ?? this.start(key, route)).wait
    return this.latest.get(key)
  }

  /** 目录变了：正在等待的读取会重新读一次，已经超时的读取不再使用。 */
  invalidate(): void {
    this.changes += 1
    for (const [key, run] of this.running) if (run.late) this.running.delete(key)
  }

  /** 结束全部等待，之后到达的结果不再使用。 */
  close(): void {
    for (const run of this.running.values()) {
      clearTimeout(run.timer)
      run.release()
    }
    this.running.clear()
  }

  private start(key: string, route: ModelRoute): Run {
    const { promise: wait, resolve: release } = Promise.withResolvers<void>()
    const timer = setTimeout(() => {
      run.late = true
      release()
    }, this.waitMs())
    const run: Run = { wait, release, timer, late: false }
    this.running.set(key, run)
    void this.finish(key, route, run)
    return run
  }

  private async finish(key: string, route: ModelRoute, run: Run): Promise<void> {
    let reading: Reading<Value>
    let changes: number
    do {
      changes = this.changes
      reading = await this.attempt(route)
      if (this.running.get(key) !== run) return
    } while (changes !== this.changes)
    this.running.delete(key)
    clearTimeout(run.timer)
    const previous = this.latest.get(key)
    this.latest.set(key, reading)
    run.release()
    if (run.late && !sameReading(previous, reading)) this.arrived()
  }

  private async attempt(route: ModelRoute): Promise<Reading<Value>> {
    try {
      return { value: await this.load(route) }
    } catch (error) {
      return { error }
    }
  }
}

/** 两次失败视为相同，即使说明不同；否则持续失败的目录会让会话不断重新读取。 */
function sameReading(left: Reading<unknown> | undefined, right: Reading<unknown>): boolean {
  if (left === undefined) return false
  return 'error' in left ? 'error' in right : isDeepStrictEqual(left, right)
}
