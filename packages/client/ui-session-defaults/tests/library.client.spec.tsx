// @vitest-environment jsdom
/** 资源库的“新会话默认”页：套装、提示词预设、技能和 MCP 服务器，两部分一起保存，以及离开页面后保留的草稿。 */
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement, type ComponentProps } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import { LibraryDefaultsPage } from '../src/client/LibraryDefaultsPage.tsx'
import { APP, capability, copy, FRONT, IDLE, NOTES, renderPage, viewOf, type HostExtras } from './fixture.client.tsx'

afterEach(cleanup)

const button = (name: string | RegExp): HTMLElement => screen.getAllByRole('button', { name })[0]!
const pickItem = (name: string | RegExp): void => { fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name })) }
const pickLayer = (name: string): void => { fireEvent.click(screen.getByRole('radio', { name })) }
const row = (name: string): HTMLElement => screen.getByRole('listitem', { name })
const group = (name: string): HTMLElement => screen.getByRole('group', { name })
const chips = (name: string): string[] => within(group(name)).getAllByRole('switch').map(({ textContent }) => textContent)
const toggle = (name: string | RegExp): HTMLElement => screen.getByRole('switch', { name })
/** 表头里除了左上角以外的列数。 */
const columns = (page: { container: HTMLElement }): number => {
  const corner = within(page.container).getByText(copy('priority'))
  return (corner.parentElement as HTMLElement).children.length - 1
}

const KITS = { review: { permission: 'write', promptTemplates: [] }, old: { promptTemplates: [] } }
const EXTRAS: HostExtras = {
  kits: [{ kit: 'review', name: 'Code review', skills: ['lint'] }, { kit: 'old', name: 'Old kit', missing: ['pdf', 'xlsx'] }],
  prompts: [{ promptPreset: 'tone', name: 'Tone' }, { promptPreset: 'a11y', name: 'Accessibility' }, { promptPreset: 'off', name: 'Paused', enabled: false }],
  items: [
    capability('lint'), capability('docs'), capability('gone', { present: false, enabled: false }),
    capability('github', { kind: 'mcp' }), capability('local', { kind: 'mcp', scope: 'project', enabled: false }),
  ],
  servers: [{ name: 'local', trust: 'untrusted' }],
}

describe('rail entry', () => {
  it('draws an icon and no count', () => {
    const draw = (view: 'icon' | 'count'): string =>
      render(createElement(LibraryDefaultsPage, { t: copy, view } as ComponentProps<typeof LibraryDefaultsPage>)).container.innerHTML
    expect(draw('icon')).toContain('<svg')
    expect(draw('count')).toBe('')
  })
})

