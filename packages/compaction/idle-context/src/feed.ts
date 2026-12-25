/** Status streams of idle Sessions. */

import { addAbortListener } from 'node:events'
import type { SessionId } from '@deepseek-ai/dsh-session'

/** Tells the followers of a Session that its state may have changed; each follower reads the state itself. */
export class IdleFeed {
  private readonly followers = new Map<SessionId, Set<() => void>>()
  private readonly lifetime = new AbortController()

  /**
   * Wake the followers of one Session.
   * @param sessionId - the changed Session.
   */
  changed(sessionId: SessionId): void {
    for (const wake of this.followers.get(sessionId) ?? []) wake()
  }

  /** Wake every follower, after a change of the settings. */
  allChanged(): void {
    for (const sessionId of this.followers.keys()) this.changed(sessionId)
  }

  /**
   * Yield once at the start and once after changes; changes that arrive together or while the consumer is busy yield once.
   * @param sessionId - Session to follow; it does not have to be loaded.
   * @param signal - lifetime of the consumer.
   * @returns the moments at which the state must be read, until cancellation or {@link close}.
   */
  async *follow(sessionId: SessionId, signal: AbortSignal): AsyncIterable<void> {
    const lifetime = AbortSignal.any([signal, this.lifetime.signal])
    let next = Promise.withResolvers<void>()
    const wake = (): void => { next.resolve() }
    const followers = this.followers.get(sessionId) ?? new Set()
    this.followers.set(sessionId, followers.add(wake))
    using _cancellation = addAbortListener(lifetime, wake)
    try {
      while (!lifetime.aborted) {
        next = Promise.withResolvers()
        yield
        await next.promise
      }
    } finally {
      followers.delete(wake)
      if (followers.size === 0) this.followers.delete(sessionId)
    }
  }

  /** End every stream. */
  close(): void {
    this.lifetime.abort()
  }
}
