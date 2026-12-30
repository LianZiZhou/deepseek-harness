/**
 * Trash layout of the JSONL backend: where trashed and purging Session
 * directories live under the root, and the marker each trashed directory
 * carries. Directory moves are the trash operations; this module only names
 * paths and encodes the marker.
 * @module @deepseek-ai/dsh-session-persistence-jsonl/src/trash
 */

import { join } from 'node:path'
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import type { SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import { brandString } from '@deepseek-ai/dsh-brand'

/**
 * Root entry holding trashed Session directories. A project directory name
 * always starts with `--` or is `_no-cwd`, so it never collides.
 */
export const TRASH_DIRNAME = '.trash'

/**
 * Entry under {@link TRASH_DIRNAME} holding Session directories whose purge
 * started. A project directory name never starts with `.`, so it never collides.
 */
export const PURGING_DIRNAME = '.purging'

/** Marker file inside a trashed Session directory. Generation scans select only `session*.jsonl*` names. */
export const TRASH_MARKER_FILENAME = 'trash.json'

const MARKER_KIND = 'dsh-session-trash'
const MARKER_VERSION = 1
const ORIGINS: ReadonlySet<unknown> = new Set(['subagent', 'side', 'rewind'])

/** Decoded contents of one {@link TRASH_MARKER_FILENAME}. */
export interface TrashMarker {
  /** Unix milliseconds the caller recorded when trashing. */
  readonly trashedAt: number
  /** Current logical header at the time of the move; absent when the stored value does not decode. */
  readonly header?: SessionHeader
}

/**
 * The trash directory for one project directory name.
 * @param root - resolved JSONL root.
 * @param project - project directory name, as listed under `root`.
 * @returns the project's directory beneath the trash.
 */
export function trashProjectDir(root: string, project: string): string {
  return join(root, TRASH_DIRNAME, project)
}

/**
 * The directory that holds one Session's purge while it runs.
 * @param root - resolved JSONL root.
 * @param encodedId - the Session id encoded as one path segment.
 * @returns the purge directory path.
 */
export function purgingDir(root: string, encodedId: string): string {
  return join(root, TRASH_DIRNAME, PURGING_DIRNAME, encodedId)
}

/**
 * Serialize one trash marker.
 * @param trashedAt - Unix milliseconds of the trash call.
 * @param header - current logical header of the trashed Session.
 * @returns the marker file text, one JSON line.
 */
export function encodeTrashMarker(trashedAt: number, header: SessionHeader): string {
  return JSON.stringify({ kind: MARKER_KIND, version: MARKER_VERSION, trashedAt, header }) + '\n'
}

/**
 * Parse one trash marker. A marker whose kind, version, or time is invalid is
 * refused; a header that does not decode as the current format is dropped,
 * because restore needs only the directory.
 * @param text - marker file text.
 * @param id - the Session id the directory name encodes.
 * @returns the decoded marker, or `undefined` when the file is not a valid marker.
 */
export function decodeTrashMarker(text: string, id: SessionId): TrashMarker | undefined {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    // A torn or foreign file is not a marker; the caller reports the directory without one.
    return undefined
  }
  if (!isRecord(value) || value['kind'] !== MARKER_KIND || value['version'] !== MARKER_VERSION) return undefined
  const trashedAt = value['trashedAt']
  if (typeof trashedAt !== 'number' || !Number.isSafeInteger(trashedAt) || trashedAt < 0) return undefined
  const header = decodeHeader(value['header'], id)
  return header === undefined ? { trashedAt } : { trashedAt, header }
}

/**
 * Invert {@link encodeSegment}: every `~XXXX` escape becomes its UTF-16 code unit.
 * @param segment - an encoded path segment.
 * @returns the decoded string, or `undefined` when the segment holds an invalid escape.
 */
export function decodeSegment(segment: string): string | undefined {
  let out = ''
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i] as string
    if (ch !== '~') {
      out += ch
      continue
    }
    const hex = segment.slice(i + 1, i + 5)
    if (!/^[0-9A-F]{4}$/.test(hex)) return undefined
    out += String.fromCharCode(Number.parseInt(hex, 16))
    i += 4
  }
  return out.length === 0 ? undefined : out
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function optionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string'
}

function decodeHeader(value: unknown, id: SessionId): SessionHeader | undefined {
  if (!isRecord(value)) return undefined
  const { version, createdAt, cwd, parentSession, isSeeded, origin, delegationDepth, agentPreset } = value
  if (version !== SESSION_FORMAT_VERSION || value['id'] !== id) return undefined
  if (typeof createdAt !== 'number' || !Number.isSafeInteger(createdAt) || createdAt < 0) return undefined
  if (typeof isSeeded !== 'boolean' || !optionalString(cwd) || !optionalString(parentSession) || !optionalString(agentPreset)) {
    return undefined
  }
  if (origin !== undefined && !ORIGINS.has(origin)) return undefined
  if (delegationDepth !== undefined && (typeof delegationDepth !== 'number' || !Number.isSafeInteger(delegationDepth) || delegationDepth < 0)) {
    return undefined
  }
  return {
    version: SESSION_FORMAT_VERSION,
    id,
    createdAt,
    isSeeded,
    ...cwd === undefined ? {} : { cwd },
    ...parentSession === undefined ? {} : { parentSession: brandString<SessionId>(parentSession) },
    ...origin === undefined ? {} : { origin: origin as NonNullable<SessionHeader['origin']> },
    ...delegationDepth === undefined ? {} : { delegationDepth },
    ...agentPreset === undefined ? {} : { agentPreset },
  }
}
