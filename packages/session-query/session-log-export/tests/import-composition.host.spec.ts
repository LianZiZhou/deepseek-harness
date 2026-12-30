/** The import route composes with real persistence, projection cache, and Workspace services through the Loader. */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import * as AgentRegistry from '@deepseek-ai/dsh-agent'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import type { SessionId } from '@deepseek-ai/dsh-session'
import * as SessionDataPersisted from '@deepseek-ai/dsh-session-data-persisted'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import * as SessionProjection from '@deepseek-ai/dsh-session-projection'
import * as SessionProjectionCache from '@deepseek-ai/dsh-session-projection-cache'
import * as SessionStore from '@deepseek-ai/dsh-session-store'
import * as SessionTitle from '@deepseek-ai/dsh-session-title'
import * as Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import * as Workspace from '@deepseek-ai/dsh-workspace'
import { TestSessionQueryEngine } from '../../session-query/tests/test-service.ts'
import type { SessionLogImportResponse } from '../src/import-types.ts'
import * as SessionLogExport from '../src/index.ts'
import { archive, BASE, CHILD, log, ROOT, turn, userMessage } from './import-fixture.ts'
import { SESSION_LOG_IMPORT_PATH } from '../src/routes.ts'
import type { TestEvent } from './import-fixture.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const digest = (character: string) => AttachmentId(`sha256:${character.repeat(64)}`)

async function boot() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-session-log-import-')))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const workspacePath = join(root, 'project')
  await mkdir(workspacePath)
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [
    "- name: '@deepseek-ai/dsh-session-store'",
    "- name: '@deepseek-ai/dsh-session-persistence-jsonl'",
    '  config:',
    `    root: ${JSON.stringify(join(root, 'sessions'))}`,
    "- name: '@deepseek-ai/dsh-storage'",
    "- name: '@deepseek-ai/dsh-storage-json'",
    '  config:',
    `    root: ${JSON.stringify(join(root, 'storage'))}`,
    "- name: '@deepseek-ai/dsh-storage-domain'",
    '  config:',
    '    backend: json',
    "- name: '@deepseek-ai/dsh-workspace'",
    "- name: '@deepseek-ai/dsh-session-data-persisted'",
    "- name: '@deepseek-ai/dsh-agent'",
    "- name: '@deepseek-ai/dsh-session-projection'",
    "- name: '@deepseek-ai/dsh-session-title'",
    '  config:',
    '    fallbackMaxWords: 8',
    '    fallbackMaxBytes: 80',
    '    maxTitleBytes: 80',
    "- name: '@deepseek-ai/dsh-session-projection-cache'",
    '  config:',
    '    writeEveryEvents: 1',
    '    writeIntervalMs: 1000',
    "- name: 'test-session-query'",
    '- id: session-log-download',
    "  name: '@deepseek-ai/dsh-session-log-export'",
    '  config:',
    '    maxImportBytes: 65536',
    '    maxImportExpandedBytes: 262144',
    '',
  ].join('\n'))

  const ctx = new Context()
  cleanups.push(async () => { await ctx.fiber.dispose() })
  ctx.baseUrl = pathToFileURL(root).href + '/'
  const routes = new Map<string, ConnectionFetchRoute>()
  ctx.provide('connection', {
    fetch: {
      register: (route: ConnectionFetchRoute) => {
        routes.set(route.path, route)
        return () => { routes.delete(route.path); return Promise.resolve() }
      },
    },
  } as never)
  ctx.provide('commands', { register: () => () => {} } as never)
  const attachments = {
    saveImage: vi.fn(async () => ({ attachmentId: digest('b'), mediaType: 'image/png', bytes: 3, width: 1, height: 1 })),
    saveFile: vi.fn(async ({ name }: { name: string }) => ({ attachmentId: digest('c'), name, bytes: 5 })),
    readImage: async () => new Uint8Array([1, 2, 3]),
    readFile: async () => strToU8('notes'),
  }
  ctx.provide('attachments', attachments as never)
  ctx.provide('permissionPresets', { defaultPreset: 'ask-first', resolve: () => ({ sandbox: 'workspace-write', approval: 'ask' }) } as never)
  ctx.provide('agentPresets', { list: async () => [{ id: 'standard' }], resolve: async () => ({ id: 'standard' }) } as never)
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-session-store', SessionStore],
    ['@deepseek-ai/dsh-session-persistence-jsonl', JsonlPersistence],
    ['@deepseek-ai/dsh-storage', Storage],
    ['@deepseek-ai/dsh-storage-json', StorageJson],
    ['@deepseek-ai/dsh-storage-domain', StorageDomain],
    ['@deepseek-ai/dsh-workspace', Workspace],
    ['@deepseek-ai/dsh-session-data-persisted', SessionDataPersisted],
    ['@deepseek-ai/dsh-agent', AgentRegistry],
    ['@deepseek-ai/dsh-session-projection', SessionProjection],
    ['@deepseek-ai/dsh-session-title', SessionTitle],
    ['@deepseek-ai/dsh-session-projection-cache', SessionProjectionCache],
    ['test-session-query', { default: TestSessionQueryEngine }],
    ['@deepseek-ai/dsh-session-log-export', SessionLogExport],
  ])
  ctx.loader.internal = {
    version: 'v2',
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
  } as never
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()

  const workspace = await ctx.workspaceRegistry.create(workspacePath)
  const importRoute = () => {
    const route = routes.get(SESSION_LOG_IMPORT_PATH)
    if (route === undefined) throw new Error('import route is not registered')
    return route
  }
  const request = (body: Uint8Array, query = `?workspaceId=${workspace.id}`, type = 'application/zip', signal?: AbortSignal) =>
    importRoute().fetch(new Request(`http://127.0.0.1${SESSION_LOG_IMPORT_PATH}${query}`, {
      method: 'POST', body: new Uint8Array(body), headers: { 'content-type': type }, ...signal === undefined ? {} : { signal },
    }))
  const post = async (body: Uint8Array, query?: string): Promise<SessionLogImportResponse> =>
    await (await request(body, query)).json() as SessionLogImportResponse
  const imported = async (body: Uint8Array) => {
    const answer = await post(body)
    if (!answer.ok) throw new Error(JSON.stringify(answer))
    return answer.value
  }
  const read = async (id: string) => {
    const handle = await ctx.sessionPersistence.open(id as SessionId, 'read')
    try {
      return { header: handle.header, inheritedEventCount: handle.inheritedEventCount, events: (await handle.read()).events }
    } finally {
      await handle.close()
    }
  }
  const exported = async (id: string): Promise<Uint8Array> => {
    const response = await routes.get(SessionLogExport.SESSION_LOG_EXPORT_PATH)!.fetch(
      new Request(`http://127.0.0.1${SessionLogExport.SESSION_LOG_EXPORT_PATH}?sessionId=${id}&includeDescendants=true`))
    expect(response.status).toBe(200)
    return new Uint8Array(await response.arrayBuffer())
  }
  const plugin = [...ctx.loader.entries()].find(entry => entry.options.id === 'session-log-download')
  return { ctx, routes, workspace, workspacePath, attachments, importRoute, request, post, imported, read, exported, plugin }
}

