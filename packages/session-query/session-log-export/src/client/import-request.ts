/** Browser request that sends one exported ZIP to the Host import route. */

import { SESSION_LOG_IMPORT_ROUTE } from '../routes.ts'
import type { SessionLogImportFailureReason, SessionLogImportResult } from '../import-types.ts'

/** Outcome of one file; `request-failed` covers transport failures and answers without an outcome. */
export type SessionLogImportOutcome =
  | { readonly ok: true; readonly result: SessionLogImportResult }
  | { readonly ok: false; readonly reason: SessionLogImportFailureReason | 'request-failed' }

/** Page global a shell installs when the Host runs in another execution context. */
interface PageTransportGlobal {
  __DSH_TRANSPORT__?: { fetch?: (input: string | URL, init: RequestInit) => Promise<Response> }
}

const FAILURE_REASONS: ReadonlySet<unknown> = new Set<SessionLogImportFailureReason>([
  'busy', 'workspace-not-found', 'too-large', 'unreadable-archive', 'not-session-export', 'unsupported-version', 'invalid-log', 'storage-failed',
])

/**
 * Import one archive.
 * @param file - ZIP chosen in the browser.
 * @param workspaceId - Workspace receiving the conversation.
 * @param signal - cancels the request; the Host then removes what this file stored.
 * @returns the outcome; it never rejects.
 */
export async function importSessionArchive(file: Blob, workspaceId: string, signal: AbortSignal): Promise<SessionLogImportOutcome> {
  const send = (globalThis as PageTransportGlobal).__DSH_TRANSPORT__?.fetch ?? ((input, init) => fetch(input, init))
  const url = new URL(`${SESSION_LOG_IMPORT_ROUTE}?${new URLSearchParams({ workspaceId }).toString()}`, document.baseURI)
  try {
    const response = await send(url.href, { method: 'POST', body: file, headers: { 'content-type': 'application/zip' }, signal })
    if (!response.ok) return { ok: false, reason: 'request-failed' }
    return outcomeOf(await response.json())
  } catch (_transportOrInvalidJson) {
    return { ok: false, reason: 'request-failed' }
  }
}

function outcomeOf(body: unknown): SessionLogImportOutcome {
  const { ok, value, error } = record(body)
  const { sessionId, subagentCount, missingAttachments } = record(value)
  if (ok === true && typeof sessionId === 'string' && typeof subagentCount === 'number' && typeof missingAttachments === 'number') {
    return { ok: true, result: { sessionId, subagentCount, missingAttachments } }
  }
  const { reason } = record(error)
  return { ok: false, reason: isReason(reason) ? reason : 'request-failed' }
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
}

function isReason(value: unknown): value is SessionLogImportFailureReason {
  return FAILURE_REASONS.has(value)
}
