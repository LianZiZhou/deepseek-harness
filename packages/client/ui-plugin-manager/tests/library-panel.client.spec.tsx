// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, assert, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { CapabilityItemView, CapabilityListValue } from '@deepseek-ai/dsh-api-remotes/client'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, StaticRemoteAccess, TestRemote, usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import { LibraryKindPage, type LibraryKindPageProps } from '../src/client/LibraryKindPage.tsx'
import { LibraryPanel, type LibraryPanelProps } from '../src/client/LibraryPanel.tsx'
import { LibraryPanelIcon } from '../src/client/LibraryPanelIcon.tsx'
import { LibraryProject } from '../src/client/LibraryProjectMenu.tsx'
import { installLibrary, LIBRARY_PANEL_ID } from '../src/client/library-panel.ts'
import {
  libraryPagesSource, resolveLibraryPage, type LibraryKindPageFace, type LibraryPageEntry, type LibraryPageId, type LibraryPanelFace,
} from '../src/client/library-pages.ts'
import { APP, item, libraryBench, settled, translate } from './library-fixture.client.ts'

usePinnedBrowserLanguages('en-US')
beforeEach(() => { localStorage.clear() })
afterEach(cleanup)

const ITEMS: readonly CapabilityItemView[] = [
  item('skill', 'pdf'), item('skill', 'slides'), item('skill', 'notes'), item('mcp', 'github'),
]

async function bench(allowed: boolean, page?: string) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.use(SlotRegistry)
  new StaticRemoteAccess(ctx, () => allowed)
  ctx.provide('locale', new LocaleRuntime(ctx))
  const value: CapabilityListValue = { items: ITEMS, installTargets: [], remoteIcons: false, autoUpdate: false }
  const list = vi.fn(() => Promise.resolve({ ok: true as const, value }))
  const usage = vi.fn(() => Promise.resolve({ ok: true as const, value: { days: 30, items: [], unusedServers: [] } }))
  const configuredMcp = vi.fn(() => Promise.resolve({ ok: true as const, value: { available: false as const } }))
  const refused = vi.fn(() => Promise.resolve({ ok: false as const, error: { code: 'test/unavailable', message: 'unavailable' } }))
  const remote = new TestRemote(ctx, { capabilityLibrary: { list, usage, configuredMcp, projectMcp: refused, listSkillTrash: refused } })
  ctx.provide('workspaces', { list: createSnapshotStore<WorkspaceSnapshot>({
    items: [], archivedSessionIds: [], pinnedSessionIds: [],
    deletingSessionIds: [], capabilities: { sessionDelete: false }, state: 'idle', phase: 'ready', error: null,
  }) })
  const slots = ctx.get('slots') as SlotRegistry
  slots.register({
    name: 'root',
    children: {
      'main': { kind: 'keyed', scope: 'root' },
      'sidebar.panellist': { kind: 'list', scope: 'root' },
    },
  } as never, () => null)
  const fork = ctx.use({ inject: ['slots', 'locale'], apply: installLibrary })
  await fork
  if (page !== undefined) contribute(slots, page)
  return { ctx, slots, fork, list, remote }
}

/** Register a rail page as another plugin does. */
function contribute(slots: SlotRegistry, id: string, order = 20): () => void {
  return slots.register({ name: 'library.page', id, order, label: () => `Page ${id}` }, () => null)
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

  it('reads the chosen project again when the Host reports a changed layer', async () => {
    localStorage.setItem('dsh-plugin-manager-capability-library', JSON.stringify({ workspaceId: APP }))
    const { ctx, slots, list, remote } = await bench(true)
    const [page] = slots.entries('library.page')
    const face = (page!.inject as () => { ensure: () => void })()
    face.ensure()
    await settled()
    remote.emit('capability-library/changed', [])
    await settled()
    expect(list).toHaveBeenCalledTimes(2)
    await ctx.fiber.dispose()
    remote.emit('capability-library/changed', [])
    expect(list).toHaveBeenCalledTimes(2)
  })

  it('removes the entry and the page when the plugin is disposed', async () => {
    const { slots, fork } = await bench(true)
    await fork.dispose()
    expect(slots.entries('sidebar.panellist')).toEqual([])
    expect(slots.entries('main')).toEqual([])
  })

  it('lists its Skills and MCP servers pages with the Host listing, and follows the language', async () => {
    const { ctx, slots } = await bench(true, 'prompt-presets')
    const source = libraryPagesSource(ctx)
    expect(source.getSnapshot()).toEqual([
      { id: 'skill', label: 'Skills' }, { id: 'mcp', label: 'MCP servers' }, { id: 'prompt-presets', label: 'Page prompt-presets' },
    ])
    const listener = vi.fn()
    const off = source.subscribe(listener)
    ctx.locale.setLocale('zh')
    await vi.waitFor(() => { expect(source.getSnapshot()[0]).toEqual({ id: 'skill', label: '技能' }) })
    const again = source.getSnapshot()
    expect(source.getSnapshot()).toBe(again)
    contribute(slots, 'scenario-kits', 10)
    await vi.waitFor(() => { expect(source.getSnapshot().map(page => page.id)).toContain('scenario-kits') })
    expect(listener).toHaveBeenCalled()
    off()
  })

  it('keeps the entry while another plugin has a page, even without access to the library listing', async () => {
    const { slots } = await bench(false)
    expect(slots.entries('sidebar.panellist')).toEqual([])
    const remove = contribute(slots, 'prompt-presets')
    await vi.waitFor(() => { expect(slots.entries('sidebar.panellist').map(entry => entry.options.id)).toEqual([LIBRARY_PANEL_ID]) })
    expect(slots.entries('library.page').map(entry => entry.options.id)).toEqual(['prompt-presets'])
    remove()
    await vi.waitFor(() => { expect(slots.entries('sidebar.panellist')).toEqual([]) })
  })

  it('shares the selected project with the pages of other plugins', async () => {
    const { ctx, slots } = await bench(true)
    const heard = vi.fn()
    expect(ctx.librarySelection.workspaceId).toBeNull()
    onTestFinished(ctx.librarySelection.subscribe(heard))
    const [page] = slots.entries('library.page')
    assert(page?.inject)
    const injected: object = page.inject({} as never)
    const face = injected as LibraryKindPageFace
    face.setProject(APP)
    expect(heard).toHaveBeenCalled()
    expect(ctx.librarySelection.workspaceId).toBe(APP)
  })

  it('opens a registered page for another plugin and ignores an unknown one', async () => {
    const { ctx, slots } = await bench(true, 'prompt-presets')
    expect(ctx.libraryPages.open('prompt-presets')).toBe(false)
    const selectPanel = vi.fn()
    ctx.provide('layout', { selectPanel } as never)
    const [main] = slots.entries('main')
    assert(main?.inject)
    const injected: object = main.inject({} as never)
    const { hooks: { page } } = injected as LibraryPanelFace
    expect(ctx.libraryPages.open('missing')).toBe(false)
    expect(page.getSnapshot()).toBe('skill')
    expect(selectPanel).not.toHaveBeenCalled()
    expect(ctx.libraryPages.open('prompt-presets')).toBe(true)
    expect(page.getSnapshot()).toBe('prompt-presets')
    expect(selectPanel).toHaveBeenCalledExactlyOnceWith(LIBRARY_PANEL_ID)
  })

  it('keeps the selected page in local storage', async () => {
    const { slots } = await bench(true)
    const [main] = slots.entries('main')
    assert(main?.inject)
    const injected: object = main.inject({} as never)
    const face = injected as LibraryPanelFace
    expect(face.hooks.page.getSnapshot()).toBe('skill')
    face.openPage('mcp')
    expect(face.hooks.page.getSnapshot()).toBe('mcp')
    expect(localStorage.getItem('dsh-capability-library-page')).toContain('mcp')
  })
})

