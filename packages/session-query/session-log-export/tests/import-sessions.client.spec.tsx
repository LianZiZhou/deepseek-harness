// @vitest-environment jsdom
import { allowAllAccess, contextMenuHook, makeTranslate, responsiveHooks, themeHooks } from '@deepseek-ai/dsh-client-test-runtime'
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { EnvironmentId, WorkspaceId, WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { GlobalStandardProps, PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { WorkspacePickerInput } from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionLogImportOutcome } from '../src/client/import-request.ts'
import { importSessionArchive } from '../src/client/import-request.ts'
import { ImportSessionsRow } from '../src/client/ImportSessions.tsx'
import type { ImportSessionsRowProps } from '../src/client/ImportSessions.tsx'
import { en } from '../src/client/locales.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const unused = (): never => { throw new Error('the import row reads no other Session hooks') }
const W1 = 'w1' as WorkspaceId
const W2 = 'w2' as WorkspaceId
const CURRENT = 'current' as SessionId

function hook<T>(snapshot: T) {
  return function select<S>(selector: (state: T) => S): S { return selector(snapshot) }
}

const view = (id: WorkspaceId, title: string, sessionIds: SessionId[]) => ({
  workspaceId: id, defaultEnvironmentId: `env-${id}` as EnvironmentId, title, path: `/home/a/${title}`, sessionIds,
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
})
const workspaces: WorkspaceSnapshot = {
  items: [view(W1, 'project-one', [CURRENT]), view(W2, 'project-two', [])],
  archivedSessionIds: [], pinnedSessionIds: [],
  deletingSessionIds: [], capabilities: { sessionDelete: false }, state: 'idle', phase: 'ready', error: null,
}
const sessions = (current: boolean): SessionListState => ({
  ids: [CURRENT], phase: 'ready', projectionsBySession: {},
  byId: { [CURRENT]: { id: CURRENT, displayTitle: 'current', running: false, blank: false, updatedAt: 1, retainedBy: current ? { mainView: 1 } : {} } },
})

type ImportArchive = ImportSessionsRowProps['importArchive']
const stored = (missingAttachments = 0): SessionLogImportOutcome =>
  ({ ok: true, result: { sessionId: 'new', subagentCount: 0, missingAttachments } })
const zip = (name: string, lastModified = 1) => new File([new Uint8Array(2048)], name, { type: 'application/zip', lastModified })

function bench(options: { importArchive?: ImportArchive; allowed?: boolean; current?: boolean } = {}) {
  let picker: WorkspacePickerInput | undefined
  const renderFactorySlot: PropsRenderFactories['renderFactorySlot'] = (_name, input) => {
    picker = input as WorkspacePickerInput
    return null
  }
  const standard: GlobalStandardProps = {
    useSessions: hook(sessions(options.current ?? false)),
    useSessionStatus: unused, useSessionRetainInfo: unused, usePanelInfo: unused, useResource: unused,
    useContextMenu: contextMenuHook(), ...responsiveHooks(), ...themeHooks(), useWorkspaces: hook(workspaces),
    ...allowAllAccess, useRemoteAccess: () => options.allowed ?? true,
  }
  const importArchive = vi.fn<ImportArchive>(options.importArchive ?? (() => Promise.resolve(stored())))
  const refreshSessions = vi.fn()
  const page = render(<ImportSessionsRow
    {...standard} importArchive={importArchive} refreshSessions={refreshSessions} renderFactorySlot={renderFactorySlot}
    t={makeTranslate(en, {})}
  />)
  const open = () => {
    fireEvent.click(page.getByRole('button', { name: 'Import' }))
    return within(page.getByRole('dialog', { name: 'Import sessions' }))
  }
  const choose = (...files: File[]) => {
    fireEvent.change(page.getByLabelText('Session ZIP files', { selector: 'input' }), { target: { files } })
  }
  return { page, open, choose, importArchive, refreshSessions, pick: (id: WorkspaceId) => { act(() => { picker!.onPick(id) }) } }
}

describe('session import dialog', () => {
  it('is absent for a Peer that is not the owner', () => {
    expect(bench({ allowed: false }).page.container.textContent).toBe('')
  })

  it('requires both files and a Workspace, and suggests the open conversation\'s Workspace', () => {
    const b = bench()
    const dialog = b.open()
    const submit = () => dialog.getByRole<HTMLButtonElement>('button', { name: 'Import' })
    expect(submit().disabled).toBe(true)
    b.choose(zip('a.zip'))
    expect(submit().disabled).toBe(true)
    b.pick(W2)
    expect(submit().disabled).toBe(false)
    fireEvent.click(dialog.getByRole('button', { name: 'Remove a.zip' }))
    expect(submit().disabled).toBe(true)
    cleanup()
    expect(bench({ current: true }).open().getByRole('button', { name: /Import into/u }).textContent).toBe('project-one')
  })

  it('adds files by selection and drop, lists a repeated file once, and ignores other types', () => {
    const b = bench()
    const dialog = b.open()
    b.choose(zip('a.zip'), zip('b.zip'))
    fireEvent.drop(dialog.getByRole('button', { name: /Drop ZIP files/u }), {
      dataTransfer: { types: ['Files'], files: [zip('a.zip'), zip('C.ZIP'), new File(['x'], 'notes.txt')] },
    })
    expect(dialog.getAllByRole('listitem').map(item => item.querySelector('[title]')?.textContent)).toEqual(['a.zip', 'b.zip', 'C.ZIP'])
    expect(dialog.getByRole('alert').textContent).toBe('Only ZIP files can be imported. Other files were ignored.')
  })

  it('imports files one after another, continues past a failure, and reports each outcome', async () => {
    const pending: Array<(outcome: SessionLogImportOutcome) => void> = []
    const b = bench({ importArchive: () => new Promise((resolve) => { pending.push(resolve) }) })
    const dialog = b.open()
    b.choose(zip('a.zip'), zip('b.zip'), zip('c.zip'))
    b.pick(W2)
    fireEvent.click(dialog.getByRole('button', { name: 'Import' }))
    expect(b.importArchive).toHaveBeenCalledTimes(1)
    expect(dialog.getByRole('status').textContent).toBe('Importing file 1 of 3')
    await act(async () => { pending[0]!(stored(2)) })
    expect(dialog.getByRole('status').textContent).toBe('Importing file 2 of 3')
    await act(async () => { pending[1]!({ ok: false, reason: 'not-session-export' }) })
    await act(async () => { pending[2]!(stored()) })
    expect(b.importArchive.mock.calls.map(([file, workspace]) => [file.name, workspace])).toEqual([['a.zip', W2], ['b.zip', W2], ['c.zip', W2]])
    const summary = dialog.getByRole('status').textContent
    expect(summary).toContain('Imported 2 of 3 files into “project-two”.')
    expect(summary).toContain('Attachments missing or not saved: 2.')
    expect(dialog.getByRole('listitem').textContent).toBe('b.zipThis is not a session exported with /export.')
    expect(b.refreshSessions).toHaveBeenCalledOnce()
    fireEvent.click(dialog.getByRole('button', { name: 'Done' }))
    expect(b.page.queryByRole('dialog')).toBeNull()
  })

  it('cancels the running file, starts no further one, and still reloads the Session list', async () => {
    const b = bench({
      importArchive: (_file, _workspace, signal) => new Promise((resolve) => {
        signal.addEventListener('abort', () => { resolve({ ok: false, reason: 'request-failed' }) })
      }),
    })
    const dialog = b.open()
    b.choose(zip('a.zip'), zip('b.zip'))
    b.pick(W1)
    fireEvent.click(dialog.getByRole('button', { name: 'Import' }))
    await act(async () => { fireEvent.click(dialog.getByRole('button', { name: 'Cancel' })) })
    expect(b.page.queryByRole('dialog')).toBeNull()
    expect(b.importArchive).toHaveBeenCalledOnce()
    expect(b.refreshSessions).toHaveBeenCalledOnce()
  })
})

describe('session import request', () => {
  const send = (answer: () => Promise<Response>) => {
    const fetcher = vi.fn((_url: string, _init: RequestInit) => answer())
    vi.stubGlobal('fetch', fetcher)
    return { fetcher, outcome: importSessionArchive(zip('a.zip'), 'w 1', new AbortController().signal) }
  }

  it('posts the ZIP to the page\'s Host and returns its answer', async () => {
    const value = { sessionId: 's', subagentCount: 1, missingAttachments: 0 }
    const { fetcher, outcome } = send(async () => Response.json({ ok: true, value }))
    expect(await outcome).toEqual({ ok: true, result: value })
    const [url, init] = fetcher.mock.calls[0]!
    expect(url).toBe(new URL('api/session.import?workspaceId=w+1', document.baseURI).href)
    expect(init).toMatchObject({ method: 'POST', headers: { 'content-type': 'application/zip' } })
  })

  it.each([
    ['a Host failure', async () => Response.json({ ok: false, error: { reason: 'busy', message: '' } }), 'busy'],
    ['an unknown reason', async () => Response.json({ ok: false, error: { reason: 'future', message: '' } }), 'request-failed'],
    ['an error status', async () => new Response('', { status: 500 }), 'request-failed'],
    ['a body that is not JSON', async () => new Response('<html>'), 'request-failed'],
    ['a lost connection', () => Promise.reject(new TypeError('offline')), 'request-failed'],
  ] as const)('reports %s', async (_name, answer, reason) => {
    expect(await send(answer).outcome).toEqual({ ok: false, reason })
  })

  it('uses the shell\'s transport when one is installed', async () => {
    const carrier = vi.fn(async () => Response.json({ ok: false, error: { reason: 'busy', message: '' } }))
    vi.stubGlobal('__DSH_TRANSPORT__', { fetch: carrier })
    const { fetcher, outcome } = send(async () => new Response(''))
    expect(await outcome).toEqual({ ok: false, reason: 'busy' })
    expect(fetcher).not.toHaveBeenCalled()
  })
})
