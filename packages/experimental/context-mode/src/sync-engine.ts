/**
 * DSH 独立索引与其他程序共用的 context-mode 数据库之间的双向合并。只在专用 Worker 中运行。
 * 账本记录两侧都有过的记录：之后只在一侧缺失的记录视为已删除，既不删除另一侧，也不复制回来。
 */
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { z } from 'zod'
import { indexCounts, projectStore } from './project-store.ts'
import {
  copyEvents, copySources, eventFingerprint, eventsOf, replaceDocument, sourceFingerprint, sourcesOf, sourceText, SYNC_SCHEMA_VERSION,
  textHash, transaction, type StoredSource,
} from './sync-store.ts'
import type { SharedDatabase, SyncConflict, SyncConflictSide, SyncFailure, SyncResolution } from './types.ts'
import { UpstreamInstance } from './upstream.ts'

/** 账本自身的单调版本号。 */
const LEDGER_VERSION = 1
/** 建立共享数据库时使用的会话标识；此会话不写入日志。 */
const SYNC_SESSION = 'dsh-sync'
/** 冲突一侧返回给界面的最大字节数。 */
const MAX_TEXT_BYTES = 65_536
/** 上游把网页原始内容存为同名来源加此后缀，与可读正文一并处理。 */
const RAW_SUFFIX = ' (raw)'
const SQLITE_BUSY = 5
const SQLITE_LOCKED = 6
const KEY = /^[0-9a-f]{16}$/u

const stateSchema = z.object({
  dsh_id: z.string().nullable(), shared_id: z.string().nullable(), last_sync_at: z.number().nullable(),
  received: z.number(), sent: z.number(),
  failure_reason: z.enum(['version', 'busy', 'unreadable']).nullable(), failure_at: z.number().nullable(), failure_message: z.string().nullable(),
})
const conflictSchema = z.object({ id: z.string(), kind: z.enum(['path', 'url']), label: z.string(), detected_at: z.number() })

const usageSchema = z.array(z.object({
  worktree: z.string(), agent: z.string(), sources: z.number(), events: z.number(), used: z.number(),
}))

/** 一个目录已保存的同步状态。 */
export interface SyncState {
  readonly databaseKey?: string
  readonly lastSyncAt?: number
  readonly received: number
  readonly sent: number
  readonly conflicts: number
  readonly failure?: { readonly reason: SyncFailure; readonly at: number; readonly message: string }
}

interface Side {
  readonly db: DatabaseSync
  /** 数据库文件被替换或重建后改变；不含设备号，重新挂载不影响。 */
  readonly id: string
}

interface Pair {
  readonly dsh: Side
  readonly shared: Side
  readonly worktree: string
}

/** 同一文件或网页在两侧的当前来源，以及同名的全部来源。 */
interface DocumentPair {
  readonly id: string
  readonly kind: 'path' | 'url'
  readonly label: string
  readonly dsh: StoredSource
  readonly shared: StoredSource
  readonly dshRows: readonly StoredSource[]
  readonly sharedRows: readonly StoredSource[]
  readonly dshHash: string
  readonly sharedHash: string
}

class VersionMismatch extends Error {}

function fileId(path: string): string {
  const { ino, birthtimeNs } = statSync(path, { bigint: true })
  return `${ino}:${birthtimeNs}`
}

function failureOf(error: unknown): SyncFailure {
  if (error instanceof VersionMismatch) return 'version'
  const code = error instanceof Error && 'errcode' in error ? error.errcode : undefined
  const primary = typeof code === 'number' ? code & 0xff : undefined
  return primary === SQLITE_BUSY || primary === SQLITE_LOCKED ? 'busy' : 'unreadable'
}

function documentKey(row: StoredSource): string {
  return `${row.kind}\0${row.label}`
}

/** 同名来源按写入时间排列，最新的在前。 */
function documents(rows: readonly StoredSource[]): Map<string, StoredSource[]> {
  const groups = new Map<string, StoredSource[]>()
  for (const row of rows) {
    if (row.kind === 'content') continue
    const key = documentKey(row)
    groups.set(key, [...groups.get(key) ?? [], row])
  }
  for (const group of groups.values()) group.sort((a, b) => b.created_ts - a.created_ts || b.id - a.id)
  return groups
}

