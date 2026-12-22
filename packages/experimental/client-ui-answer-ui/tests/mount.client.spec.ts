/** The Remote, the Chat placements, and the settings entry follow Client plugin disposal; results of a turn are collected. */
import { Context, LoggerLevel, Service } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { expect, it, vi } from 'vitest'
import { BUNDLE, inject, mountAnswerUi } from '../src/client/mount.ts'
import type { AnswerUiSettingsValues } from '../src/client/settings-form.ts'
import type { LocalModelInjected } from '../src/client/settings/AnswerUiSettings.tsx'
import { answerUiDefinition } from '../src/client/turn-interfaces.ts'
import type { GeneratedInjected, PlacementInjected } from '../src/client/view/placements.tsx'
import { apply as hostApply } from '../src/index.ts'

const REMOTE: TypertRemoteContribution = { package: '@deepseek-ai/dsh-answer-ui', descriptors: [] }
const VALUES: AnswerUiSettingsValues = {
  generator: 'agent', localModel: '', localServer: 'llama-server', localEndpoint: '', idleMinutes: 10, harnessAccess: false,
}
const SLOTS = ['conversation.chat.markdown.fence', 'tool.call.toolview', 'conversation.chat.turnTail', 'plugins.bundle.config'] as const

async function fixture(harnessAccess = false) {
  const ctx = new Context()
  const unmount = vi.fn(async () => {})
  const changed = new Map<string, () => void>()
  class Remote extends Service {
    constructor() { super(ctx, 'remote') }
    async $mount(contribution: TypertRemoteContribution) {
      expect(contribution).toBe(REMOTE)
      return unmount
    }
    $on(name: string, listener: () => void) {
      changed.set(name, listener)
      return () => { changed.delete(name) }
    }
  }
  new Remote()
  const remote = { localStatus: vi.fn(), prepareLocal: vi.fn(async () => {}), stopLocal: vi.fn(async () => {}), follow: vi.fn() }
  ctx.provide('remote.answerUi', remote)
  ctx.provide('locale', new LocaleRuntime(ctx))
  const snapshot: ConfigFormSnapshot<AnswerUiSettingsValues> = { status: 'ready', value: { ...VALUES, harnessAccess }, revision: 1, writable: true, base: {}, user: {} }
  const form = createSnapshotStore(snapshot)
  const get = vi.fn(() => ({ ...form, mutate: vi.fn() }))
  ctx.provide('configForms', { get } as never)
  const requestDraftInitialization = vi.fn()
  const focus = vi.fn()
  const binding = {}
  const scope = { get: () => ({ input: { requestDraftInitialization, for: () => ({ focus }) } }) }
  const scopeOf = vi.fn((): typeof scope | undefined => scope)
  const row = (id: string, updatedAt: number, extra = {}) => ({ id, displayTitle: id.toUpperCase(), cwd: '/home/me/app', running: false, blank: false, updatedAt, ...extra })
  const byId = { old: row('old', 1), fresh: row('fresh', 5), empty: row('empty', 6, { blank: true }), child: row('child', 7, { origin: 'subagent' }), filed: row('filed', 8) }
  const list = createSnapshotStore<{ ids: string[]; byId: Record<string, object> }>({ ids: Object.keys(byId), byId })
  ctx.provide('sessions', { scope: scopeOf, binding: () => binding, list } as never)
  ctx.provide('workspaces', { list: createSnapshotStore({ archivedSessionIds: ['filed'] }) } as never)
  const listBundles = vi.fn(async () => ({ ok: true, value: [
    { name: 'dsh-a', availability: 'profile', installed: true, enabled: true, official: false, version: '1.0.0', meta: { title: { en: 'A' }, description: { en: 'Does A.' } } },
    { name: 'dsh-shipped', availability: 'installation', installed: false, enabled: false, official: true },
    { name: '@deepseek-ai/dsh-base', availability: 'installation', installed: false, enabled: true, official: true },
    { name: 'dsh-hidden', availability: 'installation', installed: false, enabled: false, official: false, listedByDefault: false },
  ] }))
  ctx.provide('remote.pluginManager', { listBundles })
  const navigation = { openBundle: vi.fn(), openInstall: vi.fn() }
  ctx.provide('pluginNavigation', navigation as never)
  const openSession = vi.fn()
  ctx.provide('uiWorkspace', { openSession } as never)
  const unregister = vi.fn()
  const register = vi.fn(() => unregister)
  ctx.provide('uiConversation', { events: { register } } as never)
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({ name: 'root', children: Object.fromEntries(SLOTS.map(name => [name, {
    kind: name === 'conversation.chat.turnTail' ? 'list' : 'keyed', scope: 'root',
  }])) } as never, () => null)
  const warn = vi.fn()
  ctx.logger.exporter({ levels: { default: LoggerLevel.WARN }, export: (message) => { if (message.type === 'warn') warn(String(message.args[0])) } })
  const start = () => ctx.plugin({ inject: [...inject], apply: child => mountAnswerUi(child, REMOTE, () => { throw new Error('No program runs here') }) })
  /** What an entry gives its component for one Session. */
  const injected = (name: (typeof SLOTS)[number]): never => {
    const inject = ctx.slots.entries(name)[0]?.inject as ((session: SessionId) => object) | undefined
    return inject?.('s1' as SessionId) as never
  }
  return {
    ctx, unmount, get, register, requestDraftInitialization, focus, binding, form, listBundles, navigation, openSession,
    remote, changed, scopeOf, list, warn, start, injected, row,
  }
}

