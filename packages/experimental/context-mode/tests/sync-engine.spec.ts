/** 用两个真实的 context-mode 数据库验证合并，不使用本机的共享目录。 */
import { existsSync, readdirSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ContextModeEngine } from '../src/engine.ts'
import { projectRoot } from '../src/protocol.ts'
import { SyncClient } from '../src/sync-client.ts'
import type { SyncConflict } from '../src/types.ts'

vi.setConfig({ testTimeout: 30_000 })
const closers: (() => Promise<void>)[] = []
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close() })

const signal = new AbortController().signal

function database(root: string): string {
  const projects = join(root, 'projects')
  return join(projects, readdirSync(projects)[0] as string, 'context.db')
}

function edit<T>(root: string, run: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(database(root), { timeout: 5_000 })
  try { return run(db) } finally { db.close() }
}

/** FTS5 自检；chunks_tri 不保存正文，改为逐行核对行号。 */
function checkIndexes(root: string): void {
  edit(root, (db) => {
    db.exec("INSERT INTO chunks(chunks) VALUES ('integrity-check')")
    db.exec("INSERT INTO line_units(line_units) VALUES ('integrity-check')")
    const rows = (sql: string) => db.prepare(sql).all().map(row => row.id)
    expect(rows('SELECT rowid AS id FROM chunks_tri ORDER BY rowid')).toEqual(rows('SELECT rowid AS id FROM chunks ORDER BY rowid'))
    for (const row of db.prepare('SELECT * FROM sources').all()) {
      const actual = db.prepare('SELECT count(*) AS n, min(rowid) AS lo, max(rowid) AS hi FROM chunks WHERE source_id = ?').get(row.id as number)
      expect(actual).toEqual({ n: row.chunk_count, lo: row.chunk_lo, hi: row.chunk_hi })
    }
  })
}

async function setup() {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'dsh-cm-sync-')))
  closers.push(() => rm(base, { recursive: true, force: true }))
  const project = join(base, 'project')
  const storageDir = join(base, 'dsh')
  // 共享目录按上游布局由另一个引擎写入，代表其他程序。
  const otherDir = join(base, 'other')
  await mkdir(join(project, '.git'), { recursive: true })
  await mkdir(storageDir)
  await mkdir(otherDir)
  const sharedDir = projectRoot(otherDir, project)
  const dshDir = projectRoot(storageDir, project)
  const open = (directory: string) => {
    const engine = new ContextModeEngine({ storageDir: directory, replaceTriggerBytes: 4096, timeoutMs: 10_000 })
    closers.push(() => engine.close())
    let call = 0
    const tool = async (name: string, args: Record<string, unknown>, document = false) => (await engine.call('tool', {
      directory: project, session: `s-${directory === storageDir ? 'dsh' : 'other'}`, name, args, callId: `c${++call}`, ...document ? { document } : {},
    })).text
    return {
      note: (content: string, source: string) => tool('ctx_index', { content, source }),
      file: (content: string, source: string) => tool('ctx_index', { content, source }, true),
      search: (query: string) => tool('ctx_search', { queries: [query], scope: 'project' }),
      purge: (source: string) => tool('ctx_purge', { source }),
    }
  }
  const dsh = open(storageDir)
  const other = open(otherDir)
  const connect = () => {
    const client = new SyncClient({ storageDir, sharedDir, timeoutMs: 1_000 })
    closers.push(() => client.close())
    return client
  }
  const client = connect()
  return {
    base, project, dshDir, sharedDir, dsh, other, client, connect,
    sync: (force = false) => client.call('sync', { directory: project, force }, signal),
    conflicts: () => client.call('conflicts', { directory: project }, signal),
  }
}

async function conflicting() {
  const fixture = await setup()
  await fixture.dsh.file('the quokka edition', 'src/a.ts')
  await fixture.other.file('the axolotl edition', 'src/a.ts')
  return { ...fixture, state: await fixture.sync() }
}

