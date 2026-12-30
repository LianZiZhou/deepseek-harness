// @vitest-environment jsdom
/**
 * Plugin registration: the Context view, the Chat edit bar and row frame,
 * the Session header entry, and the Plugins page card share one store and
 * Session-bound reads and rewrites, follow the accepted preferences, and
 * leave with the plugin.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from '@testing-library/react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import {
  SlotTestRuntime, stubConfigForm, syncedConfig, usePinnedBrowserLanguages,
} from '@deepseek-ai/dsh-client-test-runtime'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import { apply as applyMenus, inject as injectMenus } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type { ClientRemote } from '@deepseek-ai/dsh-api-remotes/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { apply, inject } from '../src/client/index.ts'
import type { ChatFrameInjected } from '../src/client/ChatFrame.tsx'
import type { ChatOverlayInjected } from '../src/client/ChatOverlay.tsx'
import type { ContextViewInjected } from '../src/client/ContextView.tsx'
import type { SettingsCardInjected } from '../src/client/SettingsCard.tsx'
import { CONTEXT_EDITOR_SETTINGS_NAMESPACE, type ContextEditorSettings } from '../src/settings.ts'

usePinnedBrowserLanguages('en-US')

const ROOT = 'root-1' as SessionId

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

async function bench() {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const form = stubConfigForm<ContextEditorSettings>()
  const served = createSnapshotStore(true)
  runtime.ctx.provide('configForms', {
    get: (id: string) => id === CONTEXT_EDITOR_SETTINGS_NAMESPACE ? form.scope : stubConfigForm().scope,
    whileServed: (_ids: readonly string[], register: () => () => void) => {
      let dispose: (() => void) | undefined
      const sync = (): void => {
        if (served.getSnapshot() && dispose === undefined) dispose = register()
        if (!served.getSnapshot() && dispose !== undefined) {
          dispose()
          dispose = undefined
        }
      }
      sync()
      const stop = served.subscribe(sync)
      return () => {
        stop()
        dispose?.()
      }
    },
  } as never)
  const context = vi.fn<ClientRemote['session']['context']>(() => Promise.resolve({ ok: true, value: { cursor: 3, messages: [] } }))
  const rewrite = vi.fn<ClientRemote['session']['rewrite']>(() => Promise.resolve({ ok: true, value: { sessionId: ROOT, cursor: 4 } }))
  runtime.remote.provideNamespaces({ session: { context, rewrite } })
  const openSession = vi.fn<(id: SessionId) => void>()
  runtime.ctx.provide('uiWorkspace', { openSession } as never)
  await runtime.sessions.add({ id: ROOT, summary: { title: 'R', displayTitle: 'R', cwd: '/proj' } })
  const reference = runtime.sessions.retain(ROOT)
  await reference.ready
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  runtime.ctx.provide('shortcuts', { catalog: createSnapshotStore([]) } as never)
  await runtime.mount({ inject: [...injectMenus], apply: applyMenus }, syncedConfig({ resolutionTimeoutMs: 1000 }))
  await runtime.root.declare({
    'conversation.view': { kind: 'list', scope: 'session' },
    'conversation.chat.overlay': { kind: 'list', scope: 'session' },
    'conversation.chat.node.frame': { kind: 'hoc', scope: 'session' },
    'plugins.item': { kind: 'list', scope: 'root' },
    'shell.overlay': { kind: 'list', scope: 'root' },
  } as never, () => null)
  const plugin = await runtime.mount({ inject: [...inject], apply })
  return { runtime, form, served, context, rewrite, openSession, plugin }
}

/** The inject face of each registration. */
interface InjectedOf {
  'conversation.view': ContextViewInjected
  'conversation.chat.overlay': ChatOverlayInjected
  'conversation.chat.node.frame': ChatFrameInjected
  'plugins.item': SettingsCardInjected
}

function entry(runtime: SlotTestRuntime, name: keyof InjectedOf) {
  const found = runtime.slots.entries(name).find(candidate => candidate.options.id !== undefined)
  if (found === undefined) throw new Error(`no ${name} registration`)
  return found
}

function injected<K extends keyof InjectedOf>(runtime: SlotTestRuntime, name: K, sessionId?: SessionId): InjectedOf[K] {
  const factory: (sessionId?: SessionId) => InjectedOf[K] = entry(runtime, name).inject as never
  return factory(sessionId)
}