describe('kits', () => {
  it('sets a kit on a layer, shows what it gives there, and what cannot be used', async () => {
    const page = await renderPage(viewOf({}, { kits: KITS }), { extras: EXTRAS })
    pickLayer('Group')
    fireEvent.click(button(`Kit: ${copy('kit.none')}`))
    const missing = copy('kit.missing', { names: 'pdf, xlsx' })
    expect(within(screen.getByRole('menu')).getByRole('menuitem', { name: /Old kit/ }).textContent).toContain(missing)
    pickItem('Code review')
    expect(page.draft().groups).toEqual({ [FRONT]: { kit: 'review' } })
    expect(within(row('Front')).getByRole('button', { name: copy('value.kit', { value: 'Permission: Write' }) })).toBeTruthy()
    await waitFor(() => { expect(within(group('Skills')).getAllByRole('button', { name: copy('decided.kit', { kit: 'Code review' }) }).length).toBe(3) })
    expect(within(row('Front')).getByRole('button', { name: /^Skills: .*\+lint/ })).toBeTruthy()
    fireEvent.click(button('Kit: Code review'))
    pickItem(copy('kit.none'))
    expect(page.draft().groups).toEqual({ [FRONT]: { kit: '' } })
  })

  it('marks what the kit adds to the values that its layer sets itself', async () => {
    await renderPage(viewOf({ groups: { [FRONT]: { kit: 'tidy', promptPresets: { mode: 'append', items: ['tone'] } } } }, {
      kits: { tidy: { promptTemplates: ['a11y'] } },
    }), { extras: { ...EXTRAS, kits: [{ kit: 'tidy', name: 'Tidy' }] } })
    expect(within(row('Front')).getByRole('button', {
      name: `Prompt presets: Tone${copy('list.separator')}${copy('value.kit', { value: 'Accessibility' })}`,
    }).textContent).toContain('+1')
  })

  it('searches a long list of kits, and drops the search when the menu closes', async () => {
    const kits = Array.from({ length: 12 }, (_, index) => ({ kit: `k${index}`, name: `Kit number ${index}` }))
    const page = await renderPage(viewOf({}, { kits: Object.fromEntries(kits.map(({ kit }) => [kit, { promptTemplates: [] }])) }), {
      extras: { ...EXTRAS, kits },
    })
    fireEvent.click(button(`Kit: ${copy('kit.none')}`))
    fireEvent.change(screen.getByRole('searchbox', { name: copy('targets.search') }), { target: { value: 'number 11' } })
    expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map(({ textContent }) => textContent)).toEqual(['Kit number 11'])
    pickItem('Kit number 11')
    expect(page.draft().user).toEqual({ kit: 'k11' })
    fireEvent.click(button('Kit: Kit number 11'))
    expect(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Kit number 3' })).toBeTruthy()
  })

  it('names a value that the Host leaves out of the session', async () => {
    await renderPage(viewOf({ user: { permission: 'lost' } }), {
      extras: { ...EXTRAS, skipped: [{ field: 'permission', value: 'lost', reason: 'unavailable', sources: [{ scope: { kind: 'user' } }], message: '' }] },
    })
    expect(await screen.findByText(new RegExp(copy('skipped.unavailable', { value: 'lost', field: 'Permission' }).slice(0, 12)))).toBeTruthy()
  })

  it('counts a switch that the kit overrides as not used, and offers no move for it', async () => {
    await renderPage(viewOf({ workspaces: { [APP]: { kit: 'review' } } }, { kits: KITS }), {
      extras: {
        ...EXTRAS, layers: { workspaces: { [APP]: { skills: { lint: 'off', docs: 'on' }, mcp: {} } } },
        disabled: [{ kind: 'skill', name: 'lint' }],
      },
    })
    pickLayer('Workspace')
    // 套装重新打开了它，因此不说它已关闭。
    expect(screen.queryByText(copy('kit.disabled', { names: 'lint' }))).toBeNull()
    expect(screen.getByText(copy('unused', { count: 1 }))).toBeTruthy()
    fireEvent.click(button(/^Kit · App.*Skills/))
    expect(screen.getByRole('radio', { name: 'Workspace' })).toHaveProperty('ariaChecked', 'true')
  })
})

describe('prompt presets', () => {
  it('adds, combines or replaces, and removes the ones of a layer', async () => {
    const page = await renderPage(viewOf({ user: { promptPresets: { mode: 'append', items: ['tone'] } } }), { extras: EXTRAS })
    expect(screen.getByText(copy('prompts.count', { count: 1 }))).toBeTruthy()
    pickLayer('Workspace')
    fireEvent.click(button(copy('prompts.add')))
    pickItem('Accessibility')
    expect(page.draft().workspaces).toEqual({ [APP]: { promptPresets: { mode: 'append', items: ['a11y'] } } })
    await waitFor(() => { expect(screen.getByText(copy('prompts.count', { count: 2 }))).toBeTruthy() })
    fireEvent.click(within(group('Prompt presets')).getByRole('button', { name: copy('stack.combine') }))
    pickItem(copy('stack.replace'))
    expect(page.draft().workspaces).toEqual({ [APP]: { promptPresets: { mode: 'replace', items: ['a11y'] } } })
    fireEvent.click(button(copy('targets.remove', { layer: 'Accessibility' })))
    expect(page.draft().workspaces).toEqual({})
    await waitFor(() => { expect(screen.getByText(copy('prompts.count', { count: 1 }))).toBeTruthy() })
  })

  it('says why a preset of the layer does not run', async () => {
    const page = await renderPage(viewOf({ user: { promptPresets: { mode: 'append', items: ['off', 'lost', 'tone'] } } }), { extras: EXTRAS })
    await waitFor(() => { expect(screen.getByRole('note', { name: `Paused: ${copy('prompts.disabled')}` })).toBeTruthy() })
    expect(screen.getByRole('note', { name: `lost: ${copy('prompts.missing')}` })).toBeTruthy()
    fireEvent.click(button(copy('targets.remove', { layer: 'lost' })))
    expect(page.draft().user.promptPresets?.items).toEqual(['off', 'tone'])
  })
})

