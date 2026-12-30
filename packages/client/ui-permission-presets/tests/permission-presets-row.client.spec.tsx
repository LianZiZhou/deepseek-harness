// @vitest-environment jsdom
import { contextMenuHook, responsiveHooks, themeHooks } from '@deepseek-ai/dsh-client-test-runtime'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { allowAllAccess, bindSnapshotSelector, makeTranslate, RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import type { SettingsNamespaceView } from '@deepseek-ai/dsh-api-remotes/client'
import type { PermissionCatalog, PresetOption } from '@deepseek-ai/dsh-permission-presets/client'
import { SettingsDescribeMirror } from '@deepseek-ai/dsh-client-ui-settings/src/client/settings-mirror.ts'
import {
  PermissionConfirmationHost, type PermissionConfirmationHostProps,
} from '../src/client/PermissionConfirmationHost.tsx'
import { PermissionRow, type PermissionRowProps } from '../src/client/PermissionRow.tsx'
import { PermissionConfirmationController } from '../src/client/confirmation.ts'
import { accessZh, zh } from '../src/client/locales.ts'
import { displayPermissionPreset, FULL_ACCESS_PRESET } from '../src/client/presentation.ts'
import { PermissionModeRegistry } from '../src/client/registry.ts'
import { PermissionPresetSettingsController } from '../src/client/settings-store.ts'

// Every fixture carries the resource hook the resources plugin merges into GlobalStandardProps.
const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined, reload: () => {} })) as GlobalStandardProps['useResource']
const usePanelInfo: GlobalStandardProps['usePanelInfo'] = selector => selector({ activePanelId: null })

const BUILT_IN: PresetOption[] = ['read-only', 'workspace-write', 'danger-full-access'].map(value => ({ value, name: value }))
const AUTO: PresetOption = { value: 'auto', name: 'auto', requiresConfirmation: true }

/** Controller + confirmation controller sharing one real mirror over the scripted context. */
function derivedFixture(remote: { settings: object }, withRegistry = true, defaultOptions = [...BUILT_IN, AUTO]) {
  const connection = { generation: createSnapshotStore({ id: 1, host: { home: '/host' } }) }
  const ctx = { get: (name: string) => (name === 'connection' ? connection : undefined), remote } as never
  const mirror = new SettingsDescribeMirror(ctx)
  const registry = withRegistry ? buildRegistry() : new PermissionModeRegistry()
  const catalog: PermissionCatalog = { options: [], defaultPreset: 'read-only', defaultOptions }
  const directory = { store: createSnapshotStore({ value: catalog }), load: () => Promise.resolve(catalog) }
  const controller = new PermissionPresetSettingsController(mirror, ctx, directory)
  const confirmations = new PermissionConfirmationController(mirror, ctx, registry, directory.store)
  return { controller, confirmations, registry }
}

afterEach(cleanup)

const SCHEMA = {
  uid: 5,
  refs: {
    1: { type: 'const', value: 'read-only' },
    2: { type: 'const', value: 'workspace-write' },
    3: { type: 'const', value: 'danger-full-access' },
    4: { type: 'union', list: [1, 2, 3] },
    5: { type: 'object', dict: { defaultPreset: 4 } },
  },
}

function view(defaultPreset: string, revision = 0, skipConfirmations: string[] = []): SettingsNamespaceView {
  return {
    ns: 'permission',
    schema: SCHEMA,
    value: { defaultPreset, skipConfirmations },
    base: { defaultPreset: 'read-only', skipConfirmations: [] },
    autoGenerate: true, applies: 'live',
    secrets: [],
    revision,
  }
}

/** The settings namespace answers over the Remote carrier, which has no envelope. */
function ok<T>(value: T) {
  return { ok: true as const, value }
}

