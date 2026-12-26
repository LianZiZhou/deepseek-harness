/**
 * This package's own store beside context-mode's: per-directory replacement totals, and the lines of each replaced
 * result that contain CJK text. When context-mode reports no match for a CJK query, the stored lines answer it by
 * substring. Runs only inside the Worker.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { deviceRenumbered, indexCounts, projectStore, type ProjectStore } from './project-store.ts'
import type { WorkspaceTotals } from './types.ts'

/** Monotonic schema version; a store written by a newer version is not opened. */
const SCHEMA_VERSION = 2
/** SQLite's result code for a lock that another connection holds. */
const SQLITE_BUSY = 5
/** Pause between attempts to switch the store to WAL. */
const WAL_RETRY_MS = 10
/** Longest stored line, in UTF-16 code units; a longer line keeps its head. */
const MAX_LINE_CHARS = 400
/** Most lines one search returns. */
const MAX_HITS = 20
const hitSchema = z.object({ label: z.string(), source: z.string(), line: z.number(), text: z.string() })
const totalsSchema = z.object({
  directory: z.string(), replaced: z.number(), original_bytes: z.number(), pointer_bytes: z.number(), updated_at: z.number(),
  date: z.string().nullable(), calls: z.number().nullable(),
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
   * @param storageDir - 所有项目 Worker 共用的统计库目录。
   * @param timeoutMs - 等待其他 Worker 释放写入锁的最长毫秒数。
   * @throws {Error} when the store was written by a newer schema version.
   */
  constructor(private readonly storageDir: string, timeoutMs: number) {
    mkdirSync(storageDir, { recursive: true })
    this.db = new DatabaseSync(join(storageDir, 'dsh-context-mode.db'))
    try {
      this.db.exec(`PRAGMA busy_timeout = ${timeoutMs}`)
      this.enableWal(timeoutMs)
      this.db.exec('BEGIN IMMEDIATE')
      this.migrate()
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  /** 首次切换 WAL 时，SQLite 遇到其他连接的写入锁会直接返回 SQLITE_BUSY，不等待 busy_timeout，因此在时限内重试。 */
  private enableWal(timeoutMs: number): void {
    const deadline = performance.now() + timeoutMs
    for (;;) {
      try {
        this.db.exec('PRAGMA journal_mode = WAL')
        return
      } catch (error) {
        const code = error instanceof Error && 'errcode' in error ? error.errcode : undefined
        // 扩展错误码的低 8 位是主错误码。
        if (typeof code !== 'number' || (code & 0xff) !== SQLITE_BUSY || performance.now() >= deadline) throw error
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, WAL_RETRY_MS)
    }
  }

  private migrate(): void {
    const version = z.object({ user_version: z.number() }).parse(this.db.prepare('PRAGMA user_version').get()).user_version
    if (version > SCHEMA_VERSION) {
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
    if (version < 2) {
      this.db.exec(`
        CREATE TABLE projects (directory TEXT PRIMARY KEY, identity TEXT NOT NULL, database_id TEXT UNIQUE);
        CREATE TABLE daily (directory TEXT NOT NULL, date TEXT NOT NULL, calls INTEGER NOT NULL, replaced INTEGER NOT NULL,
          original_bytes INTEGER NOT NULL, pointer_bytes INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (directory, date));
        ALTER TABLE lines ADD COLUMN owned INTEGER NOT NULL DEFAULT 0;
        PRAGMA user_version = 2;
      `)
    }
  }

  /**
   * 仅在空分区登记目录。数据库需经成功的上游操作确认后才能用于清理。
   * @param directory - 会话工作目录。
   * @param mode - 预检和清理只读；打开时可刷新设备号，操作成功后才能绑定新建的库。
   * @returns 当前已核实的独立项目。
   */
  project(directory: string, mode: 'verify' | 'open' | 'bind' | 'existing' = 'existing'): ProjectStore {
    const store = projectStore(this.storageDir, directory)
    if (mode === 'open' && !store.database) {
      this.db.prepare('INSERT OR IGNORE INTO projects (directory, identity) VALUES (?, ?)').run(directory, store.identity)
    }
    const row = this.db.prepare('SELECT identity, database_id FROM projects WHERE directory = ?').get(directory)
    if (mode === 'verify' && !row && !store.database) return store
    if (row?.identity === store.identity && row.database_id === store.databaseId) return store
    if (row?.identity === store.identity && row.database_id === null && mode !== 'existing') {
      if (!store.databaseId) return store
      indexCounts(store)
      if (mode !== 'bind') return store
    } else if (typeof row?.identity === 'string' && typeof row.database_id === 'string' && store.databaseId
      && deviceRenumbered(store, row.identity, row.database_id)) {
      indexCounts(store)
      if (mode !== 'open') return store
    } else {
      throw new HarnessError('This working directory does not match its context-mode index.', 'CONTEXT_MODE_UNVERIFIED_STORE')
    }
    const result = this.db.prepare(`UPDATE projects SET identity = ?, database_id = ?
      WHERE directory = ? AND identity = ? AND database_id IS ?`).run(store.identity, store.databaseId, directory, row.identity, row.database_id)
    if (!result.changes) return this.project(directory)
    return store
  }

  /**
   * 在同一事务中写入一次调用的 UTC 日增量和被替换文本中的中日韩文行。
   * @param directory - 已绑定的工作目录。
   * @param entry - 仅在结果被替换时提供原文与指针。
   */
  record(directory: string, entry?: { session: string; label: string; text: string; pointer: string }): void {
    const now = Date.now()
    const date = new Date(now).toISOString().slice(0, 10)
    this.transaction(() => {
      this.project(directory, 'bind')
      this.db.prepare(`INSERT INTO daily VALUES (?, ?, 1, ?, ?, ?, ?) ON CONFLICT (directory, date) DO UPDATE SET
        calls = calls + 1, replaced = replaced + excluded.replaced, original_bytes = original_bytes + excluded.original_bytes,
        pointer_bytes = pointer_bytes + excluded.pointer_bytes, updated_at = max(updated_at, excluded.updated_at)`)
        .run(directory, date, entry ? 1 : 0, entry ? Buffer.byteLength(entry.text) : 0, entry ? Buffer.byteLength(entry.pointer) : 0, now)
      if (!entry) return
      const source = /source:"([^"]+)"/u.exec(entry.pointer)?.[1] ?? ''
      const insert = this.db.prepare('INSERT INTO lines VALUES (?, ?, ?, ?, ?, ?, 1)')
      entry.text.split('\n').forEach((line, index) => {
        if (hasCjk(line)) insert.run(directory, entry.session, source, entry.label, index + 1, line.slice(0, MAX_LINE_CHARS))
      })
    })
  }

  private transaction(work: () => void): void {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      work()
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
    const rows = this.db.prepare(`SELECT label, source, line, text FROM lines WHERE owned = 1 AND directory = ? AND instr(text, ?) > 0
      AND (? = '' OR source = ?) AND (? = 0 OR session = ?) ORDER BY session = ? DESC, rowid DESC LIMIT ${MAX_HITS}`)
      .all(query.directory, query.term, query.source ?? '', query.source ?? '', query.sessionOnly ? 1 : 0, query.session, query.session)
    return rows.map(row => hitSchema.parse(row))
  }

  /**
   * 汇总旧版累计和新增日记录；旧版累计没有日期，不推算当日用量。
   * @returns 按最近使用时间排列的工作目录。
   */
  totals(): WorkspaceTotals[] {
    const rows = this.db.prepare(`SELECT directory, replaced, original_bytes, pointer_bytes, updated_at, NULL AS date, NULL AS calls FROM totals
      UNION ALL SELECT directory, replaced, original_bytes, pointer_bytes, updated_at, date, calls FROM daily ORDER BY date`).all()
    const grouped = new Map<string, z.infer<typeof totalsSchema>[]>()
    for (const raw of rows) {
      const row = totalsSchema.parse(raw)
      const group = grouped.get(row.directory) ?? []
      group.push(row)
      grouped.set(row.directory, group)
    }
    return [...grouped].map(([directory, group]) => {
      const legacy = group.some(row => row.date === null)
      const days = group.flatMap(row => row.date === null || row.calls === null ? [] : [{
        date: row.date, calls: row.calls, replaced: row.replaced, originalBytes: row.original_bytes, pointerBytes: row.pointer_bytes,
      }])
      const totals = { directory, legacy, days,
        replaced: group.reduce((total, row) => total + row.replaced, 0),
        originalBytes: group.reduce((total, row) => total + row.original_bytes, 0),
        pointerBytes: group.reduce((total, row) => total + row.pointer_bytes, 0),
        updatedAt: group.reduce((latest, row) => Math.max(latest, row.updated_at), 0),
        ...legacy ? {} : { calls: days.reduce((sum, day) => sum + day.calls, 0) },
      }
      if (!days.length) return { ...totals, purgeBlocked: true }
      try {
        return { ...totals, ...indexCounts(this.project(directory)), purgeBlocked: false }
      } catch (error) {
        return { ...totals, purgeBlocked: true, indexError: error instanceof Error ? error.message : String(error) }
      }
    }).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  /**
   * 上游确认清理后，仅删除本分区的数据。
   * @param directory - 当前工作目录。
   * @param removed - 上游实际删除的来源句柄；仅在清理整个项目时省略，并清除日计数。
   */
  purge(directory: string, removed?: ReadonlySet<string>): void {
    this.transaction(() => {
      if (!removed) {
        this.db.prepare('DELETE FROM lines WHERE owned = 1 AND directory = ?').run(directory)
        this.db.prepare('DELETE FROM daily WHERE directory = ?').run(directory)
      } else {
        const remove = this.db.prepare('DELETE FROM lines WHERE owned = 1 AND directory = ? AND source = ?')
        for (const source of removed) remove.run(directory, source)
      }
    })
  }

  /** Close the database. */
  close(): void {
    this.db.close()
  }
}