describe('ui-context-editor apply', () => {
  it('registers every surface with one shared store and leaves with the plugin', async () => {
    const b = await bench()
    const view = entry(b.runtime, 'conversation.view')
    expect(view.options).toMatchObject({ id: 'trajectory-context-editor', order: 20 })
    expect(resolveSlotLabel(view.options.label)).toBe('Context editor')
    const overlay = entry(b.runtime, 'conversation.chat.overlay')
    const frame = entry(b.runtime, 'conversation.chat.node.frame')
    expect(view.store).toBe(overlay.store)
    expect(frame.store).toBe(view.store)
    expect(entry(b.runtime, 'plugins.item').options).toMatchObject({ id: 'context-editor', order: 40 })
    await vi.waitFor(() => { expect(b.runtime.slots.entries('contextMenu.icon').map(item => item.options.key)).toContain('context-editor.chat-edit') })
    await b.plugin.dispose()
    expect(b.runtime.slots.entries('conversation.view')).toHaveLength(0)
    expect(b.runtime.slots.entries('conversation.chat.overlay')).toHaveLength(0)
    expect(b.runtime.slots.entries('conversation.chat.node.frame')).toHaveLength(0)
    expect(b.runtime.slots.entries('plugins.item')).toHaveLength(0)
    expect(b.runtime.slots.entries('contextMenu.icon').map(item => item.options.key)).not.toContain('context-editor.chat-edit')
  })

  it('binds the context read, rewrite, revision, and fork to the Session', async () => {
    const b = await bench()
    const values = injected(b.runtime, 'conversation.view', ROOT)
    await values.load()
    expect(b.context).toHaveBeenCalledExactlyOnceWith({ sessionId: ROOT })
    await values.rewrite({ expectedCursor: 3, throughSeq: 3, edits: [{ kind: 'delete', seq: 2 }] })
    expect(b.rewrite).toHaveBeenCalledExactlyOnceWith({ sessionId: ROOT, expectedCursor: 3, throughSeq: 3, edits: [{ kind: 'delete', seq: 2 }] })
    expect(typeof values.hooks.revision.getSnapshot()).toBe('number')
    expect(values.hooks.revision).toBe(injected(b.runtime, 'conversation.view', ROOT).hooks.revision)
    const stop = values.hooks.revision.subscribe(() => {})
    stop()
    expect(() => injected(b.runtime, 'conversation.view', 'missing' as SessionId)).toThrow(/unavailable/)

    const fork = vi.spyOn(b.runtime.sessions, 'fork').mockResolvedValue('child' as SessionId)
    values.forkAt(4)
    expect(fork).toHaveBeenCalledExactlyOnceWith({ sessionId: ROOT, atSeq: 4, snap: 'balanced', increaseTitle: true })
    await vi.waitFor(() => { expect(b.openSession).toHaveBeenCalledWith('child') })
    fork.mockRejectedValueOnce(new Error('refused'))
    const warn = vi.spyOn(b.runtime.ctx.logger, 'warn').mockImplementation(() => {})
    values.forkAt(5)
    await vi.waitFor(() => { expect(warn).toHaveBeenCalled() })
  })

  it('projects accepted preferences over the defaults', async () => {
    const b = await bench()
    const { hooks } = injected(b.runtime, 'conversation.chat.node.frame', ROOT)
    const first = hooks.settings.getSnapshot()
    expect(first).toEqual({ chatEditing: true, toolResults: 'ask' })
    expect(hooks.settings.getSnapshot()).toBe(first)
    const changed = vi.fn()
    const stop = hooks.settings.subscribe(changed)
    act(() => { b.form.publish({ status: 'ready', value: { chatEditing: true, toolResults: 'always' }, writable: true }) })
    expect(changed).toHaveBeenCalled()
    expect(hooks.settings.getSnapshot()).toEqual({ chatEditing: true, toolResults: 'always' })
    stop()
  })

  it('offers Chat editing in the Session header only in the Chat view, with access, and while enabled', async () => {
    const b = await bench()
    const { hooks } = injected(b.runtime, 'conversation.chat.overlay', ROOT)
    const onChat = b.runtime.ctx.contextMenus.resolve({ kind: 'sessionHeader', value: { sessionId: ROOT, view: 'chat' } })
    const edit = onChat.source.getSnapshot().find(action => action.label === 'Edit conversation')!
    expect(edit).toMatchObject({ disabled: false })
    expect(hooks.editRequest.getSnapshot()).toBe(0)
    const requested = vi.fn()
    const stop = hooks.editRequest.subscribe(requested)
    onChat.select(edit.id)
    onChat.dispose()
    expect(hooks.editRequest.getSnapshot()).toBe(1)
    expect(requested).toHaveBeenCalled()
    stop()

    const onContext = b.runtime.ctx.contextMenus.resolve({ kind: 'sessionHeader', value: { sessionId: ROOT, view: 'trajectory-context-editor' } })
    expect(onContext.source.getSnapshot().find(action => action.label === 'Edit conversation')).toMatchObject({ disabled: true })
    onContext.dispose()

    act(() => { b.form.publish({ status: 'ready', value: { chatEditing: false, toolResults: 'ask' }, writable: true }) })
    const disabled = b.runtime.ctx.contextMenus.resolve({ kind: 'sessionHeader', value: { sessionId: ROOT, view: 'chat' } })
    expect(disabled.source.getSnapshot().find(action => action.label === 'Edit conversation')).toBeUndefined()
    disabled.dispose()

    act(() => { b.form.publish({ status: 'ready', value: { chatEditing: true, toolResults: 'ask' }, writable: true }) })
    const refuse = vi.spyOn(b.runtime.ctx.remoteAccess, 'source').mockReturnValue({ getSnapshot: () => false, subscribe: () => () => {} })
    const denied = b.runtime.ctx.contextMenus.resolve({ kind: 'sessionHeader', value: { sessionId: ROOT, view: 'chat' } })
    expect(denied.source.getSnapshot().find(action => action.label === 'Edit conversation')).toBeUndefined()
    denied.dispose()
    refuse.mockRestore()
  })

  it('shows its Plugins page card only while the preferences are served and writes them through the form', async () => {
    const b = await bench()
    const card = entry(b.runtime, 'plugins.item')
    const values = injected(b.runtime, 'plugins.item')
    expect(values.hooks.editorSettings).toBe(b.form.scope)
    await values.setField('toolResults', 'always')
    expect(b.form.set).toHaveBeenCalledWith('toolResults', 'always')
    expect(resolveSlotLabel(card.options.label)).toBe('Context editor')
    act(() => { b.served.set(false) })
    expect(b.runtime.slots.entries('plugins.item')).toHaveLength(0)
    act(() => { b.served.set(true) })
    expect(b.runtime.slots.entries('plugins.item')).toHaveLength(1)
  })
})