it('mounts every placement and withdraws all of them with the Remote', async () => {
  const f = await fixture()
  const plugin = await f.start()
  hostApply()
  expect(f.get).toHaveBeenCalledExactlyOnceWith('answer-ui')
  expect(SLOTS.map(name => f.ctx.slots.entries(name).length)).toEqual([1, 1, 1, 1])
  expect(f.ctx.slots.entries('plugins.bundle.config')[0]).toMatchObject({ options: { key: BUNDLE }, locale: 'answerUi' })
  expect(f.register).toHaveBeenCalledExactlyOnceWith(answerUiDefinition)
  await plugin.dispose()
  expect(f.unmount).toHaveBeenCalledOnce()
  expect(SLOTS.map(name => f.ctx.slots.entries(name).length)).toEqual([0, 0, 0, 0])
})

it('adds a prepared message to the draft of its own Session and shows the data', async () => {
  const f = await fixture()
  await f.start()
  const { compose }: PlacementInjected = f.injected('conversation.chat.markdown.fence')
  compose([{ text: 'Write the steps', data: { plan: 'B' } }, { text: 'Thanks' }])
  expect(f.requestDraftInitialization).toHaveBeenCalledExactlyOnceWith(f.binding, {
    prompt: 'Write the steps\n\n```json\n{\n  "plan": "B"\n}\n```\n\nThanks', whenDraftExists: 'append',
  })
  expect(f.focus).toHaveBeenCalledOnce()
  f.scopeOf.mockReturnValue(undefined)
  compose([{ text: 'A closed Session has no draft' }])
  expect(f.requestDraftInitialization).toHaveBeenCalledOnce()
})

it('reads the listed sessions and plugins only while the saved setting allows it', async () => {
  const f = await fixture()
  const plugin = await f.start()
  const { harness }: PlacementInjected = f.injected('conversation.chat.markdown.fence')
  harness.openSession('fresh')
  harness.reviewInstall('dsh-new')
  expect(harness.lists.getSnapshot()).toBeUndefined()
  expect([f.listBundles, f.openSession, f.navigation.openInstall].map(call => call.mock.calls.length)).toEqual([0, 0, 0])

  const saved = f.form.getSnapshot()
  f.form.set({ ...saved, value: { ...VALUES, harnessAccess: true } })
  await vi.waitFor(() => { expect(harness.lists.getSnapshot()?.plugins).toHaveLength(2) })
  expect(harness.lists.getSnapshot()).toEqual({
    sessions: [{ id: 'fresh', title: 'FRESH', workspace: 'app', running: false, updatedAt: 5 }, { id: 'old', title: 'OLD', workspace: 'app', running: false, updatedAt: 1 }],
    plugins: [{ name: 'dsh-a', title: 'A', description: 'Does A.', version: '1.0.0', installed: true, enabled: true, official: false },
      { name: 'dsh-shipped', title: 'dsh-shipped', description: '', version: '', installed: true, enabled: false, official: true }],
  })
  harness.openSession('filed')
  harness.openSession('fresh')
  expect(f.openSession).toHaveBeenCalledExactlyOnceWith('fresh')
  harness.reviewInstall('dsh-new')
  expect(f.navigation.openInstall).toHaveBeenCalledExactlyOnceWith('dsh-new')

  f.form.set(saved)
  expect(harness.lists.getSnapshot()).toBeUndefined()
  await plugin.dispose()
})

it('withdraws the Remote when an entry cannot be registered', async () => {
  const f = await fixture()
  f.register.mockImplementation(() => { throw new Error('The transcript rejected the entry') })
  await expect(f.start()).rejects.toThrow('The transcript rejected the entry')
  expect(f.unmount).toHaveBeenCalledOnce()
})

it('opens the pages an interface asks for', async () => {
  const f = await fixture(true)
  await f.start()
  const { harness }: PlacementInjected = f.injected('conversation.chat.markdown.fence')
  harness.openPlugin('dsh-a')
  harness.openSettings()
  expect(f.navigation.openBundle.mock.calls).toEqual([['dsh-a'], [BUNDLE]])
  await vi.waitFor(() => { expect(harness.lists.getSnapshot()?.sessions).toHaveLength(2) })
  f.list.set({ ids: [], byId: {} })
  harness.openSession('fresh')
  expect(f.openSession).not.toHaveBeenCalled()
})

