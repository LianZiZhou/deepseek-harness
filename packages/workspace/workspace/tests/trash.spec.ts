import { brandString } from '@deepseek-ai/dsh-brand'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { SESSION_FORMAT_VERSION, type SessionHeader, type SessionId } from '@deepseek-ai/dsh-session'
import {
  SessionAlreadyExistsError, SessionAlreadyOwnedError, SessionPersistenceNotFoundError, SessionPurgeInProgressError,
  type SessionPersistenceRevision, type SessionPersistenceSnapshot, type SessionTrashEntry,
} from '@deepseek-ai/dsh-session-persistence'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import WorkspaceRegistry, {
  WorkspaceSessionsActiveError, WorkspaceSessionsTrashError, WorkspaceUnknownSessionError,
} from '../src/index.ts'
import type { Config, SessionActivity } from '../src/index.ts'

const id = (value: string): SessionId => brandString<SessionId>(value)
const header = (value: string, cwd: string, extra: Partial<SessionHeader> = {}): SessionHeader => ({
  version: SESSION_FORMAT_VERSION, id: id(value), createdAt: 0, isSeeded: false, cwd, ...extra,
})

/** Header-only persistence with the trash operations, holding Sessions in memory. */
class MemoryTrash {
  readonly stored = new Map<SessionId, SessionHeader>()
  readonly trash = new Map<SessionId, SessionTrashEntry>()
  readonly held = new Set<SessionId>()
  readonly purged: SessionId[] = []

  list = vi.fn(async (): Promise<SessionPersistenceSnapshot[]> => [...this.stored.values()]
    .map(meta => ({ header: meta, revision: brandString<SessionPersistenceRevision>(`rev-${meta.id}`) })))

  stat = vi.fn(async (sessionId: SessionId) => {
    const meta = this.stored.get(sessionId)
    return meta === undefined ? undefined : { header: meta, revision: brandString<SessionPersistenceRevision>('rev') }
  })

  trashSession = async (sessionId: SessionId, options: { trashedAt: number }): Promise<SessionTrashEntry> => {
    if (this.held.has(sessionId)) throw new SessionAlreadyOwnedError(sessionId)
    const meta = this.stored.get(sessionId)
    if (meta === undefined) throw new SessionPersistenceNotFoundError(sessionId)
    this.stored.delete(sessionId)
    const entry = { id: sessionId, header: meta, trashedAt: options.trashedAt, purging: false }
    this.trash.set(sessionId, entry)
    return entry
  }

  restore = async (sessionId: SessionId): Promise<void> => {
    const entry = this.trash.get(sessionId)
    if (entry === undefined) throw new SessionPersistenceNotFoundError(sessionId)
    if (entry.purging) throw new SessionPurgeInProgressError(sessionId)
    if (this.stored.has(sessionId)) throw new SessionAlreadyExistsError(sessionId)
    this.trash.delete(sessionId)
    this.stored.set(sessionId, entry.header as SessionHeader)
  }

  listTrash = vi.fn(async (): Promise<SessionTrashEntry[]> => [...this.trash.values()])

  purge = async (sessionId: SessionId): Promise<void> => {
    if (!this.trash.delete(sessionId)) throw new SessionPersistenceNotFoundError(sessionId)
    this.purged.push(sessionId)
  }

  service() {
    return {
      list: this.list, stat: this.stat, trash: this.trashSession, restore: this.restore, listTrash: this.listTrash, purge: this.purge,
    }
  }
}

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function harness(config?: Config) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'dsh-workspace-trash-')))
  roots.push(dir)
  const ctx = new Context()
  await ctx.use(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  const persistence = new MemoryTrash()
  for (const meta of [
    header('root', dir),
    header('child', dir, { parentSession: id('root'), origin: 'subagent', delegationDepth: 1 }),
    header('grandchild', dir, { parentSession: id('child'), origin: 'subagent', delegationDepth: 2 }),
    header('fork', dir, { parentSession: id('root'), isSeeded: true }),
    header('other', dir),
  ]) persistence.stored.set(meta.id, meta)
  ctx.provide('sessionPersistence', persistence.service() as never)
  const fiber = ctx.use(WorkspaceRegistry, { trashSweepIntervalMs: 3_600_000, ...config })
  await fiber
  onTestFinished(() => fiber.dispose())
  const registry = ctx.workspaceRegistry
  const workspace = await registry.create(dir)
  for (const sessionId of ['other', 'fork', 'root']) await workspace.attachSession(id(sessionId))
  return { ctx, fiber, registry, workspace, persistence, dir }
}

