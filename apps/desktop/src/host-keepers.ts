/** Host processes that stay behind after an update or restart, because commands and terminals still run in them. */

import type { DesktopKeeperMessage } from '@deepseek-ai/dsh-desktop-host/types'
import { z } from 'zod'
import { awaitHostExit, type DesktopHostChannel, type DesktopHostChild, type DesktopOwnedChild } from './host-process.ts'

interface Keeper extends DesktopOwnedChild {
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

/**
 * Owns the kept processes for the lifetime of the application, tells each new Host about them, and relays the messages
 * between the two. Both can run a later release than Main, so the relayed frames stay unread.
 */
export class DesktopHostKeepers {
  private readonly kept = new Map<number, Keeper>()
  private current: { readonly child: DesktopHostChild; readonly stopping: () => boolean } | undefined
  private nextId = 1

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
   */
  keep(owned: DesktopOwnedChild, units: unknown): void {
    const id = this.nextId++
    const keeper: Keeper = { ...owned, units, lost: false }
    this.kept.set(id, keeper)
    if (this.current?.child === owned.child) this.current = undefined
    void owned.exited.then(() => {
      const { current } = this
      if (current !== undefined) send(current.child, { type: 'keeper-gone', keeper: id })
      // A Host that is stopping has already returned its work, so the next one reports the loss.
      if (current?.child.connected === true && !current.stopping()) this.kept.delete(id)
      else keeper.lost = true
    })
  }

  /**
   * End every kept process together with its work.
   * @returns after all of them exited; rejects when one survives SIGKILL.
   */
  async stop(): Promise<void> {
    await Promise.all([...this.kept.values()].map(async (keeper) => {
      if (keeper.child.connected) keeper.child.send({ type: 'shutdown' }, () => { /* The exit is awaited either way. */ })
      await awaitHostExit(keeper)
    }))
    this.kept.clear()
  }

  private receive(child: DesktopHostChild, value: unknown): boolean {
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