function side(db: DatabaseSync, row: StoredSource): SyncConflictSide {
  const text = Buffer.from(sourceText(db, row))
  let end = Math.min(text.length, MAX_TEXT_BYTES)
  // 不在 UTF-8 多字节字符中间截断。
  while (end < text.length && end > 0 && ((text[end] as number) & 0xc0) === 0x80) end--
  return { bytes: text.length, createdAt: row.created_ts, agent: row.agent, text: text.toString('utf8', 0, end), truncated: end < text.length }
}

function processAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM 表示进程存在但属于其他用户。
    return error instanceof Error && 'code' in error && error.code === 'EPERM'
  }
}

/** 持有账本，并执行同步、冲突处理和共享数据库管理。 */
export class SyncEngine {
  private readonly ledger: DatabaseSync
  /** 上次成功后两侧文件的状态；没有变化时跳过整次比较。 */
  private readonly stamps = new Map<string, string>()

  /**
   * @param storageDir - DSH 的插件存储目录，账本也在其中。
   * @param sharedDir - 其他程序使用的 context-mode 目录。
   * @param timeoutMs - 等待其他程序释放写入锁的最长毫秒数。
   */
  constructor(private readonly storageDir: string, private readonly sharedDir: string, private readonly timeoutMs: number) {
    this.ledger = new DatabaseSync(join(storageDir, 'dsh-context-mode-sync.db'), { timeout: timeoutMs })
    try {
      transaction(this.ledger, () => { this.migrate() })
    } catch (error) {
      this.ledger.close()
      throw error
    }
  }

  private migrate(): void {
    const { user_version: version } = z.object({ user_version: z.number() }).parse(this.ledger.prepare('PRAGMA user_version').get())
    if (version > LEDGER_VERSION) throw new Error(`dsh-context-mode-sync.db has schema version ${version}; this DSH reads up to ${LEDGER_VERSION}. Update DSH.`)
    if (version === LEDGER_VERSION) return
    this.ledger.exec(`
      CREATE TABLE projects (directory TEXT PRIMARY KEY, dsh_id TEXT, shared_id TEXT, last_sync_at INTEGER,
        received INTEGER NOT NULL DEFAULT 0, sent INTEGER NOT NULL DEFAULT 0, failure_reason TEXT, failure_at INTEGER, failure_message TEXT);
      CREATE TABLE seen (directory TEXT NOT NULL, fingerprint TEXT NOT NULL, PRIMARY KEY (directory, fingerprint)) WITHOUT ROWID;
      CREATE TABLE documents (directory TEXT NOT NULL, document TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY (directory, document)) WITHOUT ROWID;
      CREATE TABLE conflicts (directory TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, label TEXT NOT NULL, detected_at INTEGER NOT NULL,
        PRIMARY KEY (directory, id)) WITHOUT ROWID;
      CREATE TABLE offers (directory TEXT PRIMARY KEY, answered_at INTEGER NOT NULL);
      PRAGMA user_version = ${LEDGER_VERSION};
    `)
  }

  /**
   * 列出同步过或尝试过的目录。
   * @returns 账本中的目录。
   */
  directories(): string[] {
    return this.ledger.prepare('SELECT directory FROM projects ORDER BY directory').all().map(row => String(row.directory))
  }

  /**
   * 读取已保存的状态，不访问共享数据库。
   * @param directory - 工作目录。
   * @returns 上次结果、等待处理的冲突数和最近一次失败。
   */
  state(directory: string): SyncState {
    const raw = this.ledger.prepare('SELECT * FROM projects WHERE directory = ?').get(directory)
    const databaseKey = this.databaseKey(directory)
    const conflicts = this.conflictRows(directory).length
    const base = { ...databaseKey === undefined ? {} : { databaseKey }, conflicts }
    if (raw === undefined) return { ...base, received: 0, sent: 0 }
    const row = stateSchema.parse(raw)
    return {
      ...base, received: row.received, sent: row.sent,
      ...row.last_sync_at === null ? {} : { lastSyncAt: row.last_sync_at },
      ...row.failure_reason === null ? {} : { failure: { reason: row.failure_reason, at: row.failure_at ?? 0, message: row.failure_message ?? '' } },
    }
  }