describe('library page', () => {
  const PAGES: readonly LibraryPageEntry[] = [
    { id: 'skill', label: 'Skills' }, { id: 'mcp', label: 'MCP servers' }, { id: 'prompt-presets', label: 'Prompt presets' },
  ]

  async function setup(stored: LibraryPageId = 'skill', pages = PAGES) {
    const bench = libraryBench({ items: ITEMS })
    const page = createSnapshotStore<LibraryPageId>(stored)
    const openPage = vi.fn((next: LibraryPageId) => { page.set(next) })
    const kindProps: object = bench.props
    // The renderer calls one entry's component; a kind's page is this package's own.
    const renderSlot = ((_name: string, { view }: { readonly view: 'icon' | 'count' | 'page' }, { only }: { readonly only: string }) =>
      only === 'skill' || only === 'mcp'
        ? <LibraryKindPage {...kindProps as LibraryKindPageProps} kind={only} view={view} />
        : <span>{`${view} of ${only}`}</span>) as LibraryPanelProps['renderSlot']
    const props = {
      t: translate, openPage, renderSlot,
      usePage: bindSnapshotSelector(page),
      usePages: bindSnapshotSelector(createSnapshotStore(pages)),
    } as LibraryPanelProps
    render(<LibraryPanel {...props} />)
    await act(settled)
    return { host: bench.host, openPage }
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

  it("groups another plugin's page after the kinds and shows it in place", async () => {
    await setup()
    const rail = screen.getByRole('navigation', { name: 'Library sections' })
    expect(within(rail).getAllByRole('heading', { level: 2 }).map(heading => heading.textContent)).toEqual(['Skills and MCP', 'Presets and kits'])
    fireEvent.click(within(rail).getByRole('button', { name: /^Prompt presets/ }))
    expect(screen.getByText('page of prompt-presets')).toBeTruthy()
  })

  it('leaves a group without pages out', async () => {
    await setup('prompt-presets', PAGES.slice(0, 2))
    expect(screen.queryByRole('heading', { name: 'Presets and kits' })).toBeNull()
    expect(screen.getByRole('heading', { level: 2, name: /^Skills\s*3$/ })).toBeTruthy()
  })

  it('shows an empty page while nothing is registered', async () => {
    await setup('skill', [])
    expect(screen.queryAllByRole('button')).toEqual([])
  })
})

describe('project menu of other pages', () => {
  it("chooses the Library's project", () => {
    const bench = libraryBench({ items: ITEMS })
    const { usePreferences, useWorkspaces, setProject } = bench.props
    render(<LibraryProject {...{ usePreferences, useWorkspaces, setProject, t: translate } as Parameters<typeof LibraryProject>[0]} />)
    fireEvent.click(screen.getByRole('button', { name: /All projects/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'app' }))
    expect(screen.getByRole('button', { name: /app/ })).toBeTruthy()
    expect(bench.face.hooks.preferences.getSnapshot().workspaceId).toBe(APP)
  })
})

describe('library page ids', () => {
  it('shows the first page for a stored id that is not registered', () => {
    const pages: readonly LibraryPageEntry[] = [{ id: 'skill', label: 'Skills' }, { id: 'scenario-kits', label: 'Scenario kits' }]
    expect(resolveLibraryPage('scenario-kits', pages)).toBe(pages[1])
    expect(resolveLibraryPage('mcp', pages)).toBe(pages[0])
    expect(resolveLibraryPage('mcp', [])).toBeUndefined()
  })
})
