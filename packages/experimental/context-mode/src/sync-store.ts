/** 两个 context-mode 数据库之间的逐条复制。只写入上游自己会写的表和列，并保持全文索引和行号区间一致。 */
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'

/** 本模块按此版本的表结构读写；上游升级表结构后须先核对再修改。 */
export const SYNC_SCHEMA_VERSION = 12
/** 单个事务写入的正文字节数，与上游相同，避免其他程序等锁超时。 */
const BATCH_BYTES = 1_048_576

const sourceSchema = z.object({
  id: z.number(), session_id: z.string(), worktree: z.string(), agent: z.string(), kind: z.enum(['path', 'content', 'url']),
  label: z.string(), bytes_total: z.number(), chunk_count: z.number(),
  created_ts: z.number(), created_at: z.string(), accessed_ts: z.number(),
})
const eventSchema = z.object({
  seq: z.number(), session_id: z.string(), worktree: z.string(), agent: z.string(), kind: z.string(),
  tool: z.string().nullable(), key: z.string().nullable(), path: z.string().nullable(), ok: z.number().nullable(),
  exit_code: z.number().nullable(), bytes: z.number().nullable(), body: z.string().nullable(), turn: z.number(),
  sandbox_bytes: z.number(), returned_bytes: z.number(), created_at: z.number(), accessed_at: z.number(),
  subagent: z.string().nullable(), call_id: z.string().nullable(),
})
const chunkSchema = z.object({ rowid: z.number(), ord: z.number(), body: z.string(), title: z.string() })
const unitSchema = z.object({ ord: z.number(), body: z.string() })
const spanSchema = z.object({
  chunk_lo: z.number().nullable(), chunk_hi: z.number().nullable(), unit_lo: z.number().nullable(), unit_hi: z.number().nullable(),
})

/** 一条来源记录，不含正文。 */
export type StoredSource = z.infer<typeof sourceSchema>
/** 一条日志记录。 */
export type StoredEvent = z.infer<typeof eventSchema>

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32)
}

/**
 * 复制后仍保持不变的来源身份。
 * @param row - 来源记录。
 * @returns 不含本库编号和访问时间的指纹。
 */
export function sourceFingerprint(row: StoredSource): string {
  return digest(['s', row.session_id, row.agent, row.kind, row.label, row.bytes_total, row.chunk_count, row.created_ts])
}

/**
 * 复制后仍保持不变的日志身份。上游会补写子代理和调用编号，因此不计入。
 * @param row - 日志记录。
 * @returns 不含本库编号和访问时间的指纹。
 */
export function eventFingerprint(row: StoredEvent): string {
  return digest(['e', row.session_id, row.agent, row.kind, row.tool, row.key, row.path, row.ok, row.exit_code, row.bytes, row.body,
    row.turn, row.sandbox_bytes, row.returned_bytes, row.created_at])
}

/**
 * 读取一个工作树的来源。
 * @param db - context-mode 数据库。
 * @param worktree - 工作树的真实路径。
 * @returns 按写入顺序排列的来源。
 */
export function sourcesOf(db: DatabaseSync, worktree: string): StoredSource[] {
  return db.prepare('SELECT * FROM sources WHERE worktree = ? ORDER BY id').all(worktree).map(row => sourceSchema.parse(row))
}

/**
 * 读取一个工作树的日志。
 * @param db - context-mode 数据库。
 * @param worktree - 工作树的真实路径。
 * @returns 按写入顺序排列的日志。
 */
export function eventsOf(db: DatabaseSync, worktree: string): StoredEvent[] {
  return db.prepare('SELECT * FROM events WHERE worktree = ? ORDER BY seq').all(worktree).map(row => eventSchema.parse(row))
}

/** source_id 没有索引，按上游登记的行号区间逐行查找；区间不完整时才扫描全表。 */
function chunksOf(db: DatabaseSync, source: StoredSource): z.infer<typeof chunkSchema>[] {
  const { chunk_lo: lo, chunk_hi: hi } = spanOf(db, source.id)
  const columns = 'c.rowid AS rowid, CAST(c.ord AS INTEGER) AS ord, c.body AS body, c.title AS title'
  if (lo !== null && hi !== null) {
    const rows = db.prepare(`WITH RECURSIVE span(rid) AS (SELECT :lo UNION ALL SELECT rid + 1 FROM span WHERE rid < :hi)
      SELECT ${columns} FROM span CROSS JOIN chunks c ON c.rowid = span.rid WHERE c.source_id = :id ORDER BY 2`).all({ lo, hi, id: source.id })
    if (rows.length === source.chunk_count) return rows.map(row => chunkSchema.parse(row))
  }
  return db.prepare(`SELECT ${columns} FROM chunks c WHERE c.source_id = ? ORDER BY 2`).all(source.id).map(row => chunkSchema.parse(row))
}

