/** The Host's end of the messages that Electron Main relays between Host processes. */

import { z } from 'zod'
import type { DesktopKeeperMessage } from '../types.ts'
import type { PeerFrame } from './request-peer.ts'

/** Parent IPC operations the links use; `process` satisfies it. */
export interface KeeperChannel {
  readonly connected: boolean
  send?(message: DesktopKeeperMessage, callback: (error: Error | null) => void): boolean
  on(event: 'message', listener: (message: unknown) => void): unknown
}

/** An earlier Host process that still keeps work. */
export interface AnnouncedKeeper {
  readonly keeper: number
  /** What it kept when it was replaced, as that release described it. */
  readonly units: unknown
  /** The process ended before its work did. */
  readonly lost: boolean
}

const messageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('keepers'),
    keepers: z.array(z.strictObject({ keeper: z.int(), units: z.unknown(), lost: z.boolean() })),
  }),
  z.object({ type: z.literal('keeper-gone'), keeper: z.int() }),
  z.object({ type: z.literal('keeper-frame'), keeper: z.int().exactOptional(), frame: z.unknown() }),
])

/** Receives the frames of one relayed connection. */
export interface KeeperLinkEnd {
  receive(frame: unknown): void
  /** The keeping process ended. */
  gone(): void
}

/** Routes relayed frames; created before the Host reports that it is starting, so no announcement is missed. */
export class KeeperLinks {
  private readonly announced = new Map<number, AnnouncedKeeper>()
  private readonly ends = new Map<number, KeeperLinkEnd>()
  private follower: ((frame: unknown) => void) | undefined
  private flushed: Promise<unknown> = Promise.resolve()

  /** @param channel - private parent connection. */
  constructor(private readonly channel: KeeperChannel) {
    channel.on('message', (value) => {
      const parsed = messageSchema.safeParse(value)
      if (!parsed.success) return
      const message = parsed.data
      if (message.type === 'keepers') for (const keeper of message.keepers) this.announced.set(keeper.keeper, keeper)
      else if (message.type === 'keeper-gone') {
        // It can end before this Host connects to it.
        const announced = this.announced.get(message.keeper)
        if (announced !== undefined) this.announced.set(message.keeper, { ...announced, lost: true })
        this.ends.get(message.keeper)?.gone()
      }
      else if (message.keeper === undefined) this.follower?.(message.frame)
      else this.ends.get(message.keeper)?.receive(message.frame)
    })
  }

  /** Keepers that Main announced when it started this process. */
  get keepers(): readonly AnnouncedKeeper[] { return [...this.announced.values()] }

  /** Resolves once every frame queued so far was written to the channel or could not be. */
  get idle(): Promise<unknown> { return this.flushed }

  /**
   * Connect to a keeper.
   * @param keeper - announced process.
   * @param end - receives its frames.
   * @returns the sender of frames to it.
   */
  connect(keeper: number, end: KeeperLinkEnd): (frame: PeerFrame) => void {
    this.ends.set(keeper, end)
    return (frame) => { this.post({ type: 'keeper-frame', keeper, frame }) }
  }

  /**
   * Serve as a keeper from now on.
   * @param receive - accepts the frames of whichever Host follows.
   * @returns the sender of frames to that Host.
   */
  serve(receive: (frame: unknown) => void): (frame: PeerFrame) => void {
    this.follower = receive
    return (frame) => { this.post({ type: 'keeper-frame', frame }) }
  }

  /**
   * Tell Main what this keeper keeps now, for the case that it ends before the next Host asks.
   * @param units - work description that the next Host reads.
   */
  report(units: unknown): void { this.post({ type: 'keeper-units', units }) }

  private post(message: DesktopKeeperMessage): void {
    const { channel } = this
    if (!channel.connected || channel.send === undefined) return
    const written = Promise.withResolvers<void>()
    // A failed write means that the parent is gone, which its `disconnect` event reports.
    channel.send(message, () => { written.resolve() })
    this.flushed = Promise.all([this.flushed, written.promise])
  }
}
