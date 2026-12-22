// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { CapabilityItemView, CapabilityListValue } from '@deepseek-ai/dsh-api-remotes/client'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, StaticRemoteAccess, TestRemote, usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import * as settings from '@deepseek-ai/dsh-client-ui-settings/client'
import type { SettingsSectionViewProps } from '@deepseek-ai/dsh-client-ui-settings/client'
import { LibraryPanel, type LibraryPanelProps } from '../src/client/LibraryPanel.tsx'
import { LibraryPanelIcon } from '../src/client/LibraryPanelIcon.tsx'
import { installLibrary, LIBRARY_PANEL_ID } from '../src/client/library-panel.ts'
import {
  librarySettingsPagesSource, resolveLibraryPage, type LibraryPageId, type LibrarySettingsPage,
} from '../src/client/library-pages.ts'
import { item, libraryBench, settled } from './library-fixture.client.ts'

usePinnedBrowserLanguages('en-US')
beforeEach(() => { localStorage.clear() })
afterEach(cleanup)

const ITEMS: readonly CapabilityItemView[] = [
  item('skill', 'pdf'), item('skill', 'slides'), item('skill', 'notes'), item('mcp', 'github'),
]

async function bench(allowed: boolean) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SlotRegistry).await()
  new StaticRemoteAccess(ctx, () => allowed)
  ctx.provide('locale', new LocaleRuntime(ctx))
  const value: CapabilityListValue = { items: ITEMS, installTargets: [], remoteIcons: false, autoUpdate: false }
  const list = vi.fn(() => Promise.resolve({ ok: true as const, value }))
  new TestRemote(ctx, { capabilityLibrary: { list } })
  ctx.provide('workspaces', { list: createSnapshotStore<WorkspaceSnapshot>({
    items: [], archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null,
  }) })
  await ctx.plugin(settings).await()
  const slots = ctx.get('slots') as SlotRegistry
  slots.register({
    name: 'root',
    children: {
      'main': { kind: 'keyed', scope: 'root' },
      'sidebar.panellist': { kind: 'list', scope: 'root' },
      'settings.section': { kind: 'list', scope: 'root' },
    },
  } as never, () => null)
  const fork = ctx.plugin({ inject: ['slots', 'locale'], apply: installLibrary })
  await fork.await()
  return { ctx, slots, fork }
}

describe('library panel registration', () => {
  it('adds the Library entry between Plugins and Automations and its page while the Host lists the library', async () => {
    const { slots } = await bench(true)
    const [entry] = slots.entries('sidebar.panellist')
    expect(entry?.options.id).toBe(LIBRARY_PANEL_ID)
    expect(entry?.options.order).toBeGreaterThan(0)
    expect(entry?.options.order).toBeLessThan(10)
    expect(resolveSlotLabel(entry?.options.label)).toBe('Library')
    expect(entry?.component).toBe(LibraryPanelIcon)
    expect(slots.entries('main').map(main => [main.options.key, main.component])).toEqual([[LIBRARY_PANEL_ID, LibraryPanel]])
  })

  it('removes the entry and the page when the plugin is disposed', async () => {
    const { slots, fork } = await bench(true)
    await fork.dispose()
    expect(slots.entries('sidebar.panellist')).toEqual([])
    expect(slots.entries('main')).toEqual([])
  })

  it('registers nothing without access to the library listing', async () => {
    const { slots } = await bench(false)
    expect(slots.entries('sidebar.panellist')).toEqual([])
    expect(slots.entries('main')).toEqual([])
  })

  it('lists the registered prompt template and scenario kit settings pages in rail order with their own titles', async () => {
    const { ctx, slots } = await bench(true)
    const source = librarySettingsPagesSource(ctx)
    expect(source.getSnapshot()).toEqual([])
    const listener = vi.fn()
    const off = source.subscribe(listener)
    const removeKits = slots.register({ name: 'settings.section', id: 'scenario-kits', label: () => 'Scenario kits' }, () => null)
    slots.register({ name: 'settings.section', id: 'models', label: () => 'Models' }, () => null)
    slots.register({ name: 'settings.section', id: 'prompt-presets', label: () => 'Prompt templates' }, () => null)
    await vi.waitFor(() => { expect(listener).toHaveBeenCalled() })
    expect(source.getSnapshot()).toEqual([{ id: 'prompt-presets', label: 'Prompt templates' }, { id: 'scenario-kits', label: 'Scenario kits' }])
    removeKits()
    expect(source.getSnapshot()).toEqual([{ id: 'prompt-presets', label: 'Prompt templates' }])
    off()
  })
})

