/** 用真实 Worker 与临时工作树验证项目隔离、清理和历史统计。 */
import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import { afterEach, expect, it, vi } from 'vitest'
import { ContextModeEngine } from '../src/engine.ts'
import { projectRoot } from '../src/protocol.ts'
import { Sidecar } from '../src/sidecar.ts'

// 每个测试依次启动多个 Worker，机器繁忙时超过默认的 5 秒。
vi.setConfig({ testTimeout: 30_000 })

const engines = new Set<ContextModeEngine>()
const roots: string[] = []
afterEach(async () => {
  await Promise.all([...engines].map(engine => engine.close()))
  engines.clear()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

function start(storageDir: string): ContextModeEngine {
  const engine = new ContextModeEngine({ storageDir, replaceTriggerBytes: 4096, timeoutMs: 10_000 })
  engines.add(engine)
  return engine
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-ctx-test-'))
  roots.push(root)
  const storageDir = join(root, 'store')
  const directory = join(root, 'main')
  await mkdir(storageDir)
  execFileSync('git', ['init', '-q', directory])
  return { root, storageDir, directory }
}

function project(engine: ContextModeEngine, directory: string) {
  const target = { directory, session: 'shared-session' }
  let id = 0
  const tool = async (name: string, args: Record<string, unknown>) => (await engine.call('tool', { ...target, name, args, callId: `call-${++id}` })).text
  return {
    index: (content: string) => tool('ctx_index', { content, source: content }),
    search: (term: string) => tool('ctx_search', { queries: [term], scope: 'project' }),
    purge: (args: Record<string, unknown>) => tool('ctx_purge', args),
    after: (text: string) => engine.call('after', { ...target, tool: 'bash', callId: `call-${++id}`, label: 'log', input: { command: 'print' }, text, isError: false }),
  }
}

it('waits for another Worker that is creating the statistics store', async () => {
  const { storageDir } = await fixture()
  const holder = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads')
    const { DatabaseSync } = require('node:sqlite')
    const db = new DatabaseSync(workerData)
    db.exec('BEGIN IMMEDIATE')
    parentPort.postMessage('locked')
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200)
    db.exec('COMMIT')
    db.close()
  `, { eval: true, workerData: join(storageDir, 'dsh-context-mode.db') })
  const exited = new Promise(resolve => holder.once('exit', resolve))
  try {
    await new Promise(resolve => holder.once('message', resolve))
    // 锁仍被占用时超过等待上限则失败，释放后打开成功。
    expect(() => new Sidecar(storageDir, 1)).toThrow(/locked/u)
    const sidecar = new Sidecar(storageDir, 4_000)
    expect(sidecar.totals()).toEqual([])
    sidecar.close()
  } finally {
    await exited
  }
})

it('isolates simultaneous indexes, project searches and cleanup across Git worktrees and subdirectories', async () => {
  const { root, storageDir, directory } = await fixture()
  const linked = join(root, 'linked')
  const child = join(directory, 'child')
  await mkdir(child)
  execFileSync('git', ['-C', directory, '-c', 'user.email=test@example.org', '-c', 'user.name=Test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'first', '--allow-empty'])
  execFileSync('git', ['-C', directory, 'worktree', 'add', '-q', '--detach', linked])
  const engine = start(storageDir)
  const first = project(engine, directory)
  const second = project(engine, linked)
  const third = project(engine, child)
  await Promise.all([first.index('redquartz'), second.index('bluequartz'), third.index('greenquartz')])
  expect(await first.search('bluequartz')).toMatch(/^No hits/u)
  expect(await third.search('redquartz')).toMatch(/^No hits/u)
  const status = await engine.call('status', undefined)
  expect(status.workspaces).toHaveLength(3)
  for (const row of status.workspaces) {
    expect(row).toMatchObject({ sources: 1, chunks: 1, replaced: 0, purgeBlocked: false })
  }
  await engine.call('purge', { directory })
  expect(await second.search('bluequartz')).toContain('bluequartz')
  expect(await third.search('greenquartz')).toContain('greenquartz')
  expect(await first.search('redquartz')).toMatch(/^No hits/u)
})

it('keeps both search and metrics when a purge has conflicting arguments, then clears only a confirmed project', async () => {
  const { storageDir, directory } = await fixture()
  const engine = start(storageDir)
  const current = project(engine, directory)
  const text = '数据库迁移失败，用户表缺少字段\n'.repeat(400)
  const { replacement } = await current.after(text)
  expect(replacement).toBeDefined()
  await expect(current.purge({ project: true, session: 'shared-session' })).rejects.toThrow(/scope/u)
  expect(await current.search('字段')).toContain('用户表缺少字段')
  const { workspaces } = await engine.call('status', undefined)
  expect(workspaces).toMatchObject([{
    directory, calls: 2, replaced: 1, originalBytes: Buffer.byteLength(text),
    pointerBytes: Buffer.byteLength(replacement ?? ''),
  }])
  expect(await current.purge({ project: true })).toContain('deleted')
  expect((await engine.call('status', undefined)).workspaces).toEqual([])
})

it('blocks both cleanup entries after a directory moves and keeps its parent searchable after restart', async () => {
  const { storageDir, directory } = await fixture()
  const child = join(directory, 'nested')
  await mkdir(child)
  const first = start(storageDir)
  await project(first, directory).index('parentquartz')
  await project(first, child).index('nestedquartz')
  await first.close()
  engines.delete(first)
  await rename(child, join(directory, 'moved'))
  const second = start(storageDir)
  expect((await second.call('status', undefined)).workspaces).toContainEqual(expect.objectContaining({ directory: child, purgeBlocked: true }))
  await expect(second.call('purge', { directory: child })).rejects.toThrow()
  await mkdir(child)
  await expect(project(second, child).purge({ project: true })).rejects.toThrow()
  expect(await project(second, directory).search('parentquartz')).toContain('parentquartz')
})

it('keeps legacy cumulative totals separate from UTC deltas and only clears the private data after a restart', async () => {
  const { storageDir, directory } = await fixture()
  const db = new DatabaseSync(join(storageDir, 'dsh-context-mode.db'))
  try {
    db.exec(`CREATE TABLE totals (directory TEXT PRIMARY KEY, replaced INTEGER, original_bytes INTEGER, pointer_bytes INTEGER, updated_at INTEGER);
      CREATE TABLE lines (directory TEXT, session TEXT, source TEXT, label TEXT, line INTEGER, text TEXT); PRAGMA user_version = 1;`)
    db.prepare('INSERT INTO totals VALUES (?, 3, 9000, 120, 1000)').run(directory)
    db.prepare('INSERT INTO lines VALUES (?, ?, ?, ?, ?, ?)').run(directory, 'shared-session', 's1', 'old', 1, '旧版秘密记录')
  } finally {
    db.close()
  }
  const engine = start(storageDir)
  const legacy = {
    directory, replaced: 3, originalBytes: 9000, pointerBytes: 120, updatedAt: 1000, legacy: true, days: [], purgeBlocked: true,
  }
  expect((await engine.call('status', undefined)).workspaces).toEqual([legacy])
  await expect(engine.call('purge', { directory })).rejects.toThrow()
  const current = project(engine, directory)
  const text = '前端日志插件读取记录\n'.repeat(500)
  const { replacement } = await current.after(text)
  const [mixed] = (await engine.call('status', undefined)).workspaces
  expect(mixed).toBeDefined()
  if (!mixed || !replacement) throw new Error('Missing replacement')
  expect(mixed).not.toHaveProperty('calls')
  expect(mixed).toMatchObject({ legacy: true, replaced: 4, sources: 1, purgeBlocked: false,
    days: [{ date: new Date(mixed.updatedAt).toISOString().slice(0, 10), calls: 1, replaced: 1,
      originalBytes: Buffer.byteLength(text), pointerBytes: Buffer.byteLength(replacement) }],
  })
  expect(await current.search('秘密')).not.toContain('旧版秘密记录')
  await engine.close()
  engines.delete(engine)
  const restarted = start(storageDir)
  expect(await project(restarted, directory).search('前端')).toContain('前端日志插件读取记录')
  await restarted.call('purge', { directory })
  expect((await restarted.call('status', undefined)).workspaces).toEqual([legacy])
})

async function indexPath(storageDir: string, directory: string): Promise<string> {
  const projects = join(projectRoot(storageDir, directory), 'projects')
  const [key] = await readdir(projects)
  if (!key) throw new Error('Missing project database')
  return join(projects, key, 'context.db')
}

it('rejects all purge scopes when another worktree owns rows in the same database', async () => {
  const { storageDir, directory } = await fixture()
  const engine = start(storageDir)
  const current = project(engine, directory)
  await current.index('firstquartz')
  await current.index('secondquartz')
  const db = new DatabaseSync(await indexPath(storageDir, directory))
  try {
    db.prepare('UPDATE sources SET worktree = ? WHERE label = ?').run(join(directory, 'other'), 'secondquartz')
    const { workspaces } = await engine.call('status', undefined)
    expect(workspaces).toMatchObject([{ directory, purgeBlocked: true }])
    expect(workspaces[0]?.indexError).toBeTypeOf('string')
    await expect(engine.call('purge', { directory })).rejects.toThrow()
    for (const scope of [{ project: true }, { session: 'shared-session' }, { source: 'firstquartz' }]) {
      await expect(current.purge(scope)).rejects.toThrow()
    }
    expect(db.prepare('SELECT count(*) AS n FROM sources').get()?.n).toBe(2)
  } finally {
    db.close()
  }
})

it('does not clear a sibling source or return stale CJK fallback lines after a source purge', async () => {
  const { storageDir, directory } = await fixture()
  const engine = start(storageDir)
  const current = project(engine, directory)
  const { replacement } = await current.after('数据库迁移失败，用户表缺少字段\n'.repeat(400))
  const source = /source:"([^"]+)"/u.exec(replacement ?? '')?.[1]
  if (!source) throw new Error('Missing source handle')
  await current.index('keepquartz')
  await expect(current.purge({ project: true, extra: true })).rejects.toThrow(/scope/u)
  await expect(current.purge({ source: '  ' })).rejects.toThrow(/scope/u)
  expect(await current.purge({ source: 'log' })).toContain('deleted 0 rows')
  expect(await current.search('字段')).toContain('用户表缺少字段')
  expect(await current.purge({ source })).toContain('deleted')
  expect(await current.search('字段')).not.toContain('用户表缺少字段')
  expect(await current.search('keepquartz')).toContain('keepquartz')
  await engine.call('release', { session: 'shared-session' })
  expect(await current.search('keepquartz')).toContain('keepquartz')
})

it('rejects a database replaced with another index for the same Git worktree and still reports the intact one', async () => {
  const { directory, storageDir } = await fixture()
  const sibling = join(directory, 'other')
  await mkdir(sibling)
  const first = start(storageDir)
  await project(first, directory).index('originalquartz')
  await project(first, sibling).index('siblingquartz')
  await first.close()
  engines.delete(first)
  const original = await indexPath(storageDir, directory)
  const other = await indexPath(storageDir, sibling)
  await rename(original, `${original}.backup`)
  await copyFile(other, original)
  const second = start(storageDir)
  const { workspaces } = await second.call('status', undefined)
  expect(workspaces).toContainEqual(expect.objectContaining({ directory, purgeBlocked: true }))
  expect(workspaces).toContainEqual(expect.objectContaining({ directory: sibling, purgeBlocked: false, sources: 1 }))
  await expect(second.call('purge', { directory })).rejects.toThrow()
  await expect(project(second, directory).purge({ project: true })).rejects.toThrow()
  await expect(project(second, directory).search('siblingquartz')).rejects.toThrow()
  expect(await project(second, sibling).search('siblingquartz')).toContain('siblingquartz')
})
