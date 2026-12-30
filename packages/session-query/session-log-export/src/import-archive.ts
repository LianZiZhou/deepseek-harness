/**
 * Reads an exported Session ZIP and restores its logs to the current Session format.
 * Entries are decompressed one at a time, so the Host holds at most one expanded entry beside the parsed logs.
 * @module
 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import { unzipSync } from 'fflate'
import { SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { isSessionFormatJsonObject, parseSessionFormatLogFilename, SessionFormatUnsupportedMigrationError } from '@deepseek-ai/dsh-session-format'
import type { SessionFormatArtifact } from '@deepseek-ai/dsh-session-format'
import {
  createSessionFormatCatalogWithChildren, historicalSessionFormatCatalog, sessionFormatCatalog,
} from '@deepseek-ai/dsh-session-format-catalog'
import { historicalChildCatalogSource } from '@deepseek-ai/dsh-session-format-v3-to-v4'
import type { SessionLogImportFailureReason } from './import-types.ts'

/** A classified failure that stores no Session. `code` is constant; `reason` selects the browser's explanation. */
export class SessionLogImportError extends HarnessError {
  override readonly code: 'SESSION_LOG_IMPORT_FAILED'

  /**
   * @param reason - category the browser localizes.
   * @param message - diagnostic naming the archive entry or limit.
   * @param options - original failure.
   */
  constructor(readonly reason: SessionLogImportFailureReason, message: string, options?: ErrorOptions) {
    super(message, 'SESSION_LOG_IMPORT_FAILED', options)
    this.name = 'SessionLogImportError'
    this.code = 'SESSION_LOG_IMPORT_FAILED'
  }
}

/** One Session log restored to the current format, still carrying its exported identity. */
export interface ImportedSessionLog {
  readonly header: SessionFormatArtifact['header']
  readonly inheritedEventCount: SessionLogOffset
  readonly events: readonly SessionEvent[]
}

/** Random access to the entries of one archive held in memory. */
export interface SessionLogArchive {
  readonly names: ReadonlySet<string>
  /**
   * Decompress one entry.
   * @param name - exact entry name.
   * @returns the entry bytes, or undefined when the archive has no such entry.
   */
  read(name: string): Uint8Array | undefined
}

/**
 * List a ZIP archive's entries and check their declared sizes before any entry is decompressed.
 * @param bytes - complete archive.
 * @param maxExpandedBytes - largest accepted sum of the declared uncompressed sizes.
 * @returns the archive reader.
 * @throws {SessionLogImportError} `unreadable-archive` or `too-large`.
 */
export function openSessionLogArchive(bytes: Uint8Array, maxExpandedBytes: number): SessionLogArchive {
  const names = new Set<string>()
  let expanded = 0
  let duplicate: string | undefined
  const unzip = (select: (entry: { readonly name: string; readonly originalSize: number }) => boolean) => {
    try {
      return unzipSync(bytes, { filter: select })
    } catch (error) {
      throw new SessionLogImportError('unreadable-archive', `the file is not a readable ZIP archive: ${String(error)}`, { cause: error })
    }
  }
  unzip((entry) => {
    if (names.has(entry.name)) duplicate = entry.name
    names.add(entry.name)
    expanded += entry.originalSize
    return false
  })
  if (duplicate !== undefined) throw new SessionLogImportError('unreadable-archive', `the archive lists ${duplicate} twice`)
  if (expanded > maxExpandedBytes) {
    throw new SessionLogImportError('too-large', `the archive expands to ${expanded} bytes, more than the ${maxExpandedBytes}-byte limit`)
  }
  return {
    names,
    read: name => names.has(name) ? unzip(entry => entry.name === name)[name] : undefined,
  }
}

/** One log's parsed rows before format restoration. */
interface RawLog {
  readonly path: string
  readonly version: number
  readonly header: Readonly<Record<string, unknown>>
  readonly rows: readonly unknown[]
}

const SUBAGENT_LOG = /^subagents\/[^/]+\/([^/]+)$/u

/**
 * Restore the root log and every subagent log, migrating released older formats.
 * @param archive - open archive.
 * @param cwd - directory that replaces every exported one before validation, which refuses another platform's paths.
 * @returns the root log followed by its subagent descendants, parents before children.
 * @throws {SessionLogImportError} `not-session-export`, `unsupported-version`, or `invalid-log`.
 */