describe('skills and MCP servers', () => {
  it('switches items on a group and a workspace, and shows the layer that decides', async () => {
    const page = await renderPage(viewOf(), { extras: EXTRAS })
    expect(screen.queryByRole('group', { name: 'Skills' })).toBeNull()
    expect(group('Prompt presets')).toBeTruthy()
    pickLayer('Group')
    fireEvent.click(toggle('docs'))
    expect(page.drafted().groups).toEqual({ [FRONT]: { skills: { docs: 'off' }, mcp: {} } })
    await waitFor(() => { expect(toggle('docs')).toHaveProperty('ariaChecked', 'false') })
    pickLayer('Workspace')
    await waitFor(() => { expect(within(group('Skills')).getByRole('button', { name: copy('decided.group', { group: 'Front' }) })).toBeTruthy() })
    fireEvent.click(toggle('docs'))
    fireEvent.click(toggle('github'))
    expect(page.drafted().workspaces).toEqual({ [APP]: { skills: { docs: 'on' }, mcp: { github: 'off' } } })
    await waitFor(() => { expect(toggle('docs')).toHaveProperty('ariaChecked', 'true') })
    expect(within(row('App')).getByRole('button', { name: 'Skills: +docs' })).toBeTruthy()
    expect(within(row('Front')).getByRole('button', { name: /^Skills: −docs/ }).dataset.effect).toBe('overridden')
    fireEvent.click(button(copy('resource.inherit', { name: 'docs' })))
    expect(document.activeElement).toBe(toggle('docs'))
    expect(page.drafted().workspaces).toEqual({ [APP]: { skills: {}, mcp: { github: 'off' } } })
    fireEvent.click(await screen.findByRole('button', { name: copy('decided.group', { group: 'Front' }) }))
    expect(screen.getByRole('radio', { name: 'Group' })).toHaveProperty('ariaChecked', 'true')
  })

  it('does not turn on a missing skill or a project server without trust', async () => {
    const page = await renderPage(viewOf(), { extras: EXTRAS })
    pickLayer('Workspace')
    for (const [name, reason] of [['gone', 'item.missing'], ['local', 'item.untrusted']] as const) {
      const item = toggle(`${name}: ${copy(reason)}`)
      expect(item).toHaveProperty('ariaDisabled', 'true')
      fireEvent.click(item)
    }
    expect(page.switches.store.getSnapshot().dirty).toBe(false)
  })

  it('follows the order of group and workspace while it is dragged', async () => {
    await renderPage(viewOf(), {
      extras: { ...EXTRAS, layers: { groups: { [FRONT]: { skills: { docs: 'off' }, mcp: {} } }, workspaces: { [APP]: { skills: { docs: 'on' }, mcp: {} } } } },
    })
    pickLayer('Workspace')
    await waitFor(() => { expect(toggle('docs')).toHaveProperty('ariaChecked', 'true') })
    const dataTransfer = { effectAllowed: '', dropEffect: '', setData: () => {}, setDragImage: () => {} }
    fireEvent.dragStart(within(row('Front')).getByLabelText(copy('order.move', { layer: 'Front' })), { dataTransfer })
    const over = createEvent.dragOver(row('App'), { dataTransfer })
    Object.defineProperty(over, 'clientY', { value: -1 })
    fireEvent(row('App'), over)
    await waitFor(() => { expect(toggle('docs')).toHaveProperty('ariaChecked', 'false') })
  })

  it('shows eight items, the changed ones first, and searches a long expanded row', async () => {
    const items = Array.from({ length: 24 }, (_item, index) => capability(`skill-${String(index).padStart(2, '0')}`))
    await renderPage(viewOf(), { extras: { items, layers: { workspaces: { [APP]: { skills: { 'skill-20': 'off' }, mcp: {} } } } } })
    pickLayer('Workspace')
    expect(chips('Skills')).toHaveLength(8)
    expect(chips('Skills')[0]).toBe('skill-20')
    fireEvent.click(button(copy('resource.more', { name: 'Skills', count: 16 })))
    expect(chips('Skills')).toHaveLength(24)
    const search = screen.getByRole('searchbox', { name: copy('resource.search', { name: 'Skills' }) })
    fireEvent.change(search, { target: { value: 'skill-07' } })
    expect(chips('Skills')).toEqual(['skill-07'])
    fireEvent.change(search, { target: { value: 'nothing' } })
    expect(screen.getByText(copy('targets.searchEmpty'))).toBeTruthy()
    fireEvent.click(button(copy('resource.less', { name: 'Skills' })))
    expect(chips('Skills')).toHaveLength(8)
  })

  it('previews the own switches of a group that has no workspace', async () => {
    const page = await renderPage(viewOf(), { extras: EXTRAS })
    pickLayer('Group')
    fireEvent.click(button(/^Group/))
    pickItem('Idle')
    expect(screen.getByText(copy('group.empty'))).toBeTruthy()
    await waitFor(() => { expect(page.result.store.getSnapshot().answered?.workspaceId).toBeUndefined() })
    fireEvent.click(toggle('docs'))
    expect(page.drafted().groups).toEqual({ [IDLE]: { skills: { docs: 'off' }, mcp: {} } })
    expect(toggle('docs')).toHaveProperty('ariaChecked', 'false')
  })
})

