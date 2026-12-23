import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { DesktopUpdateJournal, desktopUpdateJournalState } from '../src/update-journal.ts'

describe('desktop qualification update journal', () => {
  it('keeps both versions in separate files in the shared evidence directory', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-update-journal-'))
    try {
      const old = new DesktopUpdateJournal(directory, '1.0.0-nightly.1')
      old.action('download-requested')
      old.state({ phase: 'downloading', version: '1.0.0-nightly.2', percent: 42.1 }, 'core')
      old.state({ phase: 'downloading', version: '1.0.0-nightly.2', percent: 42.9 }, 'core')
      old.state({ phase: 'error', version: '1.0.0-nightly.2', failedOperation: 'download', message: 'ETIMEDOUT private-data' }, 'core')
      old.action('download-requested', 'core')
      old.state({ phase: 'ready', version: '1.0.0-nightly.2' }, 'core')
      old.action('install-confirmed', 'core')
      old.action('quit-requested')
      const next = new DesktopUpdateJournal(directory, '1.0.0-nightly.2')
      next.action('workspace-ready')
      const first = (await readFile(old.path, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)
      const second = (await readFile(next.path, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)
      expect(first.map(row => row.sequence)).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
      expect(first[1]).not.toHaveProperty('kind')
      expect(first[3]).toMatchObject({ kind: 'core', failedOperation: 'download', errorCode: 'ETIMEDOUT' })
      expect(first[6]).toMatchObject({ event: 'install-confirmed', kind: 'core' })
      expect(second).toMatchObject([{ event: 'started', version: '1.0.0-nightly.2' }, { event: 'workspace-ready' }])
      expect(JSON.stringify(first)).not.toContain('private-data')
      expect(next.path).not.toBe(old.path)
    } finally { await rm(directory, { recursive: true, force: true }) }
  })

  it('records interleaved progress of both kinds and suppresses duplicates of each kind', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-update-journal-kinds-'))
    try {
      const journal = new DesktopUpdateJournal(directory, '1.0.0')
      for (const percent of [10, 10.5, 11]) {
        journal.state({ phase: 'downloading', version: '1.0.1', percent }, 'runtime')
        journal.state({ phase: 'downloading', version: '1.1.0', percent: 10 }, 'core')
      }
      const rows = (await readFile(journal.path, 'utf8')).trim().split('\n').slice(1).map(line => JSON.parse(line) as Record<string, unknown>)
      expect(rows.map(({ kind, targetVersion, percent }) => [kind, targetVersion, percent])).toEqual([
        ['runtime', '1.0.1', 10], ['core', '1.1.0', 10], ['runtime', '1.0.1', 11],
      ])
    } finally { await rm(directory, { recursive: true, force: true }) }
  })

  it('drops detailed errors and unexpected fields instead of trying to redact arbitrary text', () => {
    const state = { phase: 'error' as const, failedOperation: 'download' as const, version: '1.2.3',
      message: 'https://user:password@example.test/file?token=secret', technicalDetails: 'password', extra: 'secret' }
    expect(desktopUpdateJournalState(state, 'core')).toEqual({ kind: 'core', phase: 'error', targetVersion: '1.2.3',
      failedOperation: 'download', errorCode: 'UNCLASSIFIED' })
    expect(desktopUpdateJournalState({ phase: 'idle' }, 'runtime')).toEqual({ kind: 'runtime', phase: 'idle' })
    expect(desktopUpdateJournalState({ phase: 'downloading' }, 'core')).toEqual({ kind: 'core', phase: 'downloading' })
    expect(desktopUpdateJournalState({ phase: 'error' }, 'core')).toEqual({ kind: 'core', phase: 'error', errorCode: 'UNCLASSIFIED' })
    expect(desktopUpdateJournalState({ phase: 'verifying', version: '1.2.3', percent: 100 }, 'core'))
      .toEqual({ kind: 'core', phase: 'verifying', targetVersion: '1.2.3' })
  })

  it('refuses relative evidence paths and reports storage failure', async () => {
    expect(() => new DesktopUpdateJournal('relative-logs', '1.0.0')).toThrow('must be absolute')
    const directory = await mkdtemp(join(tmpdir(), 'dsh-update-journal-failure-'))
    try {
      const journal = new DesktopUpdateJournal(directory, '1.0.0')
      await rm(journal.path)
      await rm(directory, { recursive: true, force: true })
      expect(() => { journal.action('download-requested') }).toThrow()
    } finally { await rm(directory, { recursive: true, force: true }) }
  })
})
