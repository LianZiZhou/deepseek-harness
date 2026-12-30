/**
 * Pure helpers for moving Sessions to the persistence trash: which stored
 * Sessions a Session owns, and how a refused move is reported.
 * @module @deepseek-ai/dsh-workspace/src/trash
 */

import type { SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import { SessionAlreadyOwnedError, SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
import type { SessionTrashFailure } from './types.ts'

/**
 * The subagent and side Sessions a Session owns, transitively, in
 * breadth-first order. Forks and rewinds are independent conversations and
 * are never owned.
 * @param root - the owning Session.
 * @param headers - candidate headers.
 * @returns owned Session ids, nearest first, excluding `root`.
 */
export function ownedDescendants(root: SessionId, headers: Iterable<SessionHeader>): SessionId[] {
  const byParent = new Map<SessionId, SessionId[]>()
  for (const header of headers) {
    if (header.parentSession === undefined || (header.origin !== 'subagent' && header.origin !== 'side')) continue
    byParent.set(header.parentSession, [...byParent.get(header.parentSession) ?? [], header.id])
  }
  const owned: SessionId[] = []
  const seen = new Set<SessionId>([root])
  const frontier = [root]
  for (let index = 0; index < frontier.length; index++) {
    for (const child of byParent.get(frontier[index] as SessionId) ?? []) {
      if (seen.has(child)) continue
      seen.add(child)
      owned.push(child)
      frontier.push(child)
    }
  }
  return owned
}

/**
 * Classify one refused move.
 * @param sessionId - the Session that stayed.
 * @param error - the backend refusal.
 * @returns the reported failure.
 */
export function trashFailure(sessionId: SessionId, error: unknown): SessionTrashFailure {
  const message = error instanceof Error ? error.message : String(error)
  if (error instanceof SessionAlreadyOwnedError) return { sessionId, reason: 'held', message }
  if (error instanceof SessionPersistenceNotFoundError) return { sessionId, reason: 'not-found', message }
  return { sessionId, reason: 'failed', message }
}