function spanOf(db: DatabaseSync, id: number): z.infer<typeof spanSchema> {
  // 列出之后可能已被其他程序删除；此时分块数不符，不会复制。
  return spanSchema.parse(db.prepare('SELECT chunk_lo, chunk_hi, unit_lo, unit_hi FROM sources WHERE id = ?').get(id)
    ?? { chunk_lo: null, chunk_hi: null, unit_lo: null, unit_hi: null })
}

function unitsOf(db: DatabaseSync, id: number): z.infer<typeof unitSchema>[] {
  const { unit_lo: lo, unit_hi: hi } = spanOf(db, id)
  if (lo === null || hi === null) return []
  return db.prepare(`WITH RECURSIVE span(rid) AS (SELECT :lo UNION ALL SELECT rid + 1 FROM span WHERE rid < :hi)
    SELECT CAST(u.ord AS INTEGER) AS ord, u.body AS body FROM span CROSS JOIN line_units u ON u.rowid = span.rid
    WHERE u.source_id = :id ORDER BY u.rowid`).all({ lo, hi, id }).map(row => unitSchema.parse(row))
}

/**
 * 读取来源的正文。
 * @param db - context-mode 数据库。
 * @param source - 该库中的来源。
 * @returns 依次拼接的分块；分块边界以换行表示。
 */
export function sourceText(db: DatabaseSync, source: StoredSource): string {
  return chunksOf(db, source).map(chunk => chunk.body).join('\n')
}

/**
 * 比较同一文档的正文。同一文件可能按不同规则分块，因此忽略空行和行尾空白。
 * @param text - {@link sourceText} 的结果。
 * @returns 正文哈希。
 */
export function textHash(text: string): string {
  return digest(text.split('\n').map(line => line.trimEnd()).filter(line => line !== ''))
}

/**
 * 在一个写事务中执行操作，失败时撤销。
 * @param db - 目标数据库。
 * @param run - 同步写入。
 * @returns 操作结果。
 */
export function transaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = run()
    db.exec('COMMIT')
    return result
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

/** 须在写事务内调用。来源仍在写入、分块不全时不复制。 */
function insertSource(from: DatabaseSync, to: DatabaseSync, source: StoredSource): boolean {
  const chunks = chunksOf(from, source)
  if (chunks.length !== source.chunk_count) return false
  const { id } = z.object({ id: z.number() }).parse(to.prepare(`INSERT INTO sources
    (session_id, worktree, agent, kind, label, bytes_total, chunk_count, created_ts, created_at, accessed_ts)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`).get(
    source.session_id, source.worktree, source.agent, source.kind, source.label, source.bytes_total, source.chunk_count,
    source.created_ts, source.created_at, source.accessed_ts,
  ))
  const insert = to.prepare('INSERT INTO chunks(source_id, session_id, worktree, agent, ord, body, title) VALUES (?, ?, ?, ?, ?, ?, ?)')
  const trigram = to.prepare('INSERT INTO chunks_tri(rowid, body, title) VALUES (?, ?, ?)')
  const chunkRows = chunks.map(({ ord, body, title }) => {
    const row = Number(insert.run(id, source.session_id, source.worktree, source.agent, ord, body, title).lastInsertRowid)
    trigram.run(row, body, title)
    return row
  })
  if (chunkRows.length > 0) {
    to.prepare('UPDATE sources SET chunk_lo = ?, chunk_hi = ? WHERE id = ?').run(chunkRows[0] as number, chunkRows.at(-1) as number, id)
  }
  const unit = to.prepare('INSERT INTO line_units(body, source_id, session_id, ord) VALUES (?, ?, ?, ?)')
  const unitRows = unitsOf(from, source.id).map(({ ord, body }) => Number(unit.run(body, id, source.session_id, ord).lastInsertRowid))
  if (unitRows.length > 0) {
    to.prepare('UPDATE sources SET unit_lo = ?, unit_hi = ? WHERE id = ?').run(unitRows[0] as number, unitRows.at(-1) as number, id)
  }
  return true
}

