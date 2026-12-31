// @vitest-environment jsdom
/** 浏览器端注册的内容：设置页、图标、跟随别处的修改，以及卸载后全部撤回。 */
import { createElement, type ComponentProps } from 'react'
import { render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import { ComposerPresetsIcon } from '../src/client/ComposerPresetsIcon.tsx'
import { apply, inject } from '../src/client/index.ts'
import { SessionDefaultsPage, type SessionDefaultsPageInjected } from '../src/client/SessionDefaultsPage.tsx'
import { apply as hostApply } from '../src/index.ts'
import { APP, hostOf, MODELS, modeName, PERMISSIONS, permissionChoice, READY_MODES, viewOf, WORKSPACES } from './fixture.client.tsx'

interface SessionRow {
  readonly id: string
  readonly blank: boolean
  readonly retainedBy: { readonly mainView?: number }
}

async function bench() {
  const host = hostOf(viewOf())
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
    name: 'root', children: { 'settings.section': { kind: 'list', scope: 'root' }, 'settings.section.icon': { kind: 'list', scope: 'root' } },
  } as never, () => null)
  const fiber = ctx.use({ inject: [...inject], apply })
  await fiber.await()
  const face = slots.entries('settings.section')[0]?.inject?.() as SessionDefaultsPageInjected | undefined
  if (face === undefined) throw new Error('the page is not registered')
  return { ...host, slots, sessions, fiber, face, confirm, loadModes }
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

  it('finds the workspace of the main view', async () => {
    const { face, sessions } = await bench()
    expect(face.currentWorkspace()).toBeUndefined()
    sessions.set({ byId: { s0: { id: 's0', blank: false, retainedBy: {} }, s1: { id: 's1', blank: false, retainedBy: { mainView: 1 } } } })
    expect(face.currentWorkspace()).toBe(APP)
    sessions.set({ byId: { s9: { id: 's9', blank: false, retainedBy: { mainView: 1 } } } })
    expect(face.currentWorkspace()).toBeUndefined()
  })
})