  private databaseKey(directory: string): string | undefined {
    try {
      const { root } = projectStore(this.storageDir, directory)
      const projects = join(root, 'projects')
      return existsSync(projects) ? readdirSync(projects).find(name => KEY.test(name)) : undefined
    } catch {
      // 目录已移走或索引未通过核对时，没有可对应的共享数据库；同步时会报告原因。
      return undefined
    }
  }

  /**
   * 合并一个目录。失败时两侧保留已提交的完整记录，并保存原因。
   * @param directory - DSH 已建立索引的工作目录。
   * @param force - 文件没有变化时也重新比较。
   * @returns 同步后的状态。
   */
  async sync(directory: string, force: boolean): Promise<SyncState> {
    try {
      const pair = await this.open(directory)
      try {
        const stamp = this.stamp(directory)
        if (!force && stamp !== undefined && this.stamps.get(directory) === stamp) return this.state(directory)
        this.merge(directory, pair)
      } finally {
        pair.dsh.db.close()
        pair.shared.db.close()
      }
      const after = this.stamp(directory)
      if (after !== undefined) this.stamps.set(directory, after)
    } catch (error) {
      this.stamps.delete(directory)
      const message = error instanceof Error ? error.message : String(error)
      this.ledger.prepare(`INSERT INTO projects(directory, failure_reason, failure_at, failure_message) VALUES (?, ?, ?, ?)
        ON CONFLICT(directory) DO UPDATE SET failure_reason = excluded.failure_reason, failure_at = excluded.failure_at,
        failure_message = excluded.failure_message`).run(directory, failureOf(error), Date.now(), message)
    }
    return this.state(directory)
  }

  private paths(directory: string): { readonly dsh: string; readonly shared: string; readonly worktree: string } {
    const project = projectStore(this.storageDir, directory)
    const key = this.databaseKey(directory)
    if (project.database === undefined || key === undefined) throw new Error('DSH has no index for this directory yet.')
    return { dsh: project.database, shared: join(this.sharedDir, 'projects', key, 'context.db'), worktree: project.worktree }
  }

  /** 主文件和预写日志的大小及修改时间；任一侧写入都会改变。 */
  private stamp(directory: string): string | undefined {
    const { dsh, shared } = this.paths(directory)
    const parts = [dsh, `${dsh}-wal`, shared, `${shared}-wal`].map((path) => {
      const info = statSync(path, { bigint: true, throwIfNoEntry: false })
      // 空的预写日志与没有日志等价，关闭连接会在两者之间切换。
      return info === undefined || info.size === 0n ? '-' : `${info.ino}:${info.size}:${info.mtimeNs}`
    })
    return parts[2] === '-' ? undefined : parts.join('|')
  }

  private async open(directory: string): Promise<Pair> {
    const paths = this.paths(directory)
    indexCounts(projectStore(this.storageDir, directory))
    if (!existsSync(paths.shared)) {
      // 由上游建库，使目录编号、表结构和文件布局与其他程序一致。
      const instance = await UpstreamInstance.open(directory, SYNC_SESSION)
      try { await instance.system() } finally { instance.close() }
      if (!existsSync(paths.shared)) throw new Error('The engine did not create the shared database.')
    }
    const open = (path: string): Side => {
      const db = new DatabaseSync(path, { timeout: this.timeoutMs })
      try {
        const { user_version: version } = z.object({ user_version: z.number() }).parse(db.prepare('PRAGMA user_version').get())
        if (version !== SYNC_SCHEMA_VERSION) throw new VersionMismatch(`Expected schema version ${SYNC_SCHEMA_VERSION}, found ${version}.`)
        return { db, id: fileId(path) }
      } catch (error) {
        db.close()
        throw error
      }
    }
    const dsh = open(paths.dsh)
    try {
      return { dsh, shared: open(paths.shared), worktree: paths.worktree }
    } catch (error) {
      dsh.db.close()
      throw error
    }
  }

