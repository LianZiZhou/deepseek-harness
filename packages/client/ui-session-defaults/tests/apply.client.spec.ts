// @vitest-environment jsdom
/** 浏览器端注册的内容：设置页、图标、跟随别处的修改，以及卸载后全部撤回。 */
import { createElement, type ComponentProps } from 'react'
import { render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { resolveSlotLabel, type HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionDefaultsView } from '@deepseek-ai/dsh-session-defaults/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { ComposerPresetsIcon } from '../src/client/ComposerPresetsIcon.tsx'
import { FinalResult } from '../src/client/FinalResult.tsx'
import { apply, inject } from '../src/client/index.ts'
import { KitComposer } from '../src/client/KitComposer.tsx'
import { LibraryDefaultsPage } from '../src/client/LibraryDefaultsPage.tsx'
import type { FinalResultState, PreviewRequest } from '../src/client/result-store.ts'
import { SessionDefaultsPage, type SessionDefaultsPageInjected } from '../src/client/SessionDefaultsPage.tsx'
import { Targets } from '../src/client/Targets.tsx'
import { UsedBy } from '../src/client/UsedBy.tsx'
import { apply as hostApply } from '../src/index.ts'
import {
  APP, capability, FRONT, hostOf, MODELS, modeName, PERMISSIONS, permissionChoice, READY_MODES, SITE, viewOf, WORKSPACES, type HostExtras,
} from './fixture.client.tsx'

interface SessionRow {
  readonly id: string
  readonly blank: boolean
  readonly retainedBy: { readonly mainView?: number }
}

async function bench(extras?: HostExtras) {
  const host = hostOf(viewOf(), extras)
  const { ctx } = host
  await ctx.use(SlotRegistry).await()
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('zh')
  ctx.provide('locale', locale)
  const sessions = createSnapshotStore<{ byId: Record<string, SessionRow> }>({ byId: {} })
  ctx.provide('sessions', { list: sessions, binding: () => undefined } as never)
  const items = WORKSPACES.items.map(item => ({ ...item, sessionIds: item.workspaceId === APP ? ['s1'] : [] }))
  ctx.provide('workspaces', { list: createSnapshotStore({ items }) } as never)
  ctx.provide('conversation', { input: { registerPlacedText: () => () => {} } } as never)
  ctx.provide('modelDirectories', { catalogState: createSnapshotStore(MODELS) } as never)
  const confirm = vi.fn(() => Promise.resolve(true))
  ctx.provide('permissionDefaults', { catalog: createSnapshotStore(PERMISSIONS), modes: createSnapshotStore({}), choice: permissionChoice, confirm } as never)
  const loadModes = vi.fn(() => Promise.resolve())
  ctx.provide('sessionModes', { roster: createSnapshotStore(READY_MODES), nameOf: modeName, load: loadModes } as never)
  const slots = ctx.get('slots') as SlotRegistry
  slots.register({
    name: 'root', children: {
      'settings.section': { kind: 'list', scope: 'root' }, 'settings.section.icon': { kind: 'list', scope: 'root' },
      'library.page': { kind: 'list', scope: 'root' },
    },
  } as never, () => null)
  const registerFactory = vi.spyOn(slots, 'registerFactory')
  const fiber = ctx.use({ inject: [...inject], apply })
  await fiber.await()
  const face = slots.entries('settings.section')[0]?.inject?.() as SessionDefaultsPageInjected | undefined
  if (face === undefined) throw new Error('the page is not registered')
  return { ...host, slots, sessions, fiber, face, confirm, loadModes, registerFactory }
}

describe('ui-session-defaults apply', () => {
  it('draws a heavier icon for the selected page', () => {
    const icon = (active: boolean): string => {
      const props = { size: 16, active } as ComponentProps<typeof ComposerPresetsIcon>
      return render(createElement(ComposerPresetsIcon, props)).container.innerHTML
    }
    expect(icon(true)).not.toBe(icon(false))
  })

  it('keeps the host Loader entry inert', () => {
    expect(hostApply).not.toThrow()
  })

  it('registers the page after Session modes with its icon, and withdraws both', async () => {
    const { slots, fiber } = await bench()
    const [page] = slots.entries('settings.section')
    expect(page?.options).toMatchObject({ id: 'composer-presets', order: 20.5 })
    expect(resolveSlotLabel(page?.options.label)).toBe('聊天框预设')
    expect(page?.component).toBe(SessionDefaultsPage)
    expect(slots.entries('settings.section.icon').map(({ options, component }) => [options.id, component])).toEqual([['composer-presets', ComposerPresetsIcon]])
    await fiber.dispose()
    expect([slots.entries('settings.section'), slots.entries('settings.section.icon')]).toEqual([[], []])
  })

  it('reads the layers with the page, and follows other windows from then on', async () => {
    const { ctx, face, read, remote, loadModes } = await bench()
    remote.emit('session-defaults/changed', [])
    expect(read).not.toHaveBeenCalled()
    face.load()
    expect(loadModes).toHaveBeenCalledOnce()
    await vi.waitFor(() => { expect(face.hooks.page.getSnapshot().status).toBe('ready') })
    remote.emit('session-defaults/changed', [])
    expect(read).toHaveBeenCalledTimes(2)
    ctx.emit('connection/reset', { id: 2 } as never)
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('reads the layers once for all list rows, retries later, and follows changes', async () => {
    const { ctx, read, host, elsewhere, remote, registerFactory } = await bench()
    const [options, component] = registerFactory.mock.calls.find(([{ name }]) => name === 'sessionDefaults.usedBy') ?? []
    expect(component).toBe(UsedBy)
    const face = (options as unknown as {
      inject: () => { load: () => void; hooks: { saved: HostObservable<{ view: SessionDefaultsView | null }> } }
    }).inject()
    const view = () => face.hooks.saved.getSnapshot().view
    host.failure = new RemoteError('gateway/internal', 'offline', {})
    face.load()
    face.load()
    expect(read).toHaveBeenCalledOnce()
    host.failure = undefined
    ctx.emit('connection/reset', { id: 2 } as never)
    await vi.waitFor(() => { expect(view()).not.toBeNull() })
    face.load()
    expect(read).toHaveBeenCalledTimes(2)
    elsewhere({ user: { kit: 'review' } })
    remote.emit('session-defaults/changed', [])
    await vi.waitFor(() => { expect(view()?.settings.user).toEqual({ kit: 'review' }) })
  })

  it('wires the operations of the page', async () => {
    const { face, host, confirm } = await bench()
    face.load()
    await vi.waitFor(() => { expect(face.hooks.page.getSnapshot().status).toBe('ready') })
    face.edit(settings => ({ ...settings, user: { permission: 'write' } }))
    face.revert()
    expect(face.hooks.page.getSnapshot().dirty).toBe(false)
    face.edit(settings => ({ ...settings, user: { permission: 'auto' } }))
    face.save()
    await vi.waitFor(() => { expect(host.view.settings.user).toEqual({ permission: 'auto' }) })
    expect(face.modeName('chat')).toBe('Chat')
    expect(face.permissionChoice({ value: 'ask', name: 'Ask' }).label).toBe('Ask')
    await expect(face.confirmPermission('auto')).resolves.toBe(true)
    expect(confirm).toHaveBeenCalledWith('auto')
  })

  it('registers the Library page first in its group, and opens it from Settings', async () => {
    const { ctx, slots, face } = await bench()
    const { libraryPage } = face.hooks
    const changed = vi.fn()
    const stop = libraryPage.subscribe(changed)
    expect(libraryPage.getSnapshot()).toBe(false)
    const [options, component] = [...slots.entries('library.page')].map(entry => [entry.options, entry.component] as const)[0] ?? []
    expect(options).toMatchObject({ id: 'session-defaults', order: 15 })
    expect(resolveSlotLabel(options?.label)).toBe('新会话默认')
    expect(component).toBe(LibraryDefaultsPage)
    const open = vi.fn(() => true)
    ctx.provide('libraryPages', { open })
    expect(libraryPage.getSnapshot()).toBe(true)
    face.openLibrary()
    expect(open).toHaveBeenCalledWith('session-defaults')
    stop()
  })

  it('wires the preview, the switches and the edited layer, and follows changes made elsewhere', async () => {
    const { ctx, face, host, layers, preview, projectMcp, remote } = await bench({ items: [capability('docs')], kits: [{ kit: 'review', name: 'Review' }] })
    const { editor, names, preview: shown, servers, switches } = face.hooks
    face.load()
    await vi.waitFor(() => { expect(switches.getSnapshot().status).toBe('ready') })
    face.select({ kind: 'group', groupId: FRONT }, { workspaceId: APP, groupId: FRONT })
    expect(editor.getSnapshot().scope).toEqual({ kind: 'group', groupId: FRONT })
    face.loadNames(APP)
    face.loadServers(APP)
    face.showPreview({ workspaceId: APP })
    await vi.waitFor(() => { expect(shown.getSnapshot().status).toBe('ready') })
    await vi.waitFor(() => { expect(names.getSnapshot().kits.get('review')).toBe('Review') })
    expect(servers.getSnapshot().size).toBe(0)
    remote.emit('capability-library/changed', [])
    await vi.waitFor(() => { expect(layers).toHaveBeenCalledTimes(2) })
    expect(projectMcp).toHaveBeenCalledTimes(2)
    await vi.waitFor(() => { expect(preview).toHaveBeenCalledTimes(2) })
    ctx.emit('connection/reset', { id: 2 } as never)
    await vi.waitFor(() => { expect(layers).toHaveBeenCalledTimes(3) })
    await vi.waitFor(() => { expect(shown.getSnapshot().status).toBe('ready') })
    face.editSwitches({ kind: 'group', groupId: FRONT }, () => ({ skills: { docs: 'off' }, mcp: {} }))
    face.revertSwitches()
    expect(switches.getSnapshot().dirty).toBe(false)
    face.edit(settings => ({ ...settings, user: { permission: 'write' } }))
    face.revertSettings()
    expect(face.hooks.page.getSnapshot().dirty).toBe(false)
    face.editSwitches({ kind: 'group', groupId: FRONT }, () => ({ skills: { docs: 'off' }, mcp: {} }))
    face.save()
    await vi.waitFor(() => { expect(host.layers.groups).toEqual({ [FRONT]: { skills: { docs: 'off' }, mcp: {} } }) })
    const asked = preview.mock.calls.length
    face.retryPreview()
    await vi.waitFor(() => { expect(preview.mock.calls.length).toBeGreaterThan(asked) })
    face.closePreview()
    expect(shown.getSnapshot().value).toBeNull()
  })

  it('finds the workspace of the main view', async () => {
    const { face, sessions } = await bench()
    expect(face.currentWorkspace()).toBeUndefined()
    sessions.set({ byId: { s0: { id: 's0', blank: false, retainedBy: {} }, s1: { id: 's1', blank: false, retainedBy: { mainView: 1 } } } })
    expect(face.currentWorkspace()).toBe(APP)
    sessions.set({ byId: { s9: { id: 's9', blank: false, retainedBy: { mainView: 1 } } } })
    expect(face.currentWorkspace()).toBeUndefined()
  })

  it('lends the three parts of the Library editors, and withdraws them', async () => {
    const { ctx, slots, fiber, confirm, preview, loadModes, remote, sessions, registerFactory } = await bench()
    const part = (name: 'sessionDefaults.kitComposer' | 'sessionDefaults.targets' | 'sessionDefaults.result') => {
      const [options, component] = registerFactory.mock.calls.find(([{ name: registered }]) => registered === name) ?? []
      return { component, face: (options as { inject?: () => object } | undefined)?.inject?.() }
    }
    expect(part('sessionDefaults.kitComposer').component).toBe(KitComposer)
    expect(part('sessionDefaults.targets').component).toBe(Targets)
    const composer = part('sessionDefaults.kitComposer').face as { confirmPermission: (preset: string) => Promise<boolean> }
    await expect(composer.confirmPermission('auto')).resolves.toBe(true)
    expect(confirm).toHaveBeenCalledWith('auto')

    const result = part('sessionDefaults.result')
    expect(result.component).toBe(FinalResult)
    const face = result.face as {
      hooks: { result: HostObservable<FinalResultState> }
      show: (request: PreviewRequest) => void
      retry: () => void
      close: () => void
      loadNames: () => void
      currentWorkspace: () => WorkspaceId | undefined
    }
    face.loadNames()
    expect(loadModes).toHaveBeenCalledOnce()
    sessions.set({ byId: { s1: { id: 's1', blank: false, retainedBy: { mainView: 1 } } } })
    expect(face.currentWorkspace()).toBe(APP)
    ctx.provide('librarySelection', { workspaceId: SITE } as never)
    expect(face.currentWorkspace()).toBe(SITE)

    face.show({ workspaceId: APP })
    await vi.waitFor(() => { expect(face.hooks.result.getSnapshot().status).toBe('ready') })
    // 每一种变化都重新请求；项目文件可能在别的程序里改过，所以回到窗口时也请求。
    const changes = [
      () => { face.retry() }, () => { remote.emit('session-defaults/changed', []) }, () => { remote.emit('scenario-kit/changed', []) },
      () => { remote.emit('prompt-preset/changed', []) }, () => { remote.emit('capability-library/changed', []) },
      () => { window.dispatchEvent(new Event('focus')) },
    ]
    for (const [index, change] of changes.entries()) {
      change()
      await vi.waitFor(() => { expect(preview).toHaveBeenCalledTimes(index + 2) })
      await vi.waitFor(() => { expect(face.hooks.result.getSnapshot().status).toBe('ready') })
    }
    face.close()
    expect(face.hooks.result.getSnapshot().value).toBeNull()

    const editor = ctx.defaultTargets.edit('kit', 'review')
    await vi.waitFor(() => { expect(editor.store.getSnapshot().status).toBe('ready') })
    await fiber.dispose()
    window.dispatchEvent(new Event('focus'))
    expect(preview).toHaveBeenCalledTimes(changes.length + 1)
    // 名称已经让出，可以再次注册。
    expect(() => slots.registerFactory({ name: 'sessionDefaults.kitComposer', scope: 'root' } as never, KitComposer)).not.toThrow()
    expect(ctx.get('defaultTargets')).toBeUndefined()
  })
})
