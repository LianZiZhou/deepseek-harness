import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  SessionAlreadyExistsError, SessionPurgeInProgressError,
  type SessionPersistence,
} from '@deepseek-ai/dsh-session-persistence'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { meta, oneTurnLog } from '../../session-persistence/tests/contract.ts'
import { runTrashContract } from '../../session-persistence/tests/trash-contract.ts'
import { projectDir, sessionDir } from '../src/format.ts'

const rmFailure = vi.hoisted(() => ({ error: undefined as Error | undefined }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    rm: (path: string, options?: Parameters<typeof actual.rm>[1]) => {
      const error = rmFailure.error
      rmFailure.error = undefined
      return error === undefined ? actual.rm(path, options) : Promise.reject(error)
    },
  }
})

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  rmFailure.error = undefined
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function mount(root?: string): Promise<{ root: string; persistence: SessionPersistence }> {
  const dir = root ?? await mkdtemp(join(tmpdir(), 'dsh-jsonl-trash-'))
  const ctx = new Context()
  const fiber = ctx.use(JsonlSessionPersistence, { root: dir, compression: 'none' })
  await fiber
  cleanups.push(async () => {
    await fiber.dispose()
    if (root === undefined) await fs.rm(dir, { recursive: true, force: true })
  })
  return { root: dir, persistence: ctx.sessionPersistence }
}

async function stored(persistence: SessionPersistence, id: string): Promise<ReturnType<typeof meta>> {
  const header = meta(id, '/work')
  const handle = await persistence.create(header)
  await handle.append(oneTurnLog())
  await handle.close()
  return header
}

runTrashContract('jsonl-zstd', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-jsonl-trash-contract-'))
  const instance = async () => {
    const ctx = new Context()
    const fiber = ctx.use(JsonlSessionPersistence, { root, compression: 'zstd' })
    await fiber
    return { context: ctx, persistence: ctx.sessionPersistence, dispose: async () => { await fiber.dispose() } }
  }
  const primary = await instance()
  return {
    context: primary.context,
    persistence: primary.persistence,
    dispose: async () => {
      await primary.dispose()
      await fs.rm(root, { recursive: true, force: true })
    },
    reopen: instance,
  }
})

describe('JSONL trash layout', () => {
  it('moves the Session directory under .trash with a marker naming its header and time', async () => {
    const { root, persistence } = await mount()
    const header = await stored(persistence, 'layout')
    await persistence.trash(header.id, { trashedAt: 1234 })
    const project = projectDir(root, '/work').slice(root.length + 1)
    expect(await readdir(join(root, '.trash', project))).toEqual(['layout'])
    const marker: unknown = JSON.parse(await readFile(join(root, '.trash', project, 'layout', 'trash.json'), 'utf8'))
    expect(marker).toMatchObject({ kind: 'dsh-session-trash', version: 1, trashedAt: 1234, header: { id: 'layout', cwd: '/work' } })
    expect(await readdir(projectDir(root, '/work'))).toEqual([])
    await persistence.restore(header.id)
    expect(await readdir(sessionDir(root, '/work', header.id))).not.toContain('trash.json')
  })

  it('finishes an interrupted purge and refuses to restore it meanwhile', async () => {
    const { root, persistence } = await mount()
    const header = await stored(persistence, 'interrupted')
    await persistence.trash(header.id, { trashedAt: 1 })
    rmFailure.error = Object.assign(new Error('simulated crash during removal'), { code: 'EIO' })
    await expect(persistence.purge(header.id)).rejects.toThrow('simulated crash during removal')

    const reopened = await mount(root)
    const [entry, ...rest] = await reopened.persistence.listTrash()
    expect(rest).toEqual([])
    expect(entry).toMatchObject({ id: header.id, header: { id: header.id }, trashedAt: 1, purging: true })
    await expect(reopened.persistence.restore(header.id)).rejects.toBeInstanceOf(SessionPurgeInProgressError)
    await reopened.persistence.purge(header.id)
    expect(await reopened.persistence.listTrash()).toEqual([])
    expect(await readdir(join(root, '.trash', '.purging'))).toEqual([])
  })

  it('keeps a Session stored when the trash marker was written but the move did not happen', async () => {
    const { root, persistence } = await mount()
    const header = await stored(persistence, 'marker-only')
    await writeFile(join(sessionDir(root, '/work', header.id), 'trash.json'), '{"kind":"dsh-session-trash","version":1,"trashedAt":9}\n')
    expect((await persistence.stat(header.id))?.header.id).toBe(header.id)
    expect(await persistence.listTrash()).toEqual([])
    await persistence.trash(header.id, { trashedAt: 10 })
    expect((await persistence.listTrash()).map(entry => entry.trashedAt)).toEqual([10])
  })

  it('refuses to restore over a Session created with the same id after the trash', async () => {
    const { persistence } = await mount()
    const header = await stored(persistence, 'reused')
    await persistence.trash(header.id, { trashedAt: 1 })
    await stored(persistence, 'reused')
    await expect(persistence.restore(header.id)).rejects.toBeInstanceOf(SessionAlreadyExistsError)
  })
})