describe('context-mode store sync', () => {
  it('copies the history of each store to the other and keeps every index usable', async () => {
    const { dsh, other, sync, dshDir, sharedDir } = await setup()
    await dsh.note('quokka notes from this harness', 'mine')
    await other.note('axolotl notes from another harness', 'theirs')
    const state = await sync()
    expect(state.failure).toBeUndefined()
    expect(state).toMatchObject({ conflicts: 0 })
    expect(state.sent).toBeGreaterThan(0)
    expect(state.received).toBeGreaterThan(0)
    expect(await dsh.search('axolotl')).toContain('axolotl notes')
    expect(await other.search('quokka')).toContain('quokka notes')
    // 三元组索引负责词中片段。
    expect(await other.search('uokk')).toContain('quokka notes')
    checkIndexes(dshDir)
    checkIndexes(sharedDir)
  })

  it('copies nothing again on the next sync, even when it must compare everything', async () => {
    const { dsh, other, sync } = await setup()
    await dsh.note('quokka', 'mine')
    await other.note('axolotl', 'theirs')
    await sync()
    expect(await sync(true)).toMatchObject({ sent: 0, received: 0, conflicts: 0 })
  })

  it('creates the shared database when no other program has used the project', async () => {
    const { base, dsh, project } = await setup()
    await dsh.note('quokka', 'mine')
    const empty = join(base, 'empty')
    const client = new SyncClient({ storageDir: join(base, 'dsh'), sharedDir: empty, timeoutMs: 1_000 })
    closers.push(() => client.close())
    const state = await client.call('sync', { directory: project, force: false }, signal)
    expect(state.failure).toBeUndefined()
    expect(edit(empty, db => db.prepare('SELECT label FROM sources').all())).toEqual([{ label: 'mine' }])
  })

  it('leaves records of other worktrees in the shared database', async () => {
    const { dsh, other, sync, sharedDir, dshDir } = await setup()
    await dsh.note('quokka', 'mine')
    await other.note('axolotl', 'theirs')
    edit(sharedDir, (db) => { db.exec("UPDATE sources SET worktree = '/elsewhere'") })
    await sync()
    expect(edit(dshDir, db => db.prepare('SELECT label FROM sources').all())).toEqual([{ label: 'mine' }])
  })

  it('neither restores a deleted record nor deletes it from the other store', async () => {
    const { dsh, other, sync } = await setup()
    await dsh.note('quokka', 'mine')
    await other.note('axolotl', 'theirs')
    await sync()
    await dsh.purge('theirs')
    await sync()
    expect(await sync(true)).toMatchObject({ sent: 0, received: 0 })
    expect(await dsh.search('axolotl')).not.toContain('theirs')
    expect(await other.search('axolotl')).toContain('axolotl')
  })

  it('takes the newer text of a file that only one side indexed again', async () => {
    const { dsh, other, sync, dshDir, sharedDir } = await setup()
    // DSH 引擎只接受自己建立的库，因此由代表其他程序的一侧先建库。
    await other.note('unrelated', 'seed')
    await dsh.file('first quokka edition', 'src/a.ts')
    await sync()
    await other.file('second axolotl edition', 'src/a.ts')
    expect(await sync()).toMatchObject({ conflicts: 0 })
    expect(await dsh.search('axolotl')).toContain('second axolotl edition')
    await dsh.file('third wombat edition', 'src/a.ts')
    expect(await sync()).toMatchObject({ conflicts: 0 })
    for (const root of [dshDir, sharedDir]) {
      const bodies = edit(root, db => db.prepare("SELECT c.body FROM chunks c JOIN sources s ON s.id = c.source_id WHERE s.kind = 'path'").all())
      expect(bodies).toEqual([{ body: 'third wombat edition' }])
      checkIndexes(root)
    }
  })

  it('keeps both texts of a file that changed on both sides until one is chosen', async () => {
    const { dsh, other, sync, conflicts, state } = await conflicting()
    expect(state).toMatchObject({ conflicts: 1 })
    expect(await sync(true)).toMatchObject({ conflicts: 1, sent: 0, received: 0 })
    const [conflict] = await conflicts() as [SyncConflict]
    expect(conflict).toMatchObject({ kind: 'path', label: 'src/a.ts', dsh: { text: 'the quokka edition' }, shared: { text: 'the axolotl edition', truncated: false } })
    expect(await dsh.search('quokka')).toContain('quokka edition')
    expect(await other.search('axolotl')).toContain('axolotl edition')
  })

  it.each([['dsh', 'quokka'], ['shared', 'axolotl']] as const)('replaces the other text when %s is kept', async (keep, word) => {
    const { client, project, conflicts, dshDir, sharedDir } = await conflicting()
    const [conflict] = await conflicts() as [SyncConflict]
    const state = await client.call('resolve', { directory: project, resolutions: [{ id: conflict.id, keep }] }, signal)
    expect(state).toMatchObject({ conflicts: 0 })
    for (const root of [dshDir, sharedDir]) {
      expect(edit(root, db => db.prepare('SELECT body FROM chunks').all())).toEqual([{ body: `the ${word} edition` }])
      checkIndexes(root)
    }
  })

  it('ignores a choice made for a text that has changed since', async () => {
    const { client, project, conflicts, dsh, dshDir } = await conflicting()
    const [conflict] = await conflicts() as [SyncConflict]
    await dsh.file('the wombat edition', 'src/a.ts')
    const state = await client.call('resolve', { directory: project, resolutions: [{ id: conflict.id, keep: 'shared' }] }, signal)
    expect(state).toMatchObject({ conflicts: 1 })
    expect(edit(dshDir, db => db.prepare('SELECT body FROM chunks').all())).toEqual([{ body: 'the wombat edition' }])
  })

  it('leaves a store of another schema version unchanged and recovers after it matches', async () => {
    const { dsh, other, sync, sharedDir } = await setup()
    await dsh.note('quokka', 'mine')
    await other.note('axolotl', 'theirs')
    const version = edit(sharedDir, db => db.prepare('PRAGMA user_version').get()?.user_version as number)
    edit(sharedDir, (db) => { db.exec(`PRAGMA user_version = ${version + 1}`) })
    expect((await sync()).failure).toMatchObject({ reason: 'version' })
    expect(edit(sharedDir, db => db.prepare('SELECT label FROM sources').all())).toEqual([{ label: 'theirs' }])
    edit(sharedDir, (db) => { db.exec(`PRAGMA user_version = ${version}`) })
    expect((await sync()).failure).toBeUndefined()
  })

  it('reports a store that stays locked, then finishes without duplicates', async () => {
    const { dsh, other, sync, sharedDir } = await setup()
    await dsh.note('quokka', 'mine')
    await other.note('axolotl', 'theirs')
    const lock = new DatabaseSync(database(sharedDir))
    try {
      lock.exec('BEGIN IMMEDIATE')
      expect((await sync()).failure).toMatchObject({ reason: 'busy' })
    } finally { lock.close() }
    expect((await sync()).failure).toBeUndefined()
    expect(edit(sharedDir, db => db.prepare("SELECT count(*) AS n FROM sources WHERE label = 'mine'").get())).toEqual({ n: 1 })
  })

  it('remembers its state in a new process', async () => {
    const { project, connect } = await conflicting()
    expect(await connect().call('states', { directories: [project, '/nowhere'] }, signal)).toMatchObject([
      { conflicts: 1, lastSyncAt: expect.any(Number) as number }, { conflicts: 0, sent: 0, received: 0 },
    ])
  })
})

