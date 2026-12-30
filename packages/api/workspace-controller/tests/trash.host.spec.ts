import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { SessionAlreadyExistsError, SessionPurgeInProgressError } from '@deepseek-ai/dsh-session-persistence'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import {
  WorkspaceArchiveActiveSessionsError, WorkspaceSessionsActiveError, WorkspaceSessionsTrashError, WorkspaceUnknownSessionError,
} from '@deepseek-ai/dsh-workspace'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { WorkspaceCommands } from '../src/commands.ts'

const sessionId = (value: string): SessionId => brandString<SessionId>(value)

function commands(registry: Record<string, unknown>, services: Record<string, unknown> = {}): WorkspaceCommands {
  return new WorkspaceCommands({ workspaceRegistry: registry, get: (name: string) => services[name] } as never as Context)
}

async function remoteCode(promise: Promise<unknown>): Promise<string> {
  const failure = remoteErrorOf(await promise.then(() => undefined, (rejection: unknown) => rejection))
  if (failure === undefined) throw new Error('expected a RemoteError')
  return failure.code
}

describe('Workspace controller trash commands', () => {
  it('trashes only the Sessions the caller may address and reports the rest as not found', async () => {
    const trashSessions = vi.fn((ids: readonly SessionId[]) => Promise.resolve({ trashed: [...ids], failures: [] }))
    const result = await commands({ trashSessions }).trashSessions(
      { sessionIds: [sessionId('mine'), sessionId('hidden')], stopActivity: true },
      id => id === sessionId('mine'),
    )
    expect(trashSessions).toHaveBeenCalledWith([sessionId('mine')], { stopActivity: true })
    expect(result.trashed).toEqual([sessionId('mine')])
    expect(result.failures).toEqual([expect.objectContaining({ sessionId: sessionId('hidden'), reason: 'not-found' })])
  })

  it('passes the confirmed activity list without granting blanket stop permission', async () => {
    const sessionIds = [sessionId('a')]
    const confirmedActivity = [{ sessionId: sessionId('a'), activity: [] }]
    const trashSessions = vi.fn(() => Promise.resolve({ trashed: [], failures: [] }))
    const archiveSessions = vi.fn(() => Promise.resolve(sessionIds))
    const host = commands({ trashSessions, archiveSessions, archivedSessionIds: [] })
    await host.trashSessions({ sessionIds, confirmedActivity }, () => true)
    await host.archiveSessions({ sessionIds, confirmedActivity })
    expect(trashSessions).toHaveBeenCalledWith(sessionIds, { confirmedActivity })
    expect(archiveSessions).toHaveBeenCalledWith(sessionIds, { confirmedActivity })
  })

  it('reports running work as session-trash/active', async () => {
    const trashSessions = vi.fn(() => Promise.reject(new WorkspaceSessionsActiveError([])))
    await expect(remoteCode(commands({ trashSessions }).trashSessions({ sessionIds: [sessionId('a')] }, () => true)))
      .resolves.toBe('session-trash/active')
  })

  it('passes deleteSessions to Workspace deletion and reports Sessions that stayed', async () => {
    const workspaceId = brandString<WorkspaceId>('w')
    const remove = vi.fn(() => Promise.reject(new WorkspaceSessionsTrashError(workspaceId, [])))
    await expect(remoteCode(commands({ delete: remove }).delete({ workspaceId, deleteSessions: true })))
      .resolves.toBe('session-trash/incomplete')
    expect(remove).toHaveBeenCalledWith(workspaceId, { deleteSessions: true })
  })

  it('keeps Sessions on a plain Workspace deletion', async () => {
    const remove = vi.fn(() => Promise.resolve(true))
    await expect(commands({ delete: remove }).delete({ workspaceId: brandString<WorkspaceId>('w') }))
      .resolves.toEqual({ deleted: true })
    expect(remove).toHaveBeenCalledWith('w', {})
  })

  it('lists only the trashed Sessions the caller may see', async () => {
    const listTrashedSessions = vi.fn(() => Promise.resolve([
      { sessionId: sessionId('mine'), trashedAt: 1, purging: false, descendantIds: [] },
      { sessionId: sessionId('hidden'), trashedAt: 1, purging: false, descendantIds: [] },
    ]))
    const value = await commands({ listTrashedSessions, trashRetentionDays: 30 }).listTrash(id => id === sessionId('mine'))
    expect(value.retentionDays).toBe(30)
    expect(value.items.map(item => item.sessionId)).toEqual([sessionId('mine')])
  })

  it('adds the cached title to trashed Sessions that have one', async () => {
    const header = { version: 1, id: sessionId('titled'), createdAt: 1, isSeeded: false }
    const listTrashedSessions = vi.fn(() => Promise.resolve([
      { sessionId: sessionId('titled'), header, trashedAt: 1, purging: false, descendantIds: [] },
      { sessionId: sessionId('untitled'), header: { ...header, id: sessionId('untitled') }, trashedAt: 1, purging: false, descendantIds: [] },
      { sessionId: sessionId('interrupted'), trashedAt: 1, purging: true, descendantIds: [] },
    ]))
    const getProjectionsFromCache = vi.fn((cached: { id: SessionId }) =>
      cached.id === sessionId('titled') ? { values: { title: 'Release notes' } } : { values: { title: null } })
    const value = await commands({ listTrashedSessions }, { sessionProjections: { getProjectionsFromCache } }).listTrash(() => true)
    expect(value.items.map(item => [item.sessionId, item.title])).toEqual([
      ['titled', 'Release notes'], ['untitled', undefined], ['interrupted', undefined],
    ])
    expect(getProjectionsFromCache).toHaveBeenCalledWith(header, ['title'], { acceptLowerFormatVersion: true })
  })

  it('archives selected Sessions and reports running work as session-archive/active', async () => {
    const archiveSessions = vi.fn(() => Promise.resolve([sessionId('a')]))
    await expect(commands({ archiveSessions, archivedSessionIds: [sessionId('old'), sessionId('a')] })
      .archiveSessions({ sessionIds: [sessionId('a')], stopActivity: true }))
      .resolves.toEqual({ archivedSessionIds: ['old', 'a'], newlyArchivedSessionIds: ['a'] })
    expect(archiveSessions).toHaveBeenCalledWith([sessionId('a')], { stopActivity: true })
    const active = vi.fn(() => Promise.reject(new WorkspaceArchiveActiveSessionsError([])))
    await expect(remoteCode(commands({ archiveSessions: active }).archiveSessions({ sessionIds: [sessionId('a')] })))
      .resolves.toBe('session-archive/active')
    const unknown = vi.fn(() => Promise.reject(new WorkspaceUnknownSessionError(sessionId('gone'), 'archive')))
    await expect(remoteCode(commands({ archiveSessions: unknown }).archiveSessions({ sessionIds: [sessionId('gone')] })))
      .resolves.toBe('session/not-found')
  })

  it('maps restore conflicts and unfinished purges to stable codes', async () => {
    const id = sessionId('a')
    const conflict = vi.fn(() => Promise.reject(new SessionAlreadyExistsError(id)))
    await expect(remoteCode(commands({ restoreSession: conflict }).restoreSession({ sessionId: id })))
      .resolves.toBe('session-trash/conflict')
    const purging = vi.fn(() => Promise.reject(new SessionPurgeInProgressError(id)))
    await expect(remoteCode(commands({ restoreSession: purging }).restoreSession({ sessionId: id })))
      .resolves.toBe('session-trash/purging')
  })

  it('reports a purge of an unknown Session as session/not-found', async () => {
    const id = sessionId('a')
    const purgeSession = vi.fn(() => Promise.reject(new WorkspaceUnknownSessionError(id, 'purge')))
    await expect(remoteCode(commands({ purgeSession }).purgeSession({ sessionId: id })))
      .resolves.toBe('session/not-found')
    await expect(commands({ purgeSession: () => Promise.resolve() }).purgeSession({ sessionId: id }))
      .resolves.toEqual({ purged: true })
  })
})
