/** Live compaction runs by Session, and the frames each follower still needs. */

import { addAbortListener } from 'node:events'
import type { CompactionProgressUpdate } from '@deepseek-ai/dsh-compaction'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { CompactionRun } from './run.ts'
import type { CompactionProgressFrame } from './types.ts'

/** What a follower already received. */
interface Position {
  readonly run: CompactionRun
  readonly attempt: number
  readonly revision: number
  readonly text: number
  readonly thinking: number
}

/**
 * One open progress stream. It keeps references to runs instead of queued frames, so a consumer that
 * reads slowly receives one frame with everything it missed.
 */
class Follower {
  /**
   * Runs with frames left to send: at most the one the consumer has seen part of, whose last frame
   * must still arrive, and the newest one.
   */
  private runs: CompactionRun[]
  private position: Position | undefined
  /** Whether an idle frame must follow the frames of {@link runs}. */
  private idle = false
  /** Whether a frame may be sent now; cleared by each frame, so frames keep the pace of the flushes. */
  private due = true
  private changed = Promise.withResolvers<void>()

  /** @param run - the running compaction, when there is one. */
  constructor(run: CompactionRun | undefined) {
    this.runs = run === undefined ? [] : [run]
  }

  /** Allow the next frame and wake the consumer. */
  flush(): void {
    this.due = true
    this.changed.resolve()
  }

  /**
   * Follow a compaction that just started.
   * @param run - the new run.
   */
  begin(run: CompactionRun): void {
    this.idle = false
    const [current] = this.runs
    this.runs = current?.ended === true && this.position?.run === current ? [current, run] : [run]
    this.flush()
  }

  /**
   * Stop following a run that will never end, because its Session left.
   * @param run - the abandoned run.
   */
  abandon(run: CompactionRun): void {
    this.runs = this.runs.filter(candidate => candidate !== run)
    this.idle = true
    this.flush()
  }

  /**
   * Send frames until cancellation.
   * @param signal - lifetime of the stream.
   * @returns the current state, then each change.
   */
  async *read(signal: AbortSignal): AsyncIterable<CompactionProgressFrame> {
    using _cancellation = addAbortListener(signal, () => { this.changed.resolve() })
    while (!signal.aborted) {
      const frame = this.take()
      if (frame !== undefined) {
        yield frame
        continue
      }
      await this.changed.promise
      this.changed = Promise.withResolvers()
    }
  }

  private take(): CompactionProgressFrame | undefined {
    if (!this.due) return undefined
    this.due = false
    const [run] = this.runs
    // Only the start of a stream and an abandoned run let a frame be sent without a run.
    if (run === undefined) {
      this.idle = false
      return { kind: 'idle' }
    }
    const frame = this.advance(run)
    if (run.ended) {
      this.runs.shift()
      this.due = this.runs.length > 0 || this.idle
    }
    return frame
  }

  /** Describe what changed in a run since the last frame. */
  private advance(run: CompactionRun): CompactionProgressFrame | undefined {
    const seen = this.position?.run === run ? this.position : undefined
    if (seen?.revision === run.revision) return undefined
    this.position = {
      run, attempt: run.attempt, revision: run.revision, text: run.text.length, thinking: run.thinking.length,
    }
    if (seen === undefined) return { kind: 'snapshot', run: run.status(), text: run.text, thinking: run.thinking }
    // The first request replaces none, so there is no earlier text to void.
    const restarted = seen.attempt !== 0 && seen.attempt !== run.attempt
    return {
      kind: 'delta',
      run: run.status(),
      text: restarted ? run.text : run.text.slice(seen.text),
      thinking: restarted ? run.thinking : run.thinking.slice(seen.thinking),
      ...restarted ? { restarted } : {},
    }
  }
}

/** The running compaction of one Session and the streams that follow the Session. */
interface Channel {
  live: { readonly session: Session; readonly run: CompactionRun } | undefined
  readonly followers: Set<Follower>
  /** Pending flush of streamed text; absent while nobody follows. */
  timer: ReturnType<typeof setTimeout> | undefined
}

/** Folds progress updates by Session and serves them to any number of followers. */
export class CompactionProgressFeed {
  private readonly channels = new Map<SessionId, Channel>()
  private readonly lifetime = new AbortController()

  /** @param flushMs - longest time streamed text waits to be sent together with later text. */
  constructor(private readonly flushMs: number) {}

  /**
   * Fold one update. Updates of a transaction whose start this feed did not see are ignored.
   * @param session - Session being compacted.
   * @param update - next update in emission order.
   */
  accept(session: Session, update: CompactionProgressUpdate): void {
    if (update.kind === 'start') {
      const channel = this.channel(session.id)
      const run = new CompactionRun(update)
      channel.live = { session, run }
      this.cancelTimer(channel)
      for (const follower of channel.followers) follower.begin(run)
      return
    }
    const channel = this.channels.get(session.id)
    const run = channel?.live?.run
    if (channel === undefined || run?.compactionId !== update.compactionId) return
    const revision = run.revision
    const urgent = run.apply(update)
    if (run.ended) channel.live = undefined
    if (urgent) this.flush(channel)
    else if (run.revision !== revision && channel.followers.size > 0) {
      channel.timer ??= setTimeout(() => { this.flush(channel) }, this.flushMs)
    }
    this.release(session.id, channel)
  }

  /**
   * Forget a compaction whose Session instance left before it closed.
   * @param session - the Session instance that is no longer live.
   */
  forget(session: Session): void {
    const channel = this.channels.get(session.id)
    if (channel?.live?.session !== session) return
    const { run } = channel.live
    channel.live = undefined
    this.cancelTimer(channel)
    for (const follower of channel.followers) follower.abandon(run)
    this.release(session.id, channel)
  }

  /**
   * Follow the compactions of one Session.
   * @param sessionId - Session to follow; it does not have to be loaded.
   * @param signal - lifetime of the consumer.
   * @returns the current state, then every change, until cancellation or {@link close}.
   */
  async *follow(sessionId: SessionId, signal: AbortSignal): AsyncIterable<CompactionProgressFrame> {
    const lifetime = AbortSignal.any([signal, this.lifetime.signal])
    if (lifetime.aborted) return
    const channel = this.channel(sessionId)
    const follower = new Follower(channel.live?.run)
    channel.followers.add(follower)
    try {
      yield* follower.read(lifetime)
    } finally {
      channel.followers.delete(follower)
      if (channel.followers.size === 0) this.cancelTimer(channel)
      this.release(sessionId, channel)
    }
  }

  /** End every stream and drop every run. */
  close(): void {
    this.lifetime.abort()
    for (const channel of this.channels.values()) this.cancelTimer(channel)
    this.channels.clear()
  }

  private channel(sessionId: SessionId): Channel {
    let channel = this.channels.get(sessionId)
    if (channel === undefined) {
      channel = { live: undefined, followers: new Set(), timer: undefined }
      this.channels.set(sessionId, channel)
    }
    return channel
  }

  private flush(channel: Channel): void {
    this.cancelTimer(channel)
    for (const follower of channel.followers) follower.flush()
  }

  private cancelTimer(channel: Channel): void {
    clearTimeout(channel.timer)
    channel.timer = undefined
  }

  /** Drop a channel that holds neither a run nor a follower. */
  private release(sessionId: SessionId, channel: Channel): void {
    if (channel.live === undefined && channel.followers.size === 0 && this.channels.get(sessionId) === channel) {
      this.channels.delete(sessionId)
    }
  }
}