/**
 * 删除来源及其全部索引行。须在写事务内调用。
 * @param db - context-mode 数据库。
 * @param source - 要删除的来源。
 */
export function removeSource(db: DatabaseSync, source: StoredSource): void {
  const remove = db.prepare("INSERT INTO chunks_tri(chunks_tri, rowid, body, title) VALUES ('delete', ?, ?, ?)")
  const chunk = db.prepare('DELETE FROM chunks WHERE rowid = ?')
  for (const { rowid, body, title } of chunksOf(db, source)) {
    remove.run(rowid, body, title)
    chunk.run(rowid)
  }
  if (spanOf(db, source.id).unit_lo !== null) db.prepare('DELETE FROM line_units WHERE source_id = ?').run(source.id)
  db.prepare('DELETE FROM sources WHERE id = ?').run(source.id)
}

/**
 * 分批复制来源。已提交的批次在中断后仍有效，下次同步按指纹识别。
 * @param from - 源数据库。
 * @param to - 目标数据库。
 * @param sources - 要复制的来源。
 * @returns 已完整复制的来源。
 */
export function copySources(from: DatabaseSync, to: DatabaseSync, sources: readonly StoredSource[]): StoredSource[] {
  const copied: StoredSource[] = []
  for (let start = 0; start < sources.length;) {
    let end = start
    for (let bytes = 0; end < sources.length && (end === start || bytes < BATCH_BYTES); end++) {
      bytes += (sources[end] as StoredSource).bytes_total
    }
    const batch = sources.slice(start, end)
    copied.push(...transaction(to, () => batch.filter(source => insertSource(from, to, source))))
    start = end
  }
  return copied
}

/**
 * 以一侧的文档替换另一侧的同名文档，读者不会看到中间状态。
 * @param from - 保留内容的一侧。
 * @param to - 被替换的一侧。
 * @param source - 保留的来源。
 * @param replaced - 目标库中同一文档的全部来源。
 * @returns 是否已替换；源内容仍在写入时不改动目标库。
 */
export function replaceDocument(from: DatabaseSync, to: DatabaseSync, source: StoredSource, replaced: readonly StoredSource[]): boolean {
  return transaction(to, () => {
    if (!insertSource(from, to, source)) return false
    for (const row of replaced) removeSource(to, row)
    return true
  })
}

/**
 * 按原有顺序复制日志。
 * @param to - 目标数据库。
 * @param events - 要复制的日志。
 */
export function copyEvents(to: DatabaseSync, events: readonly StoredEvent[]): void {
  const columns = Object.keys(eventSchema.shape).filter(name => name !== 'seq') as Exclude<keyof StoredEvent, 'seq'>[]
  // 每个会话轮次只有一条费用记录，由上游的唯一索引保证；已存在时保留目标库的那条。
  const insert = to.prepare(`INSERT OR IGNORE INTO events(${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
  for (let start = 0; start < events.length;) {
    let end = start
    for (let bytes = 0; end < events.length && (end === start || bytes < BATCH_BYTES); end++) {
      bytes += (events[end] as StoredEvent).body?.length ?? 0
    }
    const batch = events.slice(start, end)
    transaction(to, () => { for (const event of batch) insert.run(...columns.map(name => event[name])) })
    start = end
  }
}

/**
 * 把按路径索引的单个文件登记为文件来源，并移除同一文件的旧内容，与上游按路径索引的结果一致。
 * 其他程序的读取限制只检查文件来源，登记后同步过去的内容才会受到同样的限制。
 * @param path - DSH 的索引数据库。
 * @param worktree - 工作树的真实路径。
 * @param id - 刚写入的来源编号。
 * @param timeoutMs - 等待写入锁的最长毫秒数。
 */
export function markDocument(path: string, worktree: string, id: number, timeoutMs: number): void {
  const db = new DatabaseSync(path, { timeout: timeoutMs })
  try {
    transaction(db, () => {
      const rows = sourcesOf(db, worktree)
      const added = rows.find(row => row.id === id)
      if (added === undefined) return
      db.prepare("UPDATE sources SET kind = 'path' WHERE id = ?").run(id)
      for (const row of rows) if (row.kind === 'path' && row.label === added.label && row.id !== id) removeSource(db, row)
    })
  } finally {
    db.close()
  }
}