const dictionary: Record<string, string> = zh
const t: PermissionRowProps['t'] = key => dictionary[key] ?? key
const tAccess: PermissionConfirmationHostProps['t'] = makeTranslate(accessZh)
type AttentionSnapshot = Parameters<Parameters<PermissionRowProps['useSessionStatus']>[0]>[0]
const noAttention: AttentionSnapshot = new Map()
const useSessionStatus: PermissionRowProps['useSessionStatus'] = selector => selector(noAttention)
const runtime = {
  useSessions: (() => { throw new Error('unused') }) as never,
  useSessionStatus,
  usePanelInfo, useSessionRetainInfo: () => undefined, useResource,
  useWorkspaces: (() => { throw new Error('unused') }) as never,
  ...allowAllAccess,
  useContextMenu: contextMenuHook(),
  ...responsiveHooks(), ...themeHooks(),
}

function buildRegistry() {
  const registry = new PermissionModeRegistry()
  registry.register('read-only', option => ({
    label: displayPermissionPreset('read-only', option.name, key => t(key)),
  }))
  registry.register('workspace-write', option => ({
    label: displayPermissionPreset('workspace-write', option.name, key => t(key)),
  }))
  registry.register(FULL_ACCESS_PRESET, option => ({
    label: displayPermissionPreset(FULL_ACCESS_PRESET, option.name, key => t(key)),
  }))
  registry.register('auto', () => ({
    label: '自动审查',
    badge: 'EXP',
    confirmation: {
      title: '确认启用自动审查（实验）？',
      description: '自动审查不使用沙箱。',
      acknowledgeLabel: '我已了解这些风险，并愿意继续',
      confirmLabel: '启用自动审查',
    },
  }))
  return registry
}

function mount(fixture: ReturnType<typeof derivedFixture>) {
  const { controller, confirmations, registry } = fixture
  const confirm = (preset: string) => confirmations.ask({ preset, target: 'default' })
  const cancelConfirmation = () => {
    confirmations.cancel(request => request.target === 'default')
  }
  const hostProps = {
    usePendingConfirmation: bindSnapshotSelector(confirmations.pending),
    usePermissionModes: bindSnapshotSelector(registry.store),
    usePermissionSkip: bindSnapshotSelector(confirmations.skipState),
    renderSlot: () => null,
    confirm: (remember: boolean) => { confirmations.confirm(remember) },
    cancel: () => { confirmations.cancel() },
    t: tAccess,
  } as never as PermissionConfirmationHostProps
  return render(
    <>
      <PermissionRow
        {...runtime}
        load={() => controller.load()}
        select={(preset, options) => controller.select(preset, options)}
        confirm={confirm}
        cancelConfirmation={cancelConfirmation}
        usePermission={bindSnapshotSelector(controller.store)}
        usePermissionModes={bindSnapshotSelector(registry.store)}
        usePendingConfirmation={bindSnapshotSelector(confirmations.pending)}
        t={t}
      />
      <PermissionConfirmationHost {...hostProps} />
    </>,
  )
}

