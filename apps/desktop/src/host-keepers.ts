/** Host processes that stay behind after an update or restart, because commands and terminals still run in them. */

import type { DesktopKeeperMessage } from '@deepseek-ai/dsh-desktop-host/types'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { awaitHostExit, type DesktopHostChannel, type DesktopHostChild, type DesktopOwnedChild } from './host-process.ts'
import {
  KeeperRecords, keeperReplySchema, reconnectKeeper, waitForKeeperExit, type KeeperOffer, type KeeperReply,
} from './keeper-bridge.ts'

/** keeper 答复移交请求的时限；它只创建监听端点。 */
const DETACH_MS = 10_000

/** 跨整包安装保留工作所需的设置。 */
export interface DesktopKeeperBridgeOptions {
  /** 移交记录的专用目录。缺失时创建；已存在时必须归当前用户独占，不能是链接。 */
  readonly directory: string
  /** 旧 Main 退出后 keeper 等待新 Main 的毫秒数，最多一小时；超过后它结束所有工作。 */
  readonly leaseMs: number
  /** 每个重连进程确认退出后调用一次；省略时只等待退出，缺少进程号时无法等待。旧副本可在启动时清理。 */
  readonly onReconnectedExit?: (pid: number) => void | Promise<void>
}

/** 新 Main 接替旧 Main 的结果。 */
export interface DesktopKeeperRestoration {
  /** 重新连接的 keeper 数。 */
  readonly restored: number
  /** 未能重新连接的 keeper 数；首个 Host 会把其中的任务报告为失败。 */
  readonly lost: number
  /** 旧 Main 传给 {@link DesktopHostKeepers.prepareInstall} 的值。 */
  readonly formats?: unknown
}

interface Handoff {
  /** 先等上一次撤回结束，再等本次记录落盘。只删除本次成功写入的记录。 */
  write: Promise<boolean>
  /** 一旦开始撤回，不再保存记录或确认移交。 */
  withdrawal?: Promise<void>
}

interface Keeper extends DesktopOwnedChild {
  /** 运行文件和进程生命周期都不依赖当前安装。 */
  readonly independent: boolean
  /** 等待答复的移交请求。 */
  asked?: { readonly request: string; readonly answer: PromiseWithResolvers<KeeperReply | undefined> }
  /** What the process keeps, in the words of its release; Main only passes it on. */
  units: unknown
  /** The process ended while no running Host followed it. */
  lost: boolean
}

const messageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('keeper-frame'), keeper: z.int().optional(), frame: z.unknown() }),
  z.object({ type: z.literal('keeper-units'), units: z.unknown() }),
])

function send(child: DesktopHostChild, message: DesktopKeeperMessage): void {
  // A failed write means that the process is ending, which its exit reports.
  if (child.connected) child.send(message, () => {})
}

/** 移交前已经结束或无法重新连接的进程。 */
const endedChild: DesktopHostChild = { connected: false, send: () => false, kill: () => false }

/**
 * Owns the kept processes for the lifetime of the application, tells each new Host about them, and relays the messages
 * between the two. Both can run a later release than Main, so the relayed frames stay unread.
 */
export class DesktopHostKeepers {
  private readonly kept = new Map<number, Keeper>()
  private readonly reclaiming = new Set<Promise<void>>()
  private current: { readonly child: DesktopHostChild; readonly stopping: () => boolean } | undefined
  private nextId = 1
  private readonly records: KeeperRecords | undefined
  /** 可能存在移交记录或已确认移交的 keeper。 */
  private handoff: Handoff | undefined

  /** @param bridge - 省略时不支持跨整包安装保留工作。 */
  constructor(private readonly bridge?: DesktopKeeperBridgeOptions) {
    this.records = bridge === undefined ? undefined : new KeeperRecords(bridge.directory)
  }

  /** 仍在运行的 keeper 数。 */
  get active(): number { return this.live.length }

  /** 现有 keeper 是否都能在安装整包时继续运行；停止 Host 前检查。 */
  get canPrepareInstall(): boolean { return this.bridge !== undefined && this.live.every(({ independent }) => independent) }

  /** Connects every spawned Host; pass it to each {@link DesktopHostProcess}. */
  readonly channel: DesktopHostChannel = {
    attach: (child, host) => {
      this.current = { child, stopping: () => host.stopping() }
      if (this.kept.size > 0) {
        send(child, { type: 'keepers', keepers: [...this.kept].map(([keeper, { units, lost }]) => ({ keeper, units, lost })) })
        for (const [id, { lost }] of this.kept) if (lost) this.kept.delete(id)
      }
      return message => this.receive(child, message)
    },
  }