describe('library page', () => {
  const PAGES: readonly LibrarySettingsPage[] = [{ id: 'prompt-presets', label: 'Prompt templates' }]

  async function setup(stored: LibraryPageId = 'skill', settingsPages: readonly LibrarySettingsPage[] = PAGES) {
    const bench = libraryBench({ items: ITEMS })
    const page = createSnapshotStore<LibraryPageId>(stored)
    const openPage = vi.fn((next: LibraryPageId) => { page.set(next) })
    const renderSettings = vi.fn((props: SettingsSectionViewProps) => (
      <button type="button" onClick={props.close}>{`settings page ${props.id}`}</button>
    ))
    const renderFactorySlot = ((name: string, factoryProps: SettingsSectionViewProps) =>
      (name === 'settings.section.view' ? renderSettings(factoryProps) : null)) as LibraryPanelProps['renderFactorySlot']
    const props = {
      ...bench.props, openPage,
      usePage: bindSnapshotSelector(page),
      useSettingsPages: bindSnapshotSelector(createSnapshotStore(settingsPages)),
      renderFactorySlot,
    } as LibraryPanelProps
    render(<LibraryPanel {...props} />)
    await act(settled)
    return { host: bench.host, openPage, renderSettings }
  }

  it('shows each kind with its count in the rail and lists the selected kind', async () => {
    const { host } = await setup()
    expect(host.list).toHaveBeenCalledTimes(1)
    const rail = screen.getByRole('navigation', { name: 'Library sections' })
    expect(within(rail).getByRole('heading', { level: 1, name: 'Library' })).toBeTruthy()
    const skills = within(rail).getByRole('button', { name: /^Skills\s*3$/ })
    expect(skills.getAttribute('aria-current')).toBe('page')
    expect(within(rail).getByRole('button', { name: /^MCP servers\s*1$/ }).getAttribute('aria-current')).toBeNull()
    expect(screen.getByRole('heading', { level: 2, name: /^Skills\s*3$/ })).toBeTruthy()
  })

  it('switches between kinds from the rail', async () => {
    const { openPage } = await setup()
    fireEvent.click(screen.getByRole('button', { name: /^MCP servers\s*1$/ }))
    expect(openPage).toHaveBeenCalledWith('mcp')
    expect(screen.getByRole('heading', { level: 2, name: /^MCP servers\s*1$/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^MCP servers\s*1$/ }).getAttribute('aria-current')).toBe('page')
  })

  it('opens a listed settings page in place and returns to the Skills when it closes', async () => {
    const { renderSettings } = await setup()
    const rail = screen.getByRole('navigation', { name: 'Library sections' })
    expect(within(rail).getByRole('heading', { level: 2, name: 'Templates and kits' })).toBeTruthy()
    fireEvent.click(within(rail).getByRole('button', { name: 'Prompt templates' }))
    expect(renderSettings).toHaveBeenCalledWith(expect.objectContaining({ id: 'prompt-presets' }))
    fireEvent.click(screen.getByRole('button', { name: 'settings page prompt-presets' }))
    expect(screen.getByRole('heading', { level: 2, name: /^Skills\s*3$/ })).toBeTruthy()
  })

  it('leaves the settings group out when no listed settings page is registered', async () => {
    await setup('prompt-presets', [])
    expect(screen.queryByRole('heading', { name: 'Templates and kits' })).toBeNull()
    expect(screen.getByRole('heading', { level: 2, name: /^Skills\s*3$/ })).toBeTruthy()
  })
})

describe('library page ids', () => {
  it('shows the Skills for a stored id that names neither a kind nor a listed settings page', () => {
    expect(resolveLibraryPage('mcp', [])).toEqual({ kind: 'capability', capability: 'mcp' })
    expect(resolveLibraryPage('scenario-kits', [{ id: 'scenario-kits', label: 'Scenario kits' }])).toEqual({ kind: 'settings', id: 'scenario-kits' })
    expect(resolveLibraryPage('scenario-kits', [])).toEqual({ kind: 'capability', capability: 'skill' })
  })
})
