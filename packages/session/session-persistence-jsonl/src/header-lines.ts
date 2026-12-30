/**
 * Header lines of stored generations, kept in one file so a new process lists Sessions without opening
 * every log. The file is a disposable copy of log bytes: each line counts only while the revision of its
 * log is unchanged, and the caller decodes and validates it exactly like a line read from the log.
 */

import { readFile } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'

/** Layout of the index file; a file with another value reads as empty. */
const INDEX_VERSION = 1

/** One generation's header line and the file revision it was read at. */
export interface IndexedHeaderLine {
  /** Stat-derived revision of the log. */
  readonly revision: string
  /** First line of the log, without its newline. */
  readonly line: string
}

/** Header lines by absolute generation path. */
export type HeaderLines = ReadonlyMap<string, IndexedHeaderLine>

function isEntry(value: unknown): value is [path: string, revision: string, line: string] {
  return Array.isArray(value) && value.length === 3 && value.every(item => typeof item === 'string')
}

/**
 * Read an index.
 * @param file - Absolute index path.
 * @param root - Session root the index must describe.
 * @returns Its lines; empty when the file is absent, unreadable, malformed, or describes another root.
 */
export async function readHeaderLines(file: string, root: string): Promise<HeaderLines> {
  const lines = new Map<string, IndexedHeaderLine>()
  let value: unknown
  try {
    value = JSON.parse(await readFile(file, 'utf8'))
  } catch (_unusableIndex) {
    // The logs hold every line, so an index that cannot be read only costs the reads it would have saved.
    return lines
  }
  if (typeof value !== 'object' || value === null) return lines
  const { version, root: indexed, entries } = value as Record<string, unknown>
  if (version !== INDEX_VERSION || indexed !== root || !Array.isArray(entries)) return lines
  for (const entry of entries) {
    if (isEntry(entry)) lines.set(`${root}${sep}${entry[0]}`, { revision: entry[1], line: entry[2] })
  }
  return lines
}

/**
 * Replace an index.
 * @param file - Absolute index path; missing parent directories are created.
 * @param root - Session root holding every generation in `lines`.
 * @param lines - Complete new content.
 */
export async function writeHeaderLines(file: string, root: string, lines: HeaderLines): Promise<void> {
  const entries: [path: string, revision: string, line: string][] = []
  for (const [path, { revision, line }] of lines) {
    const name = relative(root, path)
    /* v8 ignore next -- listed generations are always inside the root. */
    if (name.startsWith('..') || isAbsolute(name)) continue
    entries.push([name, revision, line])
  }
  await writeFileAtomic(file, JSON.stringify({ version: INDEX_VERSION, root, entries }), { mode: 0o600, dirMode: 0o700 })
}