  /**
   * Take over a Host whose application is disposed.
   * @param owned - process that keeps running.
   * @param units - what it keeps, as it reported it.
   * @param independent - 进程从安装目录之外的文件运行，且不会随 Main 退出而被系统终止。
   */
  keep(owned: DesktopOwnedChild, units: unknown, independent = false): void {
    const id = this.nextId++
    const keeper: Keeper = { ...owned, units, lost: false, independent }
    this.kept.set(id, keeper)
    if (this.current?.child === owned.child) this.current = undefined
    void owned.exited.then(() => {
      keeper.asked?.answer.resolve(undefined)
      const { current } = this
      if (current !== undefined) send(current.child, { type: 'keeper-gone', keeper: id })
      // A Host that is stopping has already returned its work, so the next one reports the loss.
      if (current?.child.connected === true && !current.stopping()) this.kept.delete(id)
      else keeper.lost = true
    })
  }

  /**
   * 让所有 keeper 在 Main 退出后等待新的 Main。Host 停止后、安装程序启动前调用；成功后直接退出，不能再调用 {@link stop}。
   * @param formats - 原样交给新 Main 的 JSON 数据，用于判断它的 Host 能否接替这些工作；没有 keeper 时也会保存。
   * @returns 已移交的 keeper 数。任何一个无法移交时全部撤回并 reject，它们仍属于当前 Main。
   */
  async prepareInstall(formats?: unknown): Promise<{ keepers: number }> {
    const { bridge, records } = this
    if (bridge === undefined || records === undefined || !this.canPrepareInstall) {
      throw new HarnessError('desktop keeper: kept work cannot outlive this installation', 'KEEPER_HANDOFF_UNSUPPORTED')
    }
    const handoff: Handoff = { write: this.abortInstall().then(() => false) }
    this.handoff = handoff
    const checkActive = (): void => {
      if (handoff.withdrawal !== undefined) {
        throw new HarnessError('desktop keeper: the handoff was withdrawn', 'KEEPER_HANDOFF_ABORTED')
      }
    }
    try {
      await handoff.write
      checkActive()
      const entries = await Promise.all([...this.kept.values()].map(async (keeper) => {
        const request = randomUUID()
        const offer = keeper.lost ? undefined : await this.offer(keeper, request, bridge.leaseMs)
        return { keeper, request, offer }
      }))
      checkActive()
      // 没有 keeper 时，新 Main 仍需用 formats 判断能否继续已保存的会话。
      if (entries.length > 0 || formats !== undefined) {
        const keepers = entries.map(({ keeper: { units }, offer }) => ({ units, offer }))
        handoff.write = records.save({ formats, keepers }).then(() => true)
        await handoff.write
        checkActive()
      }
      // 记录落盘后才确认。此前 Main 异常退出时 keeper 按应用退出处理。
      const detached = await Promise.all(entries.map(async ({ keeper, request, offer }) => {
        if (offer === undefined) return false
        const reply = await this.ask(keeper, request, { type: 'keeper-detach-commit', request })
        if (reply !== undefined && reply.type !== 'keeper-detached') {
          throw new HarnessError('desktop keeper: unexpected answer to the handoff', 'KEEPER_HANDOFF_INVALID_REPLY')
        }
        return reply !== undefined
      }))
      checkActive()
      return { keepers: detached.filter(Boolean).length }
    } catch (error) {
      if (this.handoff === handoff) await this.abortInstall()
      throw error
    }
  }

  /** 撤回移交，等待进行中的写入结束并删除记录。并发撤回共享同一次清理，keeper 重新随当前 Main 退出。 */
  async abortInstall(): Promise<void> {
    const { handoff } = this
    if (handoff === undefined) return
    handoff.withdrawal ??= this.withdraw(handoff)
    try { await handoff.withdrawal }
    finally { if (this.handoff === handoff) this.handoff = undefined }
  }

  private async withdraw(handoff: Handoff): Promise<void> {
    for (const { child, asked } of this.live) {
      asked?.answer.resolve(undefined)
      if (child.connected) child.send({ type: 'keeper-detach-abort' }, () => { /* 写入失败表示进程正在结束。 */ })
    }
    // 保存错误由 prepareInstall 报告；撤回只需等原子替换结束，再删除记录。
    const [write] = await Promise.allSettled([handoff.write])
    if (write.status === 'fulfilled' && write.value) await this.records?.remove()
  }

