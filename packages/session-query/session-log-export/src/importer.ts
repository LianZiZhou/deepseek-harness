/**
 * Stores one exported Session ZIP as new Sessions of a chosen Workspace. No Agent starts during an import.
 * @module
 */

import type { AttachmentStore, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { SessionId, SessionStore } from '@deepseek-ai/dsh-session'
import type { SessionDataService } from '@deepseek-ai/dsh-session-data'
import type {} from '@deepseek-ai/dsh-session-store'
import { sessionFormatCatalog } from '@deepseek-ai/dsh-session-format-catalog'
import type { SessionFormatEvent } from '@deepseek-ai/dsh-session-format'
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import type { SessionProjectionCache } from '@deepseek-ai/dsh-session-projection-cache'
import { attachmentRefsInEvents, fileEntryPath, mediaEntryPath } from './archive.ts'
import { openSessionLogArchive, readSessionLogs, SessionLogImportError } from './import-archive.ts'
import type { ImportedSessionLog, SessionLogArchive } from './import-archive.ts'
import { rewriteSessionLog } from './import-log.ts'
import type { ImportPermission, ImportRewrite } from './import-log.ts'
import type { SessionLogImportResult } from './import-types.ts'

/** Workspace receiving the imported conversation. */
export interface SessionLogImportWorkspace {
  /** Main directory of the default environment, used as the working directory of every imported Session. */
  readonly path: string
  readonly environmentId: string
  /**
   * Record the stored conversation as a member.
   * @param sessionId - imported root Session.
   */
  attachSession(sessionId: SessionId): Promise<void>
}

/** Host services one import uses. */
export interface SessionLogImportDependencies {
  readonly sessionData: Pick<SessionDataService, 'create'>
  readonly sessions: Pick<SessionStore, 'prepare'>
  readonly persistence: Pick<SessionPersistence, 'trash' | 'purge'>
  readonly attachments: Pick<AttachmentStore, 'saveImage' | 'saveFile'>
  /** Stores the title and activity the Session list shows before the conversation is opened; optional. */
  readonly projectionCache: Pick<SessionProjectionCache, 'write'> | undefined
  readonly permission: ImportPermission
  readonly agentPresets: ImportRewrite['agentPresets']
  /** Mint one Session id. */
  readonly createId: () => SessionId
  /** Report a contained failure. */
  readonly warn: (message: string) => void
}

/**
 * Import one archive. Validation finishes before anything is stored; a storage failure removes the Sessions already
 * written, while content-addressed attachments may remain.
 * @param deps - Host services.
 * @param bytes - complete archive.
 * @param maxExpandedBytes - largest accepted uncompressed size.
 * @param workspace - target Workspace.
 * @param signal - cancellation.
 * @returns the new Session id and counts.
 * @throws {SessionLogImportError} with the category the browser shows.
 */
export async function importSessionLogArchive(
  deps: SessionLogImportDependencies, bytes: Uint8Array, maxExpandedBytes: number,
  workspace: SessionLogImportWorkspace, signal: AbortSignal,
): Promise<SessionLogImportResult> {
  const archive = openSessionLogArchive(bytes, maxExpandedBytes)
  const logs = readSessionLogs(archive, workspace.path)
  const [root] = logs
  const ids = new Map<string, SessionId>(logs.map(log => [log.header.id, deps.createId()]))
  const { images, missing } = await storeAttachments(deps, archive, logs, signal)
  const rewrite: ImportRewrite = {
    ids, images, cwd: workspace.path, environmentId: workspace.environmentId,
    permission: deps.permission, agentPresets: deps.agentPresets,
  }
  const prepared = logs.map((log) => {
    const { header, events } = rewriteSessionLog(log, log === root, rewrite)
    try {
      // Storage reads apply this validation, so a log that fails it must not be written.
      const check = sessionFormatCatalog.createRestore(
        sessionFormatCatalog.encodeCurrentHeader({ ...header, delegationDepth: header.delegationDepth ?? 0 }, log.inheritedEventCount), { recovery: 'strict', validation: 'current' },
      )
      for (const event of events) check.decodeRow(sessionFormatCatalog.encodeCurrentEvent(event as SessionFormatEvent))
      check.finish()
    } catch (error) {
      throw new SessionLogImportError('invalid-log', `the imported Session log failed validation: ${String(error)}`, { cause: error })
    }
    return { header, events, inheritedEventCount: log.inheritedEventCount }
  })
  const stored: SessionId[] = []
  try {
    // The conversation is written last, so an interrupted import never lists one whose subagent logs are absent.
    for (const { header, events, inheritedEventCount } of prepared.reverse()) {
      signal.throwIfAborted()
      const data = await deps.sessionData.create(header, {
        seed: events, signal, ...header.isSeeded ? { inheritedEventCount } : {},
      })
      stored.push(header.id)
      try {
        const session = deps.sessions.prepare(data, { mode: 'restore' })
        await data.flush()
        await deps.projectionCache?.write(session).catch((error: unknown) => {
          deps.warn(`session import: the list entry of ${header.id} was not cached: ${String(error)}`)
        })
      } finally {
        await data.close()
      }
    }
    signal.throwIfAborted()
    // oxlint-disable-next-line typescript/no-non-null-assertion -- ids holds every log's id
    const sessionId = ids.get(root.header.id)!
    await workspace.attachSession(sessionId)
    return { sessionId, subagentCount: logs.length - 1, missingAttachments: missing }
  } catch (error) {
    await removeStored(deps, stored)
    signal.throwIfAborted()
    throw new SessionLogImportError('storage-failed', `the Session could not be stored: ${String(error)}`, { cause: error })
  }
}

async function removeStored(deps: SessionLogImportDependencies, stored: readonly SessionId[]): Promise<void> {
  for (const id of stored) {
    try {
      await deps.persistence.trash(id, { trashedAt: Date.now() })
      await deps.persistence.purge(id)
    } catch (error) {
      deps.warn(`session import: the incomplete Session ${id} was not removed: ${String(error)}`)
    }
  }
}

/** Store every attachment the logs name. One that cannot be stored keeps its reference and is counted. */
async function storeAttachments(
  deps: SessionLogImportDependencies, archive: SessionLogArchive, logs: readonly ImportedSessionLog[], signal: AbortSignal,
): Promise<{ readonly images: ReadonlyMap<string, ImageAttachmentRef>; readonly missing: number }> {
  const refs = attachmentRefsInEvents(logs.flatMap(log => log.events))
  const images = new Map<string, ImageAttachmentRef>()
  let missing = 0
  const store = async (path: string, save: (data: Uint8Array) => Promise<void>): Promise<void> => {
    signal.throwIfAborted()
    try {
      const data = archive.read(path)
      if (data === undefined) {
        missing += 1
        return
      }
      await save(data)
    } catch (error) {
      missing += 1
      deps.warn(`session import: ${path} was not stored: ${String(error)}`)
    }
  }
  for (const ref of refs.images.values()) {
    await store(mediaEntryPath(ref), async (data) => {
      const saved = await deps.attachments.saveImage({ data, mediaType: ref.mediaType })
      if (saved.attachmentId !== ref.attachmentId) images.set(ref.attachmentId, saved)
    })
  }
  for (const ref of refs.files.values()) {
    await store(fileEntryPath(ref), async (data) => {
      const saved = await deps.attachments.saveFile({ data, name: ref.name })
      if (saved.attachmentId !== ref.attachmentId) throw /* plain-error: the caller logs it and counts a missing attachment */ new Error('its content does not match the reference in the log')
    })
  }
  return { images, missing }
}
