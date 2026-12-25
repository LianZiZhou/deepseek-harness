/** Session lookups across many projects: which projects are read, and that remembered names never hide or alias a Session. */
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { SESSION_FORMAT_VERSION, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { JsonlSessionPersistence } from '../src/index.ts'
import { ProjectNameCache } from '../src/project-names.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, open: vi.fn(actual.open), readdir: vi.fn(actual.readdir) }
})

const dirs: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true })
})

const id = (raw: string): SessionId => brandString<SessionId>(raw)

async function temporaryRoot(): Promise<string> {
  const dir = await fs.mkdtemp(join(tmpdir(), 'dsh-jsonl-projects-'))
  dirs.push(dir)
  return dir
}

/** Date a directory before the timestamp granularity, so its names are remembered. */
const settle = async (dir: string, seconds = 1_000): Promise<void> => { await fs.utimes(dir, seconds, seconds) }

/**
 * Change time cannot be set, so the clock moves forward instead of waiting for the granularity to pass.
 * @param run - work that sees every directory as changed long ago.
 */
async function later<T>(run: () => Promise<T>): Promise<T> {
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 60_000)
  try { return await run() } finally { clock.mockRestore() }
}

async function mount(root: string): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  return ctx
}

async function store(ctx: Context, raw: string, cwd: string): Promise<void> {
  const handle = await ctx.sessionPersistence.create({ version: SESSION_FORMAT_VERSION, id: id(raw), createdAt: 1, cwd, isSeeded: false })
  await handle.append([{ type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } }])
  await handle.close()
}

describe('project names', () => {
  it('reads a project again only after its directory changed', async () => {
    const root = await temporaryRoot()
    const project = join(root, 'a')
    await fs.mkdir(join(project, 'one'), { recursive: true })
    const cache = new ProjectNameCache()
    const reads = vi.mocked(fs.readdir)
    await later(async () => {
      reads.mockClear()
      expect(await cache.candidates([project], id('one'))).toEqual([project])
      expect(await cache.candidates([project], id('two'))).toEqual([])
      expect(reads).toHaveBeenCalledTimes(1)
      await fs.mkdir(join(project, 'two'))
      await settle(project)
      expect(await cache.candidates([project], id('two'))).toEqual([project])
      expect(reads).toHaveBeenCalledTimes(2)
    })
  })

  it('does not remember names of a directory that changed within the timestamp granularity', async () => {
    const root = await temporaryRoot()
    const project = join(root, 'a')
    await fs.mkdir(project)
    const cache = new ProjectNameCache()
    const reads = vi.mocked(fs.readdir)
    reads.mockClear()
    await cache.candidates([project], id('one'))
    await cache.candidates([project], id('one'))
    expect(reads).toHaveBeenCalledTimes(2)
  })

  it('selects a project by a flat log, a name in another case, or a failed read', async () => {
    const root = await temporaryRoot()
    const [flat, cased, other, missing] = ['flat', 'cased', 'other', 'missing'].map(name => join(root, name)) as [string, string, string, string]
    await Promise.all([flat, cased, other].map(dir => fs.mkdir(dir)))
    await fs.writeFile(join(flat, 'one.jsonl.zstd'), '')
    await fs.mkdir(join(cased, 'ONE'))
    const cache = new ProjectNameCache()
    expect(await cache.candidates([flat, cased, other, missing], id('one'))).toEqual([flat, cased, missing])
    expect(await later(() => cache.candidates([other], id('one')))).toEqual([])
  })
})

describe('stat across projects', () => {
  it('opens no file when neither the store nor the log changed since the last read', async () => {
    const root = await temporaryRoot()
    const ctx = await mount(root)
    for (const name of ['a', 'b', 'c']) await store(ctx, name, `/work/${name}`)
    await later(async () => {
      const first = await ctx.sessionPersistence.stat(id('b'))
      const opens = vi.mocked(fs.open)
      opens.mockClear()
      const second = await ctx.sessionPersistence.stat(id('b'))
      expect(second).toEqual(first)
      expect(second?.header).not.toBe(first?.header)
      // Only the project that holds the Session is checked for the two obsolete flat logs.
      expect(opens.mock.calls.map(([path]) => String(path)).filter(path => !path.includes('work-b'))).toEqual([])
      expect(opens).toHaveBeenCalledTimes(2)
    })
  })

  it('finds a Session whose project directory kept its old timestamps', async () => {
    const root = await temporaryRoot()
    const ctx = await mount(root)
    await store(ctx, 'a', '/work/a')
    vi.spyOn(ProjectNameCache.prototype, 'candidates').mockResolvedValueOnce([])
    expect((await ctx.sessionPersistence.stat(id('a')))?.header.id).toBe('a')
  })

  it('reports a changed log and a Session that appears in a second project', async () => {
    const root = await temporaryRoot()
    const ctx = await mount(root)
    await store(ctx, 'a', '/work/a')
    await store(ctx, 'b', '/work/b')
    await later(async () => {
      const before = await ctx.sessionPersistence.stat(id('a'))
      const [projectA, projectB] = (await fs.readdir(root)).sort().map(name => join(root, name)) as [string, string]
      const [log] = (await fs.readdir(join(projectA, 'a'))).filter(name => name.endsWith('.jsonl')) as [string]
      await fs.appendFile(join(projectA, 'a', log), '{}\n')
      expect((await ctx.sessionPersistence.stat(id('a')))?.sizeBytes).toBe((before?.sizeBytes ?? 0) + 3)
      await fs.cp(join(projectA, 'a'), join(projectB, 'a'), { recursive: true })
      await expect(ctx.sessionPersistence.stat(id('a'))).rejects.toThrow('appears in multiple project directories')
    })
  })
})