const title: TestEvent = { type: 'session/title', data: { title: 'Bus routes', messageSeqs: [], source: { kind: 'user' } } }
const child = { id: CHILD, parentSession: ROOT, origin: 'subagent', delegationDepth: 1 }
const childCatalog: TestEvent = { type: 'subagent/catalog', data: { version: 0, childId: CHILD, childCreatedAt: BASE, mode: 'one-shot', label: 'probe' } }
const childDescriptor: TestEvent = { type: 'subagent/descriptor', data: { version: 3, mode: 'one-shot', provider: 'spawn', label: 'probe' } }

describe('session ZIP import', () => {
  it('stores the conversation and its subagent under new ids in the chosen Workspace, then exports them again', async () => {
    const { ctx, workspace, workspacePath, imported, read, exported } = await boot()
    const source = archive([...turn(1, `mentions ${ROOT}`), childCatalog, title], {
      [`subagents/${CHILD}/session.v4.jsonl`]: log(child, [childDescriptor, ...turn(1, 'delegated')]),
    })
    const first = await imported(source)
    expect(first).toMatchObject({ subagentCount: 1, missingAttachments: 0 })
    const { header, events } = await read(first.sessionId)
    expect(header).toMatchObject({ id: first.sessionId, cwd: workspacePath, createdAt: BASE })
    expect(header.id).not.toBe(ROOT)
    // Message text is not an identity.
    expect(JSON.stringify(events.find(event => event.type === 'user/message'))).toContain(`mentions ${ROOT}`)
    const catalog = events.find(event => event.type === 'subagent/catalog')!.data as { childId: string }
    expect(catalog.childId).not.toBe(CHILD)
    expect((await read(catalog.childId)).header).toMatchObject({ parentSession: first.sessionId, origin: 'subagent', delegationDepth: 1, cwd: workspacePath })
    expect(ctx.workspaceRegistry.get(workspace.id)?.sessionIds).toEqual([first.sessionId])
    // The Session list reads the title without opening the conversation.
    expect(ctx.sessions.get(first.sessionId as SessionId)).toBeUndefined()
    expect(ctx.sessionProjections.getProjectionsFromCache(header, ['title'])?.values).toEqual({ title: 'Bus routes' })

    const again = await exported(first.sessionId)
    expect(Object.keys(unzipSync(again))).toContain(`subagents/${catalog.childId}/session.v4.jsonl`)
    const second = await imported(again)
    expect(second).toMatchObject({ subagentCount: 1 })
    expect(second.sessionId).not.toBe(first.sessionId)
    expect(ctx.workspaceRegistry.get(workspace.id)?.sessionIds).toEqual([second.sessionId, first.sessionId])
  })

  it('replaces exported permissions, directory, preset, queued input, and delivery records', async () => {
    const { workspace, workspacePath, imported, read } = await boot()
    const { sessionId } = await imported(archive([
      { type: 'agent-preset/selected', data: { agentPreset: 'exporter-only' } },
      { type: 'permission/preset', data: { preset: 'danger-full-access' } },
      { type: 'sandbox/mode', data: { mode: 'danger-full-access' } },
      { type: 'approval/policy', data: { policy: 'never' } },
      ...turn(1, 'hello'),
      { type: 'session-log-deepseek/delivery-accepted', data: { sessionId: ROOT, sessionFormatVersion: 4, throughSeq: 3 } },
      { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [userMessage('claimed', 'q1'), userMessage('queued', 'q2')] } },
      { type: 'turn/start', data: { turn: 2 } },
      { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [] } },
    ]))
    const { events } = await read(sessionId)
    const closed = events.findIndex(event => event.type === 'turn/end' && event.data.turn === 2)
    expect(events[closed]).toMatchObject({ data: { reason: { kind: 'interrupted' } } })
    expect(events.slice(closed + 1).map(event => [event.type, event.data])).toEqual([
      ['agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [userMessage('claimed', 'q1')] }],
      ['agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 2, inserted: [], outcome: 'canceled' }],
      ['workspace-root/change', { cwd: workspacePath }],
      ['environment/change', { id: workspace.defaultEnvironmentId }],
      ['agent-preset/selected', { agentPreset: 'standard' }],
      ['permission/preset', { preset: 'ask-first' }],
      ['sandbox/mode', { mode: 'workspace-write' }],
      ['approval/policy', { policy: 'ask' }],
      ['session/end-seed', {}],
    ])
    expect(events.find(event => event.type === 'session-log-deepseek/delivery-accepted')?.data).toEqual({ sessionId: ROOT, throughSeq: 3 })
  })

  it('stores attachments, follows re-encoded images, and counts the ones it cannot store', async () => {
    const { attachments, imported, read } = await boot()
    const image = (id: string) => ({ type: 'image', attachment: { attachmentId: digest(id), mediaType: 'image/png', bytes: 3, width: 1, height: 1 } })
    const file = (id: string) => ({ type: 'file', attachment: { attachmentId: digest(id), name: 'notes.txt', bytes: 5 } })
    const events = turn(1, 'see these', [image('a'), image('d'), file('c'), file('e')])
    const result = await imported(archive(events, {
      [`media/${digest('a')}.png`]: new Uint8Array([1, 2, 3]),
      [`files/cc/${'c'.repeat(64)}/notes.txt`]: strToU8('notes'),
      [`files/ee/${'e'.repeat(64)}/notes.txt`]: strToU8('altered'),
    }))
    // The second image is absent, and the second file's bytes hash to another id.
    expect(result.missingAttachments).toBe(2)
    expect(attachments.saveImage).toHaveBeenCalledWith({ data: new Uint8Array([1, 2, 3]), mediaType: 'image/png' })
    const message = (await read(result.sessionId)).events.find(event => event.type === 'user/message')!
    expect(message.data.content.slice(1)).toEqual([image('b'), image('d'), file('c'), file('e')])
  })

  it('imports a fork as an independent conversation and migrates an older format', async () => {
    const { imported, read } = await boot()
    const inherited = turn(1, 'before the fork')
    const fork = await imported(archive([
      ...inherited, { type: 'session/end-seed', data: { inherited: true } }, ...turn(2, 'after'),
    ], {}, { isSeeded: true, parentSession: 'parent-elsewhere' }))
    const stored = await read(fork.sessionId)
    expect(stored.header).toMatchObject({ isSeeded: true })
    expect(stored.header).not.toHaveProperty('parentSession')
    expect(stored.inheritedEventCount).toBe(inherited.length)

    const old = await imported(zipSync({ 'session.v3.jsonl': log({ id: ROOT }, turn(1, 'released earlier').filter(event => event.type !== 'system/message'), 3) }))
    expect((await read(old.sessionId)).header.version).toBe(4)
  })

  it('names the reason a file is refused and stores nothing', async () => {
    const { ctx, workspace, post, request } = await boot()
    const refused = async (body: Uint8Array, query?: string) => {
      const answer = await post(body, query)
      return answer.ok ? 'imported' : answer.error.reason
    }
    const valid = turn(1, 'hello')
    expect(await refused(archive(valid), '?workspaceId=unregistered')).toBe('workspace-not-found')
    expect(await refused(new Uint8Array(65537))).toBe('too-large')
    expect(await refused(archive(valid, { padding: new Uint8Array(262145) }))).toBe('too-large')
    expect(await refused(strToU8('not a ZIP'))).toBe('unreadable-archive')
    expect(await refused(zipSync({ 'notes.txt': strToU8('notes') }))).toBe('not-session-export')
    expect(await refused(zipSync({ 'session.v99.jsonl': strToU8('{}') }))).toBe('unsupported-version')
    expect(await refused(zipSync({ 'session.v4.jsonl': strToU8('{broken') }))).toBe('invalid-log')
    expect(await refused(archive([{ type: 'step/end', data: { turn: 3, step: 1 } }]))).toBe('invalid-log')
    expect(await refused(archive(valid, { 'subagents/x/session.v4.jsonl': log({ ...child, parentSession: 'other' }, [childDescriptor]) }))).toBe('invalid-log')
    expect(await refused(archive(valid, { [`subagents/${ROOT}/session.v4.jsonl`]: log({ id: ROOT }, valid) }))).toBe('invalid-log')
    expect((await request(archive(valid), '')).status).toBe(400)
    expect((await request(archive(valid), undefined, 'text/plain')).status).toBe(415)
    expect(await ctx.sessionPersistence.list()).toEqual([])
    expect(ctx.workspaceRegistry.get(workspace.id)?.sessionIds).toEqual([])
  })

  it('removes the Sessions it stored when a later write fails', async () => {
    const { ctx, workspace, post } = await boot()
    const target = ctx.workspaceRegistry.get(workspace.id)!
    vi.spyOn(target, 'attachSession').mockRejectedValue(new Error('disk full'))
    vi.spyOn(ctx.workspaceRegistry, 'get').mockReturnValue(target)
    const answer = await post(archive([...turn(1, 'hello'), childCatalog], {
      [`subagents/${CHILD}/session.v4.jsonl`]: log(child, [childDescriptor]),
    }))
    expect(answer).toMatchObject({ ok: false, error: { reason: 'storage-failed' } })
    expect(await ctx.sessionPersistence.list()).toEqual([])
  })

  it('runs one import at a time and cancels it when the plugin unloads', async () => {
    const { ctx, routes, attachments, request, post, importRoute, plugin } = await boot()
    const saving = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    attachments.saveFile.mockImplementationOnce(async ({ name }) => {
      saving.resolve(undefined)
      await release.promise
      return { attachmentId: digest('c'), name, bytes: 5 }
    })
    expect(importRoute()).toMatchObject({ methods: ['POST'], requestBody: 'streaming' })
    const events = turn(1, 'see', [{ type: 'file', attachment: { attachmentId: digest('c'), name: 'notes.txt', bytes: 5 } }])
    const running = request(archive(events, { [`files/cc/${'c'.repeat(64)}/notes.txt`]: strToU8('notes') }))
    const outcome = expect(running).rejects.toMatchObject({ name: 'AbortError' })
    await saving.promise
    expect(await post(archive(events))).toMatchObject({ ok: false, error: { reason: 'busy' } })
    let unloaded = false
    const disposing = plugin!.fiber!.dispose().then(() => { unloaded = true })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(unloaded).toBe(false)
    release.resolve(undefined)
    await disposing
    await outcome
    expect(routes.has(SESSION_LOG_IMPORT_PATH)).toBe(false)
    expect(await ctx.sessionPersistence.list()).toEqual([])
  })
})
