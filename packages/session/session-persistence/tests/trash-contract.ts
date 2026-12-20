/**
 * Reusable trash contract for {@link SessionPersistence} backends that
 * implement `trash`, `restore`, `listTrash`, and `purge`. A backend package
 * calls {@link runTrashContract} with the same factory it passes to the handle
 * contract; backend-specific crash simulation stays in each backend's spec.
 * @module @deepseek-ai/dsh-session-persistence/tests/trash-contract
 */

import { describe, expect, it } from 'vitest'
import {
  SessionAlreadyOwnedError,
  SessionPersistenceNotFoundError,
} from '../src/index.ts'
import type { SessionPersistence } from '../src/index.ts'
import { meta, oneTurnLog, type ContractBackend } from './contract.ts'

async function stored(persistence: SessionPersistence, id: string, cwd = '/work'): Promise<ReturnType<typeof meta>> {
  const header = meta(id, cwd)
  const handle = await persistence.create(header)
  await handle.append(oneTurnLog())
  await handle.close()
  return header
}

/**
 * Run the backend-agnostic trash suite.
 * @param name - suite label.
 * @param make - factory producing one fresh {@link ContractBackend} per test.
 */
export function runTrashContract(name: string, make: () => Promise<ContractBackend>): void {
  describe(`SessionPersistence trash contract: ${name}`, () => {
    it('hides a trashed Session from stat, list, and open, and restores it unchanged', async () => {
      const { persistence, dispose } = await make()
      try {
        const header = await stored(persistence, 'trash-round-trip')
        const kept = await stored(persistence, 'trash-kept')
        const entry = await persistence.trash(header.id, { trashedAt: 5000 })
        expect(entry).toMatchObject({ id: header.id, trashedAt: 5000, purging: false })
        expect(entry.header?.id).toBe(header.id)
        expect(await persistence.stat(header.id)).toBeUndefined()
        expect((await persistence.list()).map(snapshot => snapshot.header.id)).toEqual([kept.id])
        await expect(persistence.open(header.id, 'read')).rejects.toBeInstanceOf(SessionPersistenceNotFoundError)
        await expect(persistence.open(header.id, 'write')).rejects.toBeInstanceOf(SessionPersistenceNotFoundError)
        await expect(persistence.trash(header.id, { trashedAt: 6000 })).rejects.toBeInstanceOf(SessionPersistenceNotFoundError)
        expect((await persistence.listTrash()).map(item => [item.id, item.trashedAt, item.purging]))
          .toEqual([[header.id, 5000, false]])

        await persistence.restore(header.id)
        expect(await persistence.listTrash()).toEqual([])
        expect((await persistence.stat(header.id))?.header.id).toBe(header.id)
        await using reader = await persistence.open(header.id, 'read')
        expect((await reader.read()).events).toEqual(oneTurnLog())
      } finally {
        await dispose()
      }
    })

    it('refuses to trash a Session while a write handle is active', async () => {
      const { persistence, dispose } = await make()
      try {
        const header = await stored(persistence, 'trash-owned')
        const writer = await persistence.open(header.id, 'write')
        await expect(persistence.trash(header.id, { trashedAt: 1 })).rejects.toBeInstanceOf(SessionAlreadyOwnedError)
        expect((await persistence.stat(header.id))?.header.id).toBe(header.id)
        await writer.close()
      } finally {
        await dispose()
      }
    })

    it('purges a trashed Session so neither the trash nor the stored set holds it', async () => {
      const { persistence, dispose } = await make()
      try {
        const header = await stored(persistence, 'trash-purge')
        await expect(persistence.purge(header.id)).rejects.toBeInstanceOf(SessionPersistenceNotFoundError)
        await persistence.trash(header.id, { trashedAt: 1 })
        await persistence.purge(header.id)
        expect(await persistence.listTrash()).toEqual([])
        expect(await persistence.stat(header.id)).toBeUndefined()
        await expect(persistence.restore(header.id)).rejects.toBeInstanceOf(SessionPersistenceNotFoundError)
        await expect(persistence.purge(header.id)).rejects.toBeInstanceOf(SessionPersistenceNotFoundError)
      } finally {
        await dispose()
      }
    })

    it('keeps the trash visible to a reopened instance over the same storage', async ({ skip }) => {
      const backend = await make()
      try {
        if (backend.reopen === undefined) skip()
        const header = await stored(backend.persistence, 'trash-reopen')
        await backend.persistence.trash(header.id, { trashedAt: 42 })
        const other = await (backend.reopen as NonNullable<ContractBackend['reopen']>)()
        try {
          expect(await other.persistence.stat(header.id)).toBeUndefined()
          expect((await other.persistence.listTrash()).map(item => item.id)).toEqual([header.id])
          await other.persistence.restore(header.id)
        } finally {
          await other.dispose()
        }
        expect((await backend.persistence.stat(header.id))?.header.id).toBe(header.id)
      } finally {
        await backend.dispose()
      }
    })
  })
}