  private merge(directory: string, pair: Pair): void {
    const { dsh, shared, worktree } = pair
    const known = this.ledger.prepare('SELECT dsh_id, shared_id FROM projects WHERE directory = ?').get(directory)
    // 任一数据库重建后，旧账本不能再说明记录曾被删除。
    const fresh = known?.dsh_id !== dsh.id || known.shared_id !== shared.id
    const seen = new Set(fresh ? [] : this.ledger.prepare('SELECT fingerprint FROM seen WHERE directory = ?').all(directory).map(row => String(row.fingerprint)))
    const bases = new Map(fresh ? [] : this.ledger.prepare('SELECT document, hash FROM documents WHERE directory = ?').all(directory)
      .map(row => [String(row.document), String(row.hash)] as const))

    const left = sourcesOf(dsh.db, worktree)
    const right = sourcesOf(shared.db, worktree)
    const leftPrints = new Set(left.map(sourceFingerprint))
    const rightPrints = new Set(right.map(sourceFingerprint))
    const both = new Set([...leftPrints].filter(print => rightPrints.has(print)))
    const pairs = this.pairs(pair, left, right)
    const paired = new Set(pairs.map(item => `${item.kind}\0${item.label}`))
    let received = 0
    let sent = 0

    const missing = (rows: readonly StoredSource[], other: ReadonlySet<string>) => rows.filter((row) => {
      const print = sourceFingerprint(row)
      return !other.has(print) && !seen.has(print) && (row.kind === 'content' || !paired.has(documentKey(row)))
    })
    const outgoing = copySources(dsh.db, shared.db, missing(left, rightPrints))
    const incoming = copySources(shared.db, dsh.db, missing(right, leftPrints))
    sent += outgoing.length
    received += incoming.length
    for (const row of [...outgoing, ...incoming]) {
      both.add(sourceFingerprint(row))
      if (row.kind !== 'content') bases.set(documentKey(row), textHash(sourceText(outgoing.includes(row) ? dsh.db : shared.db, row)))
    }

    const conflicts: DocumentPair[] = []
    for (const item of pairs) {
      const key = `${item.kind}\0${item.label}`
      const base = bases.get(key)
      if (item.dshHash === item.sharedHash) {
        bases.set(key, item.dshHash)
        both.add(sourceFingerprint(item.dsh)).add(sourceFingerprint(item.shared))
      } else if (base === item.sharedHash) {
        if (!replaceDocument(dsh.db, shared.db, item.dsh, item.sharedRows)) continue
        bases.set(key, item.dshHash)
        both.add(sourceFingerprint(item.dsh))
        sent++
      } else if (base === item.dshHash) {
        if (!replaceDocument(shared.db, dsh.db, item.shared, item.dshRows)) continue
        bases.set(key, item.sharedHash)
        both.add(sourceFingerprint(item.shared))
        received++
      } else {
        conflicts.push(item)
      }
    }

    const leftEvents = eventsOf(dsh.db, worktree)
    const rightEvents = eventsOf(shared.db, worktree)
    const leftEventPrints = new Set(leftEvents.map(eventFingerprint))
    const rightEventPrints = new Set(rightEvents.map(eventFingerprint))
    const absent = (events: typeof leftEvents, other: ReadonlySet<string>) => events.filter((event) => {
      const print = eventFingerprint(event)
      return !other.has(print) && !seen.has(print)
    })
    const outgoingEvents = absent(leftEvents, rightEventPrints)
    const incomingEvents = absent(rightEvents, leftEventPrints)
    copyEvents(shared.db, outgoingEvents)
    copyEvents(dsh.db, incomingEvents)
    sent += outgoingEvents.length
    received += incomingEvents.length
    for (const event of [...outgoingEvents, ...incomingEvents]) both.add(eventFingerprint(event))
    for (const print of leftEventPrints) if (rightEventPrints.has(print)) both.add(print)

    // 两侧都已没有的记录不再需要账本；只剩一侧的继续保留，防止复制回来。
    for (const prints of [leftPrints, rightPrints, leftEventPrints, rightEventPrints]) {
      for (const print of prints) if (seen.has(print)) both.add(print)
    }
    this.save(directory, { dsh: dsh.id, shared: shared.id }, both, bases, conflicts, { received, sent })
  }