describe('services that are not installed', () => {
  it('leaves out their columns and rows', async () => {
    const alone = await renderPage(viewOf())
    expect(columns(alone)).toBe(5)
    pickLayer('Workspace')
    expect(screen.queryByRole('group', { name: 'Skills' })).toBeNull()
    expect(screen.queryByRole('group', { name: 'Prompt presets' })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Kit/ })).toBeNull()
    cleanup()
    expect(columns(await renderPage(viewOf(), { extras: EXTRAS }))).toBe(9)
  })
})

describe('one draft', () => {
  const edits = (page: Awaited<ReturnType<typeof renderPage>>): void => {
    act(() => {
      page.controller.edit(settings => ({ ...settings, user: { permission: 'write' } }))
      page.switches.edit({ kind: 'workspace', workspaceId: APP }, () => ({ skills: { docs: 'off' }, mcp: { github: 'off' } }))
    })
  }

  it('counts, saves and reverts both parts together', async () => {
    const page = await renderPage(viewOf(), { extras: EXTRAS })
    edits(page)
    expect(screen.getByText(copy('unsaved', { count: 3 }))).toBeTruthy()
    fireEvent.click(button(copy('revert')))
    await waitFor(() => { expect(screen.queryByRole('button', { name: copy('save') })).toBeNull() })
    edits(page)
    fireEvent.click(button(copy('save')))
    await waitFor(() => { expect(screen.queryByRole('button', { name: copy('save') })).toBeNull() })
    expect(page.save.mock.invocationCallOrder[0]).toBeLessThan(page.saveLayers.mock.invocationCallOrder[0]!)
    expect(page.host.view.settings.user).toEqual({ permission: 'write' })
    expect(page.host.layers.workspaces).toEqual({ [APP]: { skills: { docs: 'off' }, mcp: { github: 'off' } } })
  })

  it('names the switches when only they were not saved, and keeps them for another attempt', async () => {
    const page = await renderPage(viewOf(), { extras: EXTRAS })
    edits(page)
    page.host.layersFailure = new RemoteError('gateway/internal', 'down', {})
    fireEvent.click(button(copy('save')))
    expect(await screen.findByText(copy('switches.failed'))).toBeTruthy()
    expect(page.host.view.settings.user).toEqual({ permission: 'write' })
    expect(screen.getByText(copy('unsaved', { count: 2 }))).toBeTruthy()
    page.host.layersFailure = undefined
    fireEvent.click(button(copy('save')))
    await waitFor(() => { expect(screen.queryByRole('button', { name: copy('save') })).toBeNull() })
  })

  it('reloads only the switches after they conflict', async () => {
    const page = await renderPage(viewOf(), { extras: EXTRAS })
    edits(page)
    page.host.layers = { ...page.host.layers, revision: 'elsewhere' as typeof page.host.layers.revision }
    fireEvent.click(button(copy('save')))
    expect(await screen.findByText(copy('switches.conflict'))).toBeTruthy()
    expect(screen.getByText(copy('switches.conflict.short'))).toBeTruthy()
    expect(button(copy('save'))).toHaveProperty('disabled', true)
    act(() => { page.controller.edit(settings => ({ ...settings, user: { permission: 'auto' } })) })
    fireEvent.click(button(copy('reload')))
    await waitFor(() => { expect(page.switches.store.getSnapshot()).toMatchObject({ dirty: false, problem: null }) })
    expect(page.draft().user).toEqual({ permission: 'auto' })
  })

  it('is still there, with the edited layer, after the page was left', async () => {
    const page = await renderPage(viewOf(), { extras: EXTRAS })
    pickLayer('Workspace')
    fireEvent.click(button(copy('preview.model')))
    pickItem('Flash')
    edits(page)
    act(() => { page.reopen() })
    expect(screen.getByRole('radio', { name: 'Workspace' })).toHaveProperty('ariaChecked', 'true')
    expect(button(`${copy('preview.model')}: Flash`)).toBeTruthy()
    expect(screen.getByText(copy('unsaved', { count: 3 }))).toBeTruthy()
  })

  it('clears the edited layer after asking', async () => {
    const page = await renderPage(viewOf({ workspaces: { [APP]: { permission: 'auto' }, [NOTES]: { permission: 'auto' } } }), {
      extras: { ...EXTRAS, layers: { workspaces: { [APP]: { skills: { docs: 'off' }, mcp: {} } } } },
    })
    pickLayer('Workspace')
    const ask = (): void => {
      fireEvent.click(button(copy('more')))
      pickItem(copy('clear', { layer: 'App' }))
    }
    ask()
    fireEvent.click(within(screen.getByRole('dialog', { name: copy('clear.title', { layer: 'App' }) })).getByText(copy('cancel')))
    expect(page.controller.store.getSnapshot().dirty).toBe(false)
    ask()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: copy('clear.confirm') }))
    expect(page.draft().workspaces).toEqual({ [NOTES]: { permission: 'auto' } })
    expect(page.switches.store.getSnapshot().changes).toEqual({ workspaces: { [APP]: { skills: {}, mcp: {} } } })
  })
})

describe('failed reads', () => {
  it('keeps the layers editable when the switches or the preview cannot be read', async () => {
    const page = await renderPage(viewOf(), { extras: EXTRAS })
    page.host.layersFailure = new RemoteError('gateway/internal', 'down', {})
    await act(async () => { await page.switches.load() })
    expect(screen.getByText(copy('switches.loadFailed'))).toBeTruthy()
    fireEvent.click(button(copy('retry')))
    expect(page.load).toHaveBeenCalledTimes(2)
    page.preview.mockResolvedValueOnce({ ok: false, error: new RemoteError('session-defaults/read-only', 'offline', { reason: '' }) })
    act(() => { page.result.refresh() })
    const failed = await screen.findByText(copy('result.failed', { reason: 'offline' }))
    fireEvent.click(within(failed.parentElement!).getByRole('button', { name: copy('retry') }))
    await waitFor(() => { expect(screen.queryByText(copy('result.failed', { reason: 'offline' }))).toBeNull() })
  })
})
