/** SQLite trash: hiding, restore, Segment-sharing purge, retained JSONL history, and interrupted purge. @module */
import { describe, expect, it, vi } from 'vitest'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { SESSION_FORMAT_VERSION, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { SessionPurgeInProgressError } from '@deepseek-ai/dsh-session-persistence'
import { meta, oneTurnLog } from '../../session-persistence/tests/contract.ts'
import { runTrashContract } from '../../session-persistence/tests/trash-contract.ts'
import { persistenceFixture } from './fixtures/persistence.ts'

const rmFailure = vi.hoisted(() => ({ suffix: undefined as string | undefined }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    rm: (path: string, options?: Parameters<typeof actual.rm>[1]) => {
      const suffix = rmFailure.suffix
      if (suffix !== undefined && path.endsWith(suffix)) {
        rmFailure.suffix = undefined
        return Promise.reject(Object.assign(new Error('simulated crash during purge'), { code: 'EIO' }))
      }
      return actual.rm(path, options)
    },
  }
})

runTrashContract('sqlite', async () => {
  const fixture = await persistenceFixture()
  const backend = await fixture.mount('sqlite')
  return {
    context: backend.context,
    persistence: backend.persistence,
    dispose: () => backend.context.fiber.dispose(),
    reopen: async () => {
      const reopened = await fixture.mount('sqlite')
      return { persistence: reopened.persistence, dispose: () => reopened.context.fiber.dispose() }
    },
  }
})

function count(root: string, sql: string, ...values: string[]): number {
  const db = new DatabaseSync(join(root, '.segments', 'sessions.sqlite'), { readOnly: true })
  try {
    return (db.prepare(sql).get(...values) as { n: number }).n
  } finally {
    db.close()
  }
}

describe('SQLite trash', () => {
  it('purges a fork parent while the child keeps the shared prefix', async () => {
    const fixture = await persistenceFixture()
    const { persistence } = await fixture.mount('sqlite')
    const parent = meta('parent', '/work')
    const writer = await persistence.create(parent)
    await writer.append(oneTurnLog())
    await writer.close()
    const endSeq = SessionLogOffset(3)
    const marker: SessionEvent<'session/end-seed'> = { type: 'session/end-seed', seq: SessionSeq(endSeq), time: 0, data: { inherited: true } }
    const child = await persistence.create({ version: SESSION_FORMAT_VERSION, id: meta('child').id, createdAt: 0, isSeeded: true },
      { inheritedEventCount: endSeq, parentSource: { sessionId: parent.id, endSeq, continuation: [marker] } })
    await child.close()

    await persistence.trash(parent.id, { trashedAt: 1 })
    await persistence.purge(parent.id)
    await using reader = await persistence.open(meta('child').id, 'read')
    expect((await reader.read()).events).toEqual([...oneTurnLog().slice(0, 3), marker])
    expect(count(fixture.root, 'SELECT count(*) AS n FROM sessions WHERE session_id = ?', 'parent')).toBe(0)

    await persistence.trash(meta('child').id, { trashedAt: 2 })
    await persistence.purge(meta('child').id)
    expect(count(fixture.root, 'SELECT count(*) AS n FROM segments')).toBe(0)
    expect(count(fixture.root, 'SELECT count(*) AS n FROM events')).toBe(0)
    expect(count(fixture.root, 'SELECT count(*) AS n FROM session_tools')).toBe(0)
  })

  it('trashes and purges the retained JSONL history of an imported Session', async () => {
    const fixture = await persistenceFixture()
    const legacy = await fixture.mount('jsonl')
    const header = meta('imported', '/work')
    const source = await legacy.persistence.create(header)
    await source.append(oneTurnLog())
    await source.close()
    await legacy.context.fiber.dispose()

    const { persistence } = await fixture.mount('sqlite')
    const reader = await persistence.open(header.id, 'read')
    await reader.close()
    await persistence.trash(header.id, { trashedAt: 7 })
    expect(await persistence.list()).toEqual([])
    expect((await persistence.listTrash()).map(entry => [entry.id, entry.trashedAt])).toEqual([[header.id, 7]])
    await persistence.restore(header.id)
    expect((await persistence.list()).map(entry => entry.header.id)).toEqual([header.id])

    await persistence.trash(header.id, { trashedAt: 8 })
    await persistence.purge(header.id)
    expect(await persistence.list()).toEqual([])
    expect(await persistence.listTrash()).toEqual([])
    expect((await readdir(join(fixture.root, '.segments'))).filter(name => name.endsWith('.json'))).toEqual([])
    expect(await readdir(join(fixture.root, '.trash', '.purging'))).toEqual([])
  })

  it('finishes an interrupted purge after a restart and refuses to restore it meanwhile', async () => {
    const fixture = await persistenceFixture()
    const first = await fixture.mount('sqlite')
    const header = meta('interrupted', '/work')
    const writer = await first.persistence.create(header)
    await writer.append(oneTurnLog())
    await writer.close()
    await first.persistence.trash(header.id, { trashedAt: 3 })
    rmFailure.suffix = '.json'
    await expect(first.persistence.purge(header.id)).rejects.toThrow('simulated crash during purge')
    await first.context.fiber.dispose()

    const { persistence } = await fixture.mount('sqlite')
    expect((await persistence.listTrash()).map(entry => [entry.id, entry.purging])).toEqual([[header.id, true]])
    await expect(persistence.restore(header.id)).rejects.toBeInstanceOf(SessionPurgeInProgressError)
    await persistence.purge(header.id)
    expect(await persistence.listTrash()).toEqual([])
    expect(count(fixture.root, 'SELECT count(*) AS n FROM events')).toBe(0)
  })
})