  /**
   * 重新连接上一个 Main 移交的 keeper。每次启动都在首个 Host 之前调用一次；安装没有发生时也适用。
   * @returns 连接结果。记录无法读取时报告到控制台并返回零，keeper 会在期限到达后自行结束。
   */
  async restoreAfterInstall(): Promise<DesktopKeeperRestoration> {
    if (this.current !== undefined) {
      throw new HarnessError('desktop keeper: kept work must be restored before the first Host starts', 'KEEPER_RESTORE_TOO_LATE')
    }
    const { records } = this
    if (records === undefined) return { restored: 0, lost: 0 }
    let record: Awaited<ReturnType<KeeperRecords['load']>>
    try { record = await records.load() }
    catch (error) { console.error('desktop keeper: the handoff record cannot be read', error) }
    if (record === undefined) return { restored: 0, lost: 0 }
    const results = await Promise.all(record.keepers.map(async ({ units, offer }) => {
      if (offer === undefined) return { units }
      try { return { units, keeper: await reconnectKeeper(offer) } }
      catch (error) {
        console.error('desktop keeper: kept work cannot be reconnected', error)
        return { units }
      }
    }))
    let restored = 0
    for (const { units, keeper } of results) {
      if (keeper === undefined) {
        this.kept.set(this.nextId++, { child: endedChild, exited: Promise.resolve(), units, lost: true, independent: true })
        continue
      }
      restored += 1
      this.keep(keeper, units, true)
      const { pid } = keeper.child
      const reclaim = this.bridge?.onReconnectedExit
      if (pid !== undefined) {
        // 断开连接时立即告知 Host 工作已丢失，副本必须等进程退出后再回收。
        const cleanup = keeper.exited.then(async () => {
          await waitForKeeperExit(pid)
          await reclaim?.(pid)
        }).catch((error: unknown) => { console.warn('desktop keeper: old runtime cleanup failed', error) })
        this.reclaiming.add(cleanup)
        void cleanup.then(() => { this.reclaiming.delete(cleanup) })
      }
      keeper.listen((message) => { this.receive(keeper.child, message) })
    }
    // 密钥已经使用。此前异常退出时，下次启动会把这些工作报告为丢失。
    await records.remove()
    return { restored, lost: results.length - restored, ...record.formats === undefined ? {} : { formats: record.formats } }
  }

  /**
   * End every kept process together with its work.
   * @returns 等待本地进程退出及重连进程的回收尝试结束；本地进程在 SIGKILL 后仍未退出时拒绝。
   */
  async stop(): Promise<void> {
    if (this.handoff !== undefined) await this.abortInstall()
    await Promise.all([...this.kept.values()].map(async (keeper) => {
      if (keeper.child.connected) keeper.child.send({ type: 'shutdown' }, () => { /* The exit is awaited either way. */ })
      await awaitHostExit(keeper)
    }))
    this.kept.clear()
    await Promise.all(this.reclaiming)
  }

  private get live(): Keeper[] { return [...this.kept.values()].filter(({ lost }) => !lost) }

  /** 请求 keeper 创建端点；进程先结束时返回 undefined。 */
  private async offer(keeper: Keeper, request: string, leaseMs: number): Promise<KeeperOffer | undefined> {
    const reply = await this.ask(keeper, request, { type: 'keeper-detach-prepare', request, leaseMs })
    if (reply === undefined) return undefined
    if (reply.type !== 'keeper-detach-ready') {
      throw new HarnessError('desktop keeper: unexpected answer to the handoff', 'KEEPER_HANDOFF_INVALID_REPLY')
    }
    return { id: reply.id, token: reply.token, pid: keeper.child.pid }
  }

  private async ask(
    keeper: Keeper, request: string, message: { readonly type: string; readonly request: string; readonly leaseMs?: number },
  ): Promise<KeeperReply | undefined> {
    if (keeper.lost) return undefined
    const answer = Promise.withResolvers<KeeperReply | undefined>()
    const asked = keeper.asked = { request, answer }
    // 不支持移交的旧版 Host 会忽略请求。
    const timer = setTimeout(() => {
      answer.reject(new HarnessError('desktop keeper: a process did not answer the handoff', 'KEEPER_HANDOFF_TIMEOUT'))
    }, DETACH_MS)
    keeper.child.send(message, (error) => { if (error !== null) answer.reject(error) })
    try {
      const reply = await answer.promise
      if (reply?.type === 'keeper-detach-failed') {
        throw new HarnessError(`desktop keeper: a process refused the handoff: ${reply.error}`, 'KEEPER_HANDOFF_REFUSED')
      }
      return reply
    } finally {
      clearTimeout(timer)
      // 撤回后的重试可能已经发出新的请求。
      if (keeper.asked === asked) delete keeper.asked
    }
  }

  private receive(child: DesktopHostChild, value: unknown): boolean {
    const reply = keeperReplySchema.safeParse(value)
    if (reply.success) {
      const asked = [...this.kept.values()].find(keeper => keeper.child === child)?.asked
      if (asked?.request === reply.data.request) asked.answer.resolve(reply.data)
      return true
    }
    const parsed = messageSchema.safeParse(value)
    if (!parsed.success) return false
    const message = parsed.data
    const own = [...this.kept].find(([, keeper]) => keeper.child === child)
    if (message.type === 'keeper-units') {
      if (own !== undefined) own[1].units = message.units
    } else if (own !== undefined) {
      if (this.current !== undefined) send(this.current.child, { type: 'keeper-frame', keeper: own[0], frame: message.frame })
    } else if (child === this.current?.child && message.keeper !== undefined) {
      const target = this.kept.get(message.keeper)
      if (target !== undefined) send(target.child, { type: 'keeper-frame', frame: message.frame })
    }
    return true
  }
}