  private save(
    directory: string, ids: { readonly dsh: string; readonly shared: string },
    seen: ReadonlySet<string>, bases: ReadonlyMap<string, string>,
    conflicts: readonly DocumentPair[], counts: { readonly received: number; readonly sent: number },
  ): void {
    transaction(this.ledger, () => {
      const detected = new Map(this.conflictRows(directory).map(row => [row.id, row.detected_at]))
      for (const table of ['seen', 'documents', 'conflicts']) this.ledger.prepare(`DELETE FROM ${table} WHERE directory = ?`).run(directory)
      const print = this.ledger.prepare('INSERT INTO seen VALUES (?, ?)')
      for (const value of seen) print.run(directory, value)
      const base = this.ledger.prepare('INSERT INTO documents VALUES (?, ?, ?)')
      for (const [document, hash] of bases) base.run(directory, document, hash)
      const conflict = this.ledger.prepare('INSERT INTO conflicts VALUES (?, ?, ?, ?, ?)')
      for (const item of visible(conflicts)) conflict.run(directory, item.id, item.kind, item.label, detected.get(item.id) ?? Date.now())
      this.ledger.prepare(`INSERT INTO projects(directory, dsh_id, shared_id, last_sync_at, received, sent) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(directory) DO UPDATE SET dsh_id = excluded.dsh_id, shared_id = excluded.shared_id, last_sync_at = excluded.last_sync_at,
        received = excluded.received, sent = excluded.sent, failure_reason = NULL, failure_at = NULL, failure_message = NULL`)
        .run(directory, ids.dsh, ids.shared, Date.now(), counts.received, counts.sent)
    })
  }

  private current(pair: Pair): DocumentPair[] {
    return this.pairs(pair, sourcesOf(pair.dsh.db, pair.worktree), sourcesOf(pair.shared.db, pair.worktree))
  }

  private pairs(pair: Pair, left: readonly StoredSource[], right: readonly StoredSource[]): DocumentPair[] {
    const others = documents(right)
    return [...documents(left)].flatMap(([key, dshRows]) => {
      const sharedRows = others.get(key)
      const [dsh] = dshRows
      const shared = sharedRows?.[0]
      if (sharedRows === undefined || dsh === undefined || shared === undefined || dsh.kind === 'content') return []
      const dshHash = textHash(sourceText(pair.dsh.db, dsh))
      const sharedHash = sourceFingerprint(dsh) === sourceFingerprint(shared) ? dshHash : textHash(sourceText(pair.shared.db, shared))
      const id = createHash('sha256').update([key, dshHash, sharedHash].join('\0')).digest('hex').slice(0, 16)
      return [{ id, kind: dsh.kind, label: dsh.label, dsh, shared, dshRows, sharedRows, dshHash, sharedHash }]
    })
  }

  private conflictRows(directory: string): z.infer<typeof conflictSchema>[] {
    return this.ledger.prepare('SELECT id, kind, label, detected_at FROM conflicts WHERE directory = ? ORDER BY label').all(directory)
      .map(row => conflictSchema.parse(row))
  }

  /**
   * 读取等待处理的冲突及两侧正文。
   * @param directory - 工作目录。
   * @returns 正文仍与登记时相同的冲突。
   */
  async conflicts(directory: string): Promise<SyncConflict[]> {
    const rows = new Map(this.conflictRows(directory).map(row => [row.id, row]))
    if (rows.size === 0) return []
    return this.withPair(directory, pair => this.current(pair).flatMap((item) => {
      const row = rows.get(item.id)
      if (row === undefined) return []
      return [{
        id: item.id, kind: item.kind, label: item.label, detectedAt: row.detected_at,
        dsh: side(pair.dsh.db, item.dsh), shared: side(pair.shared.db, item.shared),
      }]
    }))
  }