it('keeps the lists current while access is on and reports a list it cannot read', async () => {
  const f = await fixture()
  const plugin = await f.start()
  const { harness }: PlacementInjected = f.injected('conversation.chat.markdown.fence')
  const reload = (): void => { f.changed.get('plugin-manager/changed')?.() }
  f.list.set({ ids: ['x'], byId: { x: f.row('x', 3) } })
  reload()
  expect(f.listBundles).not.toHaveBeenCalled()

  const saved = f.form.getSnapshot()
  f.form.set({ ...saved, value: { ...VALUES, harnessAccess: true } })
  await vi.waitFor(() => { expect(harness.lists.getSnapshot()?.plugins).toHaveLength(2) })
  const before = harness.lists.getSnapshot()
  f.ctx.emit('connection/reset' as never)
  f.ctx.emit('locale/change' as never)
  await vi.waitFor(() => { expect(f.listBundles).toHaveBeenCalledTimes(3) })
  await new Promise((resolve) => { setTimeout(resolve, 0) })
  expect(harness.lists.getSnapshot()).toBe(before)

  f.list.set({ ids: ['y'], byId: { y: f.row('y', 4, { cwd: undefined }) } })
  f.list.set({ ids: ['z'], byId: { z: f.row('z', 4, { cwd: undefined }) } })
  await vi.waitFor(() => { expect(harness.lists.getSnapshot()?.sessions).toEqual([{ id: 'z', title: 'Z', workspace: '', running: false, updatedAt: 4 }]) }, 3_000)

  f.listBundles.mockResolvedValueOnce({ ok: false, error: { code: 'denied', message: 'no access' } } as never)
  reload()
  await vi.waitFor(() => { expect(f.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('denied: no access')) })
  // Only the newest answer counts, whether an older one succeeds or fails.
  f.listBundles.mockResolvedValueOnce({ ok: true, value: [] }).mockRejectedValueOnce(new Error('old'))
    .mockResolvedValueOnce({ ok: true, value: [{ name: 'dsh-untitled', availability: 'profile', installed: true, enabled: true, official: false, meta: { title: {} } }] } as never)
  for (let turn = 0; turn < 3; turn += 1) reload()
  await vi.waitFor(() => { expect(harness.lists.getSnapshot()?.plugins.map(plugin => plugin.title)).toEqual(['dsh-untitled']) })
  expect(f.warn).toHaveBeenCalledOnce()
  await plugin.dispose()
  expect(harness.lists.getSnapshot()).toBeUndefined()
  expect(f.changed.size).toBe(0)
})

it('passes on live text until the row stops following', async () => {
  const f = await fixture()
  await f.start()
  const { follow }: GeneratedInjected = f.injected('tool.call.toolview')
  const signals: AbortSignal[] = []
  f.remote.follow.mockImplementation(async function* (_session: string, callId: string, signal: AbortSignal) {
    signals.push(signal)
    yield `${callId}: a`
    if (callId === 'lost') throw new Error('connection closed')
    await new Promise((resolve) => { signal.addEventListener('abort', resolve) })
    throw new Error('aborted')
  })
  const texts: string[] = []
  const stop = follow('c1', (text) => { texts.push(text) })
  await vi.waitFor(() => { expect(texts).toEqual(['c1: a']) })
  stop()
  expect(signals[0]?.aborted).toBe(true)
  follow('lost', (text) => { texts.push(text) })
  await vi.waitFor(() => { expect(f.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('connection closed')) })
  expect(texts).toEqual(['c1: a', 'lost: a'])
})

it('reads the local model after every action and shows when it cannot', async () => {
  const f = await fixture()
  await f.start()
  const local: LocalModelInjected = f.injected('plugins.bundle.config')
  const state = () => local.hooks.localModel.getSnapshot()
  expect(state()).toEqual({ phase: 'loading' })
  f.remote.localStatus.mockResolvedValueOnce({ ok: true, value: { phase: 'preparing' } })
  await local.prepareLocal()
  expect(f.remote.prepareLocal).toHaveBeenCalledOnce()
  expect(state()).toEqual({ phase: 'ready', status: { phase: 'preparing' } })
  f.remote.stopLocal.mockRejectedValueOnce(new Error('connection closed'))
  f.remote.localStatus.mockResolvedValueOnce({ ok: false })
  await local.stopLocal()
  expect(state()).toEqual({ phase: 'unreachable' })
  f.remote.localStatus.mockResolvedValueOnce({ ok: true, value: { phase: 'standby' } }).mockRejectedValueOnce(new Error('connection closed'))
  await local.refresh()
  expect(state()).toEqual({ phase: 'ready', status: { phase: 'standby' } })
  await local.refresh()
  expect(state()).toEqual({ phase: 'unreachable' })
})