describe('shared database management', () => {
  it('lists programs, worktrees and record counts without changing the database', async () => {
    const { other, client, project, sharedDir } = await setup()
    await other.note('axolotl', 'theirs')
    const { detected, databases } = await client.call('databases', undefined, signal)
    expect(detected).toBe(true)
    expect(databases).toMatchObject([{ contents: { sources: 1, worktrees: [{ path: project, exists: true, sources: 1 }] } }])
    expect(databases[0]?.key).toBe(readdirSync(join(sharedDir, 'projects'))[0])
  })

  it('refuses to delete a database a live program registered, and deletes it afterwards', async () => {
    const { other, client, sharedDir } = await setup()
    await other.note('axolotl', 'theirs')
    const [key] = readdirSync(join(sharedDir, 'projects')) as [string]
    const owners = join(sharedDir, 'projects', key, 'owners')
    await mkdir(owners, { recursive: true })
    await writeFile(join(owners, 'live.pid'), String(process.pid))
    await expect(client.call('remove', { key }, signal)).rejects.toMatchObject({ code: 'CONTEXT_MODE_SYNC_OPEN' })
    await writeFile(join(owners, 'live.pid'), 'not a process')
    await client.call('remove', { key }, signal)
    expect(existsSync(join(sharedDir, 'projects', key))).toBe(false)
    await expect(client.call('remove', { key: '../escape' }, signal)).rejects.toMatchObject({ code: 'CONTEXT_MODE_SYNC_UNKNOWN' })
  })

  it('offers synchronization only for a worktree with shared records, until the offer is answered', async () => {
    const { other, client, project, sharedDir } = await setup()
    const offer = (directory = project) => client.call('offer', { directory }, signal)
    await rm(sharedDir, { recursive: true, force: true })
    expect(await offer()).toBeUndefined()
    await other.note('axolotl', 'theirs')
    const [key] = readdirSync(join(sharedDir, 'projects')) as [string]
    // An unreadable neighbor does not hide the records.
    await mkdir(join(sharedDir, 'projects', '0000000000000000'))
    await writeFile(join(sharedDir, 'projects', '0000000000000000', 'context.db'), 'not a database '.repeat(100))
    expect(await offer()).toBe(key)
    const elsewhere = join(project, '..', 'elsewhere')
    await mkdir(join(elsewhere, '.git'), { recursive: true })
    expect(await offer(elsewhere)).toBeUndefined()
    await client.call('answerOffer', { directory: project }, signal)
    expect(await offer()).toBeUndefined()
  })
})