  /**
   * 按选择保留一侧，再合并其余改动。正文在选择之后又变化的冲突不处理。
   * @param directory - 工作目录。
   * @param resolutions - 每个冲突保留的一侧。
   * @returns 处理后的状态。
   */
  async resolve(directory: string, resolutions: readonly SyncResolution[]): Promise<SyncState> {
    await this.withPair(directory, (pair) => {
      const items = this.current(pair)
      const base = this.ledger.prepare('INSERT INTO documents VALUES (?, ?, ?) ON CONFLICT(directory, document) DO UPDATE SET hash = excluded.hash')
      for (const { id, keep } of resolutions) {
        const chosen = items.find(item => item.id === id)
        if (chosen === undefined) continue
        for (const item of items) {
          if (item !== chosen && (item.kind !== 'url' || item.label !== chosen.label + RAW_SUFFIX)) continue
          const replaced = keep === 'dsh'
            ? replaceDocument(pair.dsh.db, pair.shared.db, item.dsh, item.sharedRows)
            : replaceDocument(pair.shared.db, pair.dsh.db, item.shared, item.dshRows)
          if (replaced) base.run(directory, `${item.kind}\0${item.label}`, keep === 'dsh' ? item.dshHash : item.sharedHash)
        }
      }
    })
    return this.sync(directory, true)
  }

  private async withPair<T>(directory: string, run: (pair: Pair) => T): Promise<T> {
    const pair = await this.open(directory)
    try {
      return run(pair)
    } finally {
      pair.dsh.db.close()
      pair.shared.db.close()
    }
  }

  /**
   * 列出共享目录中的数据库，只读取内容。
   * @returns 目录是否存在，以及按最近改动排列的数据库。
   */
  databases(): { readonly detected: boolean; readonly databases: SharedDatabase[] } {
    const root = join(this.sharedDir, 'projects')
    const detected = existsSync(this.sharedDir)
    const names = existsSync(root) ? readdirSync(root).filter(name => KEY.test(name)) : []
    const databases = names.flatMap((key): SharedDatabase[] => {
      const path = join(root, key, 'context.db')
      const files = [path, `${path}-wal`].flatMap(file => statSync(file, { throwIfNoEntry: false }) ?? [])
      if (files.length === 0) return []
      const facts = { key, bytes: files.reduce((sum, file) => sum + file.size, 0), updatedAt: Math.max(...files.map(file => file.mtimeMs)) }
      const blocked = this.inUse(key) ? { deleteBlocked: 'open' as const } : {}
      try {
        return [{ ...facts, ...blocked, contents: this.contents(path) }]
      } catch (error) {
        return [{ ...facts, ...blocked, error: error instanceof Error ? error.message : String(error) }]
      }
    })
    return { detected, databases: databases.sort((a, b) => b.updatedAt - a.updatedAt) }
  }

  private contents(path: string): NonNullable<SharedDatabase['contents']> {
    const db = new DatabaseSync(path, { readOnly: true, timeout: this.timeoutMs })
    try {
      const { user_version: schemaVersion } = z.object({ user_version: z.number() }).parse(db.prepare('PRAGMA user_version').get())
      const rows = usageSchema.parse(
        db.prepare(`SELECT worktree, agent, sum(source) AS sources, sum(event) AS events, max(used) AS used FROM (
          SELECT worktree, agent, 1 AS source, 0 AS event, created_ts AS used FROM sources
          UNION ALL SELECT worktree, agent, 0, 1, created_at FROM events) GROUP BY worktree, agent ORDER BY used DESC`).all())
      const worktrees = new Map<string, { path: string; exists: boolean; sources: number; events: number }>()
      for (const row of rows) {
        const entry = worktrees.get(row.worktree) ?? { path: row.worktree, exists: existsSync(row.worktree), sources: 0, events: 0 }
        worktrees.set(row.worktree, { ...entry, sources: entry.sources + row.sources, events: entry.events + row.events })
      }
      const total = (field: 'sources' | 'events') => rows.reduce((sum, row) => sum + row[field], 0)
      return { schemaVersion, sources: total('sources'), events: total('events'), agents: [...new Set(rows.map(row => row.agent))], worktrees: [...worktrees.values()] }
    } finally {
      db.close()
    }
  }

