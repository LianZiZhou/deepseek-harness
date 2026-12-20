/**
 * This package's own store beside context-mode's: per-directory replacement totals, and the lines of each replaced
 * result that contain CJK text. context-mode's full-text index matches a CJK term only when it is at least three
 * characters long or stands between spaces, so a two-character word inside a run of CJK text finds nothing; the
 * stored lines answer that search by substring. Runs only inside the Worker.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import type { WorkspaceTotals } from './types.ts'

/** Monotonic schema version; a store written by a newer version is not opened. */
const SCHEMA_VERSION = 1
/** Longest stored line, in UTF-16 code units; a longer line keeps its head. */
const MAX_LINE_CHARS = 400
/** Most lines one search returns. */
const MAX_HITS = 20
const hitSchema = z.object({ label: z.string(), source: z.string(), line: z.number(), text: z.string() })
const totalsSchema = z.object({
  directory: z.string(), replaced: z.number(), original_bytes: z.number(), pointer_bytes: z.number(), updated_at: z.number(),
})
/** Han, Hiragana, Katakana, and Hangul characters. */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u

/** One stored line that contains a search term. */
export interface SidecarHit {
  readonly label: string
  readonly source: string
  readonly line: number
  readonly text: string
}

/**
 * Detect CJK text in a query.
 * @param text - one search query.
 * @returns whether the query has a CJK character, so the substring search can find what context-mode's index misses.
 */
export function hasCjk(text: string): boolean {
  return CJK.test(text)
}

/** Stored lines and totals, in `dsh-context-mode.db` under the storage directory. */
export class Sidecar {
  private readonly db: DatabaseSync

  /**
   * @param storageDir - directory shared with context-mode's stores.
   * @throws {Error} when the store was written by a newer schema version.
   */
  constructor(storageDir: string) {
    mkdirSync(storageDir, { recursive: true })
    this.db = new DatabaseSync(join(storageDir, 'dsh-context-mode.db'))
    this.db.exec('PRAGMA journal_mode = WAL')
    const version = z.object({ user_version: z.number() }).parse(this.db.prepare('PRAGMA user_version').get()).user_version
    if (version > SCHEMA_VERSION) {
      this.db.close()
      throw new Error(`dsh-context-mode.db has schema version ${version}; this version reads up to ${SCHEMA_VERSION}`)
    }
    if (version < 1) {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS totals (directory TEXT PRIMARY KEY, replaced INTEGER NOT NULL, original_bytes INTEGER NOT NULL,
          pointer_bytes INTEGER NOT NULL, updated_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS lines (directory TEXT NOT NULL, session TEXT NOT NULL, source TEXT NOT NULL, label TEXT NOT NULL,
          line INTEGER NOT NULL, text TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS lines_directory ON lines (directory);
        PRAGMA user_version = 1;
      `)
    }
  }

  /**
   * Record one replaced result: its totals, and its CJK lines under the source handle the pointer names.
   * @param entry - where the result came from, its text, and the pointer that replaced it.
   */
  record(entry: { directory: string; session: string; label: string; text: string; pointer: string }): void {
    const source = /source:"([^"]+)"/u.exec(entry.pointer)?.[1] ?? ''
    this.db.exec('BEGIN')
    try {
      this.db.prepare(`INSERT INTO totals VALUES (?, 1, ?, ?, ?) ON CONFLICT (directory) DO UPDATE SET replaced = replaced + 1,
        original_bytes = original_bytes + excluded.original_bytes, pointer_bytes = pointer_bytes + excluded.pointer_bytes,
        updated_at = excluded.updated_at`)
        .run(entry.directory, Buffer.byteLength(entry.text, 'utf8'), Buffer.byteLength(entry.pointer, 'utf8'), Date.now())
      const insert = this.db.prepare('INSERT INTO lines VALUES (?, ?, ?, ?, ?, ?)')
      entry.text.split('\n').forEach((line, index) => {
        if (hasCjk(line)) insert.run(entry.directory, entry.session, source, entry.label, index + 1, line.slice(0, MAX_LINE_CHARS))
      })
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * Find stored lines containing a term, the asking Session's first and newest first.
   * @param query - where to search and the term.
   * @returns at most twenty lines.
   */
  search(query: { directory: string; session: string; term: string; source?: string; sessionOnly: boolean }): SidecarHit[] {
    const rows = this.db.prepare(`SELECT label, source, line, text FROM lines WHERE directory = ? AND instr(text, ?) > 0
      AND (? = '' OR source = ?) AND (? = 0 OR session = ?) ORDER BY session = ? DESC, rowid DESC LIMIT ${MAX_HITS}`)
      .all(query.directory, query.term, query.source ?? '', query.source ?? '', query.sessionOnly ? 1 : 0, query.session, query.session)
    return rows.map(row => hitSchema.parse(row))
  }

  /**
   * Read the stored totals.
   * @returns every directory's totals, newest first.
   */
  totals(): WorkspaceTotals[] {
    return (this.db.prepare('SELECT directory, replaced, original_bytes, pointer_bytes, updated_at FROM totals ORDER BY updated_at DESC')
      .all().map(raw => totalsSchema.parse(raw)))
      .map(row => ({
        directory: row.directory, replaced: row.replaced,
        originalBytes: row.original_bytes, pointerBytes: row.pointer_bytes, updatedAt: row.updated_at,
      }))
  }

  /**
   * Delete one directory's lines and totals.
   * @param directory - forget everything stored for it.
   */
  purge(directory: string): void {
    this.db.prepare('DELETE FROM lines WHERE directory = ?').run(directory)
    this.db.prepare('DELETE FROM totals WHERE directory = ?').run(directory)
  }

  /** Close the database. */
  close(): void {
    this.db.close()
  }
}
