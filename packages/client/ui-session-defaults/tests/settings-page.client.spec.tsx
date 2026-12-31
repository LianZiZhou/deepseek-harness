// @vitest-environment jsdom
/** 设置里的“聊天框预设”页：只编辑全局层，其他层在资源库里编辑；两页共用一份草稿。 */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { APP, capability, copy, FRONT, IDLE, renderPage, viewOf } from './fixture.client.tsx'

afterEach(cleanup)

const button = (name: string | RegExp): HTMLElement => screen.getAllByRole('button', { name })[0]!

describe('composer presets in Settings', () => {
  it('shows and edits only the global layer', async () => {
    const page = await renderPage(viewOf({ user: { permission: 'write' }, workspaces: { [APP]: { permission: 'auto' } } }), { settings: true, current: APP })
    expect(screen.queryByRole('radio')).toBeNull()
    fireEvent.click(button('Permission: Write'))
    await act(async () => {
      fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Ask' }))
      await Promise.resolve()
    })
    expect(page.draft().user).toEqual({ permission: 'ask' })
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Hello' } })
    expect(page.draft().user.startText).toEqual({ mode: 'append', text: 'Hello' })
    fireEvent.click(button(copy('save')))
    await waitFor(() => { expect(screen.queryByRole('button', { name: copy('save') })).toBeNull() })
    expect(page.host.view.settings.workspaces).toEqual({ [APP]: { permission: 'auto' } })
  })

  it('counts the layers that set something and opens them in the Library', async () => {
    const page = await renderPage(viewOf({
      groups: { [FRONT]: { permission: 'auto' } },
      providers: { deepseek: { defaults: { permission: 'ask' }, models: { pro: { permission: 'ask' }, flash: { permission: 'ask' } } } },
    }), {
      settings: true,
      extras: { items: [capability('docs')], layers: { groups: { [IDLE]: { skills: { docs: 'off' }, mcp: {} } } } },
    })
    const open = button(copy('layers.open'))
    expect([...open.querySelectorAll('span > span')].map(({ textContent }) => textContent)).toEqual(['2', '', '1', '2'])
    fireEvent.click(open)
    expect(page.close).toHaveBeenCalledOnce()
    expect(page.openLibrary).toHaveBeenCalledOnce()
  })

  it('shows and saves the unsaved changes of the Library page', async () => {
    const page = await renderPage(viewOf(), { settings: true, extras: { items: [capability('docs')] } })
    act(() => { page.switches.edit({ kind: 'group', groupId: FRONT }, () => ({ skills: { docs: 'off' }, mcp: {} })) })
    expect(screen.getByText(copy('unsaved', { count: 1 }))).toBeTruthy()
    fireEvent.click(button(copy('save')))
    await waitFor(() => { expect(screen.queryByRole('button', { name: copy('save') })).toBeNull() })
    expect(page.host.layers.groups).toEqual({ [FRONT]: { skills: { docs: 'off' }, mcp: {} } })
  })

  it('says that it is view only, that nothing is set, and that a model is gone', async () => {
    await renderPage(viewOf({}, { writable: false }), { settings: true })
    expect(screen.getByText(copy('readOnly'))).toBeTruthy()
    cleanup()
    await renderPage(viewOf(), { settings: true })
    expect(screen.getByText(copy('empty'))).toBeTruthy()
    cleanup()
    await renderPage(viewOf({ user: { model: { provider: 'deepseek', model: 'gone' } } }), { settings: true })
    expect(screen.getByText(copy('missing', { model: 'gone', fallback: 'DeepSeek-Pro' }))).toBeTruthy()
  })

  it('edits every layer itself when the Library has no page for them', async () => {
    await renderPage(viewOf(), { settings: 'alone' })
    expect(screen.getByRole('radio', { name: 'Workspace' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: copy('layers.open') })).toBeNull()
  })
})
