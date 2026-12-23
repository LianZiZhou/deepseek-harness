/** Header index behavior: which listings read stored lines, which open logs, and what survives an unusable index. */
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { SESSION_FORMAT_VERSION, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import { JsonlSessionPersistence } from '../src/index.ts'

const dirs: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

const id = (raw: string): SessionId => brandString<SessionId>(raw)
const header = (raw: string): SessionHeader => ({ version: SESSION_FORMAT_VERSION, id: id(raw), createdAt: 1_000, cwd: '/work', isSeeded: false })

async function home(): Promise<{ root: string; headerIndex: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-jsonl-index-'))
  dirs.push(dir)
  await mkdir(join(dir, 'sessions'))
  return { root: join(dir, 'sessions'), headerIndex: join(dir, 'cache', 'session-headers.json') }
}

/** Run one process's lifetime: mount, act, and dispose, which awaits the index write. */
async function inProcess<T>(
  config: { root: string; headerIndex: string }, run: (persistence: SessionPersistence, ctx: Context) => Promise<T>,
): Promise<T> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(JsonlSessionPersistence, { ...config, compression: 'none' })
  const result = await run(ctx.sessionPersistence, ctx)
  contexts.splice(contexts.indexOf(ctx), 1)
  await ctx.fiber.dispose()
  return result
}

async function store(persistence: SessionPersistence, raw: string): Promise<void> {
  const handle = await persistence.create(header(raw))
  await handle.append([{ type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } }])
  await handle.close()
}

const created = async (persistence: SessionPersistence): Promise<Record<string, number>> =>
  Object.fromEntries((await persistence.list()).map(entry => [entry.header.id, entry.header.createdAt]))

interface Index { version: number; root: string; entries: [string, string, string][] }
const readIndex = async (file: string): Promise<Index> => JSON.parse(await readFile(file, 'utf8')) as Index

/** Change `createdAt` in every indexed line, so a listing shows whether it used the index or the log. */
async function markIndex(file: string, change: Partial<Index> = {}): Promise<void> {
  const index = await readIndex(file)
  await writeFile(file, JSON.stringify({
    ...index, entries: index.entries.map(([path, revision, line]) => [path, revision, line.replace('"createdAt":1000', '"createdAt":2000')]), ...change,
  }))
}

describe('header index', () => {
  it('lists unchanged logs from their stored lines and opens changed or new ones', async () => {
    const config = await home()
    await inProcess(config, async (persistence) => {
      await store(persistence, 'kept')
      await store(persistence, 'changed')
      expect(await created(persistence)).toEqual({ kept: 1_000, changed: 1_000 })
    })
    expect((await readIndex(config.headerIndex)).entries).toHaveLength(2)
    if (process.platform !== 'win32') expect((await stat(config.headerIndex)).mode & 0o777).toBe(0o600)
    await markIndex(config.headerIndex)

    await inProcess(config, async (persistence) => {
      const writer = await persistence.open(id('changed'), 'write')
      await writer.append([{ type: 'turn/end', seq: SessionSeq(1), time: 2, data: { turn: 1, reason: { kind: 'completed' } } }])
      await writer.close()
      await store(persistence, 'new')
      expect(await created(persistence)).toEqual({ kept: 2_000, changed: 1_000, new: 1_000 })
    })
    expect((await readIndex(config.headerIndex)).entries).toHaveLength(3)
  })

  it('leaves the index alone when it already describes every log', async () => {
    const config = await home()
    await inProcess(config, async (persistence) => { await store(persistence, 'only'); await persistence.list() })
    const { mtimeNs, ino } = await stat(config.headerIndex, { bigint: true })
    await inProcess(config, async (persistence) => { await persistence.list(); await persistence.list() })
    expect(await stat(config.headerIndex, { bigint: true })).toMatchObject({ mtimeNs, ino })
  })

  it('drops deleted Sessions from the index', async () => {
    const config = await home()
    await inProcess(config, async (persistence) => { await store(persistence, 'kept'); await store(persistence, 'gone'); await persistence.list() })
    await inProcess(config, async (persistence) => {
      await (await persistence.reserveDeletion(id('gone'))).delete()
      expect(await created(persistence)).toEqual({ kept: 1_000 })
    })
    expect((await readIndex(config.headerIndex)).entries).toHaveLength(1)
  })

  it.each([
    ['another layout version', { version: 2 }],
    ['another Session root', { root: '/elsewhere' }],
    ['malformed entries', { entries: [['only a path']] as unknown[] as Index['entries'] }],
    ['a list that is not one', { entries: {} as Index['entries'] }],
  ])('reads the logs instead of an index with %s', async (_case, change) => {
    const config = await home()
    await inProcess(config, async (persistence) => { await store(persistence, 'only'); await persistence.list() })
    await markIndex(config.headerIndex, change)
    await inProcess(config, async (persistence) => { expect(await created(persistence)).toEqual({ only: 1_000 }) })
    expect(await readIndex(config.headerIndex)).toMatchObject({ version: 1, root: config.root, entries: [expect.any(Array)] })
  })

  it.each(['', '{"version":1', 'null'])('replaces an index that is not JSON it can use: %j', async (content) => {
    const config = await home()
    await inProcess(config, async (persistence) => { await store(persistence, 'only'); await persistence.list() })
    await writeFile(config.headerIndex, content)
    await inProcess(config, async (persistence) => { expect(await created(persistence)).toEqual({ only: 1_000 }) })
    expect((await readIndex(config.headerIndex)).entries).toHaveLength(1)
  })

  it('validates a stored line like the log line it copies', async () => {
    const config = await home()
    await inProcess(config, async (persistence) => { await store(persistence, 'only'); await persistence.list() })
    const { entries: [[path, revision]], ...index } = await readIndex(config.headerIndex) as Index & { entries: [[string, string, string]] }
    await writeFile(config.headerIndex, JSON.stringify({ ...index, entries: [[path, revision, '{"version":']] }))
    await inProcess(config, async (persistence) => { expect(await persistence.list()).toEqual([]) })
  })

  it('keeps listing when the index cannot be saved, and reports it', async () => {
    const config = await home()
    await writeFile(join(config.root, '..', 'cache'), 'not a directory')
    await inProcess(config, async (persistence, ctx) => {
      const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
      await store(persistence, 'only')
      expect(await created(persistence)).toEqual({ only: 1_000 })
      await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringContaining('header index was not saved')) })
    })
  })
})