describe('WorkspaceRegistry trash', () => {
  it('moves a Session with its subagent descendants, leaves forks, and drops its membership and pin', async () => {
    const { registry, workspace, persistence } = await harness()
    await registry.pinSession(id('root'))
    await registry.archiveSession(id('root'))
    const result = await registry.trashSessions([id('root'), id('root')])
    expect(result.failures).toEqual([])
    expect(result.trashed).toHaveLength(1)
    expect(result.trashed[0]).toMatchObject({ sessionId: 'root', descendantIds: ['child', 'grandchild'], purging: false })
    expect(result.trashed[0]?.purgeAt).toBe((result.trashed[0]?.trashedAt ?? 0) + 30 * 86_400_000)
    expect([...persistence.trash.keys()]).toEqual(['root', 'child', 'grandchild'])
    expect(persistence.stored.has(id('fork'))).toBe(true)
    expect(workspace.sessionIds).toEqual(['fork', 'other'])
    expect(registry.pinnedSessionIds).toEqual([])
    expect(registry.archivedSessionIds).toEqual(['root'])
    expect((await registry.listTrashedSessions()).map(entry => [entry.sessionId, entry.descendantIds]))
      .toEqual([['root', ['child', 'grandchild']]])
  })

  it('announces every moved Session before dropping its membership, and none that stayed', async () => {
    const { ctx, registry, workspace, persistence } = await harness()
    const announced: Array<[SessionId, boolean]> = []
    ctx.on('workspace/session-trashed', (sessionId) => { announced.push([sessionId, workspace.sessionIds.includes(id('root'))]) })
    ctx.on('workspace/session-trashed', () => { throw new Error('listener failed') })
    persistence.held.add(id('other'))
    await registry.trashSessions([id('root'), id('other'), id('missing')])
    expect(announced).toEqual([['root', true], ['child', true], ['grandchild', true]])
    expect(workspace.sessionIds).not.toContain('root')
  })

  it('refuses the whole request while any Session that would move has running work', async () => {
    const { ctx, registry, persistence } = await harness()
    const turn: SessionActivity[] = [{ kind: 'probe' }]
    ctx.on('workspace/session-activity', async ({ sessionId }, next) =>
      sessionId === id('grandchild') ? [...turn, ...await next()] : next())
    const error = await registry.trashSessions([id('other'), id('root')]).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(WorkspaceSessionsActiveError)
    expect((error as WorkspaceSessionsActiveError).sessions).toEqual([{ sessionId: 'grandchild', activity: turn }])
    expect(persistence.trash.size).toBe(0)
  })

  it('refuses a replacement task in a descendant before stopping the root', async () => {
    const { ctx, registry, persistence } = await harness()
    const sessionId = id('grandchild')
    const activity: SessionActivity[] = [{ kind: 'probe', items: [{ id: 'new' }] }]
    ctx.on('workspace/session-activity', async (request, next) =>
      request.sessionId === sessionId ? [...activity, ...await next()] : next())
    const stops: string[] = []
    ctx.on('workspace/session-stop', (request) => { stops.push(...request.sessionIds) })
    await expect(registry.trashSessions([id('root')], {
      confirmedActivity: [{ sessionId, activity: [{ kind: 'probe', items: [{ id: 'old' }] }] }],
    })).rejects.toMatchObject({ sessions: [{ sessionId, activity }] })
    expect(stops).toEqual([])
    expect(persistence.trash.size).toBe(0)
    await registry.trashSessions([id('root')], { confirmedActivity: [{ sessionId, activity }] })
    expect(stops).toEqual(['root'])
  })

  it('stops and releases running Sessions before moving them when asked to', async () => {
    const { ctx, registry, persistence } = await harness()
    const order: string[] = []
    ctx.on('workspace/session-activity', async (_request, next) => [{ kind: 'probe' }, ...await next()])
    ctx.on('workspace/session-stop', ({ sessionIds }) => { order.push(...sessionIds.map(sessionId => `stop ${sessionId}`)) })
    ctx.on('workspace/session-release', ({ sessionId }) => {
      order.push(`release ${sessionId}`)
      persistence.held.delete(sessionId)
    })
    persistence.held.add(id('root'))
    const result = await registry.trashSessions([id('root')], { stopActivity: true })
    expect(order).toEqual(['stop root', 'release root', 'release child', 'release grandchild'])
    expect(result.trashed.map(entry => entry.sessionId)).toEqual(['root'])
  })

  it('reports a Session still held after release and moves the others', async () => {
    const { registry, persistence } = await harness()
    persistence.held.add(id('other'))
    const result = await registry.trashSessions([id('other'), id('fork'), id('missing')])
    expect(result.trashed.map(entry => entry.sessionId)).toEqual(['fork'])
    expect(result.failures.map(failure => [failure.sessionId, failure.reason])).toEqual([['missing', 'not-found'], ['other', 'held']])
  })

  it('restores a Session with its descendants and accounts it to its Workspace again', async () => {
    const { registry, workspace, persistence } = await harness()
    await registry.trashSessions([id('root')])
    await registry.restoreSession(id('root'))
    expect(persistence.trash.size).toBe(0)
    expect(workspace.sessionIds).toEqual(['root', 'fork', 'other'])
    await expect(registry.restoreSession(id('root'))).rejects.toBeInstanceOf(SessionPersistenceNotFoundError)
  })

  it('purges a Session with its descendants and forgets its archive membership', async () => {
    const { registry, persistence } = await harness()
    await registry.archiveSession(id('root'))
    await registry.trashSessions([id('root')])
    await registry.purgeSession(id('root'))
    expect(persistence.purged).toEqual(['grandchild', 'child', 'root'])
    expect(registry.archivedSessionIds).toEqual([])
    await expect(registry.purgeSession(id('root'))).rejects.toBeInstanceOf(WorkspaceUnknownSessionError)
  })

  it('purges expired and interrupted entries and keeps the rest', async () => {
    const { registry, persistence } = await harness({ trashRetentionDays: 2 })
    // The startup sweep would finish the interrupted purge marked below; once it has
    // read the empty trash, the registry's operation queue orders every later call after it.
    await vi.waitFor(() => { expect(persistence.listTrash).toHaveBeenCalledOnce() })
    await registry.trashSessions([id('other'), id('fork')])
    const fork = persistence.trash.get(id('fork')) as SessionTrashEntry
    persistence.trash.set(id('fork'), { ...fork, purging: true })
    const trashedAt = (persistence.trash.get(id('other')) as SessionTrashEntry).trashedAt
    expect(await registry.purgeExpiredSessions(trashedAt + 2 * 86_400_000 - 1)).toEqual(['fork'])
    expect(await registry.purgeExpiredSessions(trashedAt + 2 * 86_400_000)).toEqual(['other'])
  })

  it('never purges by age when retention is zero', async () => {
    const { registry, persistence } = await harness({ trashRetentionDays: 0 })
    const result = await registry.trashSessions([id('other')])
    expect(result.trashed[0]?.purgeAt).toBeUndefined()
    expect(await registry.purgeExpiredSessions(Number.MAX_SAFE_INTEGER)).toEqual([])
    expect(persistence.trash.size).toBe(1)
  })

  it('sweeps at startup and stops sweeping when the registry unloads', async () => {
    const { fiber, persistence } = await harness({ trashSweepIntervalMs: 1000 })
    await vi.waitFor(() => { expect(persistence.listTrash).toHaveBeenCalled() })
    await fiber.dispose()
    const calls = persistence.listTrash.mock.calls.length
    await sleep(1100)
    expect(persistence.listTrash.mock.calls.length).toBe(calls)
  })

  it('deletes a Workspace with its Sessions, or keeps it when one of them stays', async () => {
    const kept = await harness()
    kept.persistence.held.add(id('fork'))
    const error = await kept.registry.delete(kept.workspace.id, { deleteSessions: true }).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(WorkspaceSessionsTrashError)
    expect(kept.registry.get(kept.workspace.id)).toBeDefined()
    expect([...kept.persistence.trash.keys()].toSorted()).toEqual(['child', 'grandchild', 'other', 'root'])

    const removed = await harness()
    expect(await removed.registry.delete(removed.workspace.id, { deleteSessions: true })).toBe(true)
    expect(removed.registry.get(removed.workspace.id)).toBeUndefined()
    expect(removed.persistence.stored.size).toBe(0)
  })

  it('keeps every Session when a Workspace is deleted without deleteSessions', async () => {
    const { registry, workspace, persistence } = await harness()
    expect(await registry.delete(workspace.id)).toBe(true)
    expect(persistence.trash.size).toBe(0)
  })
})

declare module '@deepseek-ai/dsh-workspace/types' {
  interface SessionActivityKindMap {
    probe: true
  }
}