describe('PermissionRow', () => {
  it('loads the descriptor, renders dynamic registry modes including Auto, and selects a new default', async () => {
    const mutate = vi.fn(() => Promise.resolve(ok(view('workspace-write', 1))))
    const fixture = derivedFixture({
      settings: {
        describe: () => Promise.resolve(ok({ writable: true, hasDocument: false, namespaces: [view('read-only')] })),
        mutate,
      },
    })
    mount(fixture)
    const button = await screen.findByRole('button', { name: '仅可查看' })
    expect(button.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getAllByRole('menuitem').map(item => item.textContent))
      .toEqual(['仅可查看', '工作区内修改', '完全权限', '自动审查EXP'])
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => { expect(button.getAttribute('aria-expanded')).toBe('false') })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(button)
    fireEvent.click(screen.getByRole('menuitem', { name: '仅可查看' }))
    expect(mutate).not.toHaveBeenCalled()
    fireEvent.click(button)
    fireEvent.click(screen.getByRole('menuitem', { name: '工作区内修改' }))
    await screen.findByRole('button', { name: '工作区内修改' })
    expect(mutate).toHaveBeenCalledOnce()
  })

  it('saves full access directly, without a confirmation dialog', async () => {
    const mutate = vi.fn(() => Promise.resolve(ok(view('danger-full-access', 1))))
    mount(derivedFixture({
      settings: {
        describe: () => Promise.resolve(ok({ writable: true, hasDocument: false, namespaces: [view('read-only')] })),
        mutate,
      },
    }))
    fireEvent.click(await screen.findByRole('button', { name: '仅可查看' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '完全权限' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => {
      expect(mutate).toHaveBeenCalledExactlyOnceWith('permission', [{ op: 'set', path: ['defaultPreset'], value: 'danger-full-access' }], 0)
    })
  })

  it('requires explicit acknowledgement and combines defaultPreset with skipConfirmations in one revision-checked mutation', async () => {
    let revision = 0
    let savedDefault = 'read-only'
    let savedSkips: string[] = []
    const mutate = vi.fn((_ns: string, ops: Array<{ op: 'set'; path: string[]; value: string | string[] }>, expectedRevision: number) => {
      if (expectedRevision !== revision) {
        return Promise.resolve({
          ok: false as const,
          error: new RemoteError('settings/conflict', 'stale revision', {
            ns: 'permission', expected: expectedRevision, actual: revision,
          }),
        })
      }
      for (const edit of ops) {
        if (edit.path[0] === 'defaultPreset') savedDefault = edit.value as string
        if (edit.path[0] === 'skipConfirmations') savedSkips = edit.value as string[]
      }
      revision += 1
      return Promise.resolve(ok(view(savedDefault, revision, savedSkips)))
    })
    const fixture = derivedFixture({
      settings: {
        describe: () => Promise.resolve(ok({ writable: true, hasDocument: true, namespaces: [view(savedDefault, revision, savedSkips)] })),
        mutate,
      },
    })
    mount(fixture)
    fireEvent.click(await screen.findByRole('button', { name: '仅可查看' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '自动审查 EXP' }))
    expect(mutate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog', { name: '确认启用自动审查（实验）？' })).toBeNull()

    // Confirm Auto with "Don't remind me next time" checked: ONE atomic mutation with both edits.
    fireEvent.click(screen.getByRole('button', { name: '仅可查看' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '自动审查 EXP' }))
    const dialog = screen.getByRole('dialog', { name: '确认启用自动审查（实验）？' })
    const enable = screen.getByRole('button', { name: '启用自动审查' })
    expect((enable as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox', { name: '我已了解这些风险，并愿意继续' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '下次不再提醒' }))
    fireEvent.click(enable)
    await waitFor(() => { expect(mutate).toHaveBeenCalledTimes(1) })
    expect(mutate).toHaveBeenLastCalledWith(
      'permission',
      [
        { op: 'set', path: ['defaultPreset'], value: 'auto' },
        { op: 'set', path: ['skipConfirmations'], value: ['auto'] },
      ],
      0,
    )
    expect(dialog.isConnected).toBe(false)
    expect(screen.queryByRole('alert')).toBeNull()

    fireEvent.click(await screen.findByRole('button', { name: '自动审查' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '工作区内修改' }))
    await waitFor(() => { expect(mutate).toHaveBeenCalledTimes(2) })

    // Re-selecting Auto now skips confirmation because skipConfirmations was persisted atomically.
    fireEvent.click(await screen.findByRole('button', { name: '工作区内修改' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '自动审查 EXP' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => { expect(mutate).toHaveBeenCalledTimes(3) })
    // Passing rememberSkip when already skipped omits a redundant skipConfirmations edit.
    await fixture.controller.select('auto', { rememberSkip: true })
    expect(mutate).toHaveBeenLastCalledWith(
      'permission',
      [{ op: 'set', path: ['defaultPreset'], value: 'auto' }],
      3,
    )
  })

  it('shows the Host names when no mode is registered and disables a mode that lacks its required warning', async () => {
    const mutate = vi.fn()
    const fixture = derivedFixture({
      settings: {
        describe: () => Promise.resolve(ok({ writable: true, hasDocument: false, namespaces: [view('read-only')] })),
        mutate,
      },
    }, false)
    mount(fixture)
    fireEvent.click(await screen.findByRole('button', { name: 'Read Only' }))
    const auto = screen.getByRole<HTMLButtonElement>('menuitem', { name: 'Auto' })
    expect(auto.disabled).toBe(true)
    expect(screen.getByRole<HTMLButtonElement>('menuitem', { name: 'Danger Full Access' }).disabled).toBe(false)
    // The controller refuses the switch as well, so the row saves nothing.
    expect(await fixture.confirmations.ask({ preset: 'auto', target: 'default' })).toEqual({ confirmed: false, remember: false })
    expect(mutate).not.toHaveBeenCalled()
  })

  it('saves the displayed fallback when the saved default is no longer offered', async () => {
    let saved = 'auto'
    const mutate = vi.fn((_ns: string, ops: Array<{ value: string }>) => {
      saved = ops[0]!.value
      return Promise.resolve(ok(view(saved, 1)))
    })
    const fixture = derivedFixture({
      settings: {
        describe: () => Promise.resolve(ok({ writable: true, hasDocument: true, namespaces: [view(saved)] })),
        mutate,
      },
    }, true, BUILT_IN)
    mount(fixture)
    // Auto is saved but not offered, so the row shows the catalog's own default.
    const button = await screen.findByRole('button', { name: '仅可查看' })
    fireEvent.click(button)
    fireEvent.click(screen.getByRole('menuitem', { name: '仅可查看' }))
    await waitFor(() => {
      expect(mutate).toHaveBeenCalledExactlyOnceWith('permission', [{ op: 'set', path: ['defaultPreset'], value: 'read-only' }], 0)
    })
    await waitFor(() => { expect(fixture.controller.store.getSnapshot().savedValue).toBe('read-only') })
    fireEvent.click(button)
    fireEvent.click(screen.getByRole('menuitem', { name: '仅可查看' }))
    await Promise.resolve()
    expect(mutate).toHaveBeenCalledOnce()
  })

  it('hides an unavailable namespace and disables a read-only provider', async () => {
    const absent = derivedFixture({
      settings: {
        describe: () => Promise.resolve(ok({ writable: true, hasDocument: false, namespaces: [] })),
        mutate: vi.fn(),
      },
    })
    const rendered = mount(absent)
    await waitFor(() => { expect(rendered.container.textContent).toBe('') })
    rendered.unmount()

    const readonly = derivedFixture({
      settings: {
        describe: () => Promise.resolve(ok({ writable: false, hasDocument: false, namespaces: [view('read-only')] })),
        mutate: vi.fn(),
      },
    })
    mount(readonly)
    expect((await screen.findByRole('button', { name: '仅可查看' })).hasAttribute('disabled')).toBe(true)
  })

  it('shows loading and a contained write error', async () => {
    const describe = Promise.withResolvers<ReturnType<typeof ok<{
      writable: boolean
      namespaces: SettingsNamespaceView[]
    }>>>()
    const fixture = derivedFixture({
      settings: {
        describe: () => describe.promise,
        mutate: () => Promise.resolve({
          ok: false as const,
          error: new RemoteError('settings/conflict', 'changed elsewhere', {
            ns: 'permission', expected: 1, actual: 2,
          }),
        }),
      },
    })
    mount(fixture)
    expect((await screen.findByRole('button', { name: '加载中' })).hasAttribute('disabled')).toBe(true)
    describe.resolve(ok({ writable: true, hasDocument: false, namespaces: [view('read-only')] }))
    const button = await screen.findByRole('button', { name: '仅可查看' })
    fireEvent.click(button)
    fireEvent.click(screen.getByRole('menuitem', { name: '工作区内修改' }))
    expect((await screen.findByRole('alert')).textContent).toBe('changed elsewhere')
  })
})