  /** 上游的每个服务进程在 owners 中登记进程号。 */
  private inUse(key: string): boolean {
    const owners = join(this.sharedDir, 'projects', key, 'owners')
    if (!existsSync(owners)) return false
    return readdirSync(owners).filter(name => name.endsWith('.pid')).some((name) => {
      try {
        return processAlive(Number(readFileSync(join(owners, name), 'utf8').trim()))
      } catch (error) {
        // 列出后被所属进程删除的登记不再有效。
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false
        throw error
      }
    })
  }

  /**
   * 删除一个共享数据库。先整体改名，其他程序不会看到删除了一半的目录。
   * @param key - {@link databases} 列出的目录名。
   * @throws {HarnessError} 其他程序正在使用，或目录不是普通目录。
   */
  remove(key: string): void {
    if (!KEY.test(key)) throw new HarnessError('Unknown shared database.', 'CONTEXT_MODE_SYNC_UNKNOWN')
    const path = join(this.sharedDir, 'projects', key)
    if (lstatSync(path, { throwIfNoEntry: false })?.isDirectory() !== true) throw new HarnessError('Unknown shared database.', 'CONTEXT_MODE_SYNC_UNKNOWN')
    if (this.inUse(key)) throw new HarnessError('Another program has this database open.', 'CONTEXT_MODE_SYNC_OPEN')
    const aside = `${path}.dsh-delete-${process.pid}`
    renameSync(path, aside)
    rmSync(aside, { recursive: true, force: true })
  }

  /**
   * 判断是否提示开启同步。
   * @param directory - 刚打开的工作目录。
   * @returns 保存着此工作树记录的共享数据库；没有记录或提示已处理时为 undefined。
   */
  offer(directory: string): string | undefined {
    if (this.ledger.prepare('SELECT 1 FROM offers WHERE directory = ?').get(directory) !== undefined) return undefined
    const root = join(this.sharedDir, 'projects')
    if (!existsSync(root) || !existsSync(directory)) return undefined
    const { worktree } = projectStore(this.storageDir, realpathSync.native(directory))
    return readdirSync(root).find(key => KEY.test(key) && this.holds(join(root, key, 'context.db'), worktree))
  }

  private holds(path: string, worktree: string): boolean {
    if (!existsSync(path)) return false
    try {
      const db = new DatabaseSync(path, { readOnly: true, timeout: this.timeoutMs })
      try {
        return db.prepare('SELECT 1 WHERE EXISTS (SELECT 1 FROM sources WHERE worktree = ?) OR EXISTS (SELECT 1 FROM events WHERE worktree = ?)')
          .get(worktree, worktree) !== undefined
      } finally {
        db.close()
      }
    } catch {
      // 读不了的数据库不能说明有记录；设置页的列表会显示读取错误。
      return false
    }
  }

  /**
   * 记录用户已处理提示，此目录不再显示。
   * @param directory - 工作目录。
   */
  answerOffer(directory: string): void {
    this.ledger.prepare('INSERT OR IGNORE INTO offers VALUES (?, ?)').run(directory, Date.now())
  }

  /** 关闭账本。 */
  close(): void {
    this.ledger.close()
  }
}

/** 网页的原始内容跟随可读正文处理，不单独列出。 */
function visible(conflicts: readonly DocumentPair[]): DocumentPair[] {
  const labels = new Set(conflicts.map(item => item.label))
  return conflicts.filter(item => !(item.kind === 'url' && item.label.endsWith(RAW_SUFFIX) && labels.has(item.label.slice(0, -RAW_SUFFIX.length))))
}