export function readSessionLogs(archive: SessionLogArchive, cwd: string): readonly [ImportedSessionLog, ...ImportedSessionLog[]] {
  const root: RawLog[] = []
  const children: RawLog[] = []
  for (const name of archive.names) {
    const child = SUBAGENT_LOG.exec(name)
    const version = parseSessionFormatLogFilename(child?.[1] ?? name)
    if (version === undefined) continue
    if (version > sessionFormatCatalog.currentVersion) {
      throw new SessionLogImportError('unsupported-version', `${name} uses a newer Session format than v${sessionFormatCatalog.currentVersion}`)
    }
    (child === null ? root : children).push(parseRows(archive, name, version, cwd))
  }
  const [main, ...extra] = root
  if (main === undefined) throw new SessionLogImportError('not-session-export', 'the archive has no Session log at its top level')
  if (extra.length > 0) throw new SessionLogImportError('invalid-log', 'the archive has more than one top-level Session log')
  try {
    return orderLogs(restoreLogs([main, ...children]))
  } catch (error) {
    if (error instanceof SessionLogImportError) throw error
    if (error instanceof SessionFormatUnsupportedMigrationError) {
      throw new SessionLogImportError('unsupported-version', error.message, { cause: error })
    }
    throw new SessionLogImportError('invalid-log', `the Session log failed validation: ${String(error)}`, { cause: error })
  }
}

function parseRows(archive: SessionLogArchive, path: string, version: number, cwd: string): RawLog {
  // The caller iterates archive.names.
  // oxlint-disable-next-line typescript/no-non-null-assertion -- listed entries always read
  const bytes = archive.read(path)!
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const rows: unknown[] = []
  try {
    // Lines are decoded separately, so a log larger than one JavaScript string stays readable.
    for (let start = 0; start < bytes.length;) {
      const newline = bytes.indexOf(0x0A, start)
      const end = newline === -1 ? bytes.length : newline
      const row: unknown = JSON.parse(decoder.decode(bytes.subarray(start, end)))
      rows.push(row)
      start = end + 1
    }
  } catch (error) {
    throw new SessionLogImportError('invalid-log', `${path} line ${rows.length + 1} is not valid JSON`, { cause: error })
  }
  const header = rows.shift()
  if (!isSessionFormatJsonObject(header) || header['version'] !== version || typeof header['id'] !== 'string') {
    throw new SessionLogImportError('invalid-log', `${path} has no Session header for format v${version}`)
  }
  return { path, version, header: { ...header, cwd }, rows }
}

/** Restore every log; an older parent's subagent catalog is completed from the child logs in the same archive. */
function restoreLogs(logs: readonly RawLog[]): ImportedSessionLog[] {
  const historical = new Map<RawLog, SessionFormatArtifact>()
  for (const log of logs) {
    if (log.version > historicalSessionFormatCatalog.currentVersion) continue
    historical.set(log, restore(log, historicalSessionFormatCatalog))
  }
  return logs.map((log) => {
    const facts = historical.has(log)
      ? [...historical]
        .filter(([, child]) => child.header.origin === 'subagent' && child.header.parentSession === log.header['id'])
        .map(([source, child]) => ({ ...historicalChildCatalogSource(child), sourcePath: source.path }))
      : []
    const { header, inheritedEventCount, events } = restore(
      log, historical.has(log) ? createSessionFormatCatalogWithChildren(facts) : sessionFormatCatalog,
    )
    // The catalog validated every event under the current format.
    return { header, inheritedEventCount: SessionLogOffset(inheritedEventCount), events: events as readonly SessionEvent[] }
  })
}

function restore(log: RawLog, catalog: typeof sessionFormatCatalog): SessionFormatArtifact {
  const decoder = catalog.createRestore(log.header, { recovery: 'strict', validation: 'current' })
  for (const row of log.rows) decoder.decodeRow(row)
  return decoder.finish()
}

/** Order parents before children and refuse a log the root does not reach. */
function orderLogs(logs: readonly ImportedSessionLog[]): readonly [ImportedSessionLog, ...ImportedSessionLog[]] {
  // readSessionLogs always passes the root first.
  const [root, ...pending] = logs as readonly [ImportedSessionLog, ...ImportedSessionLog[]]
  if (new Set(logs.map(log => log.header.id)).size !== logs.length) {
    throw new SessionLogImportError('invalid-log', 'two Session logs in the archive have the same id')
  }
  const ordered: [ImportedSessionLog, ...ImportedSessionLog[]] = [root]
  for (const parent of ordered) {
    ordered.push(...pending.filter(log => log.header.origin === 'subagent' && log.header.parentSession === parent.header.id))
  }
  if (ordered.length !== logs.length) {
    throw new SessionLogImportError('invalid-log', 'the archive has a subagent log that does not belong to its conversation')
  }
  return ordered
}
