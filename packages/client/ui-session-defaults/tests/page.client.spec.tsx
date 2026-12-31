// @vitest-environment jsdom
/** 用户看到和操作的设置页：在预览里改值、看来源、换层、调整次序、保存。 */
import { act, cleanup, createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import { DEFAULT_ORDER } from '@deepseek-ai/dsh-session-defaults/resolve'
import { APP, BASELINE, BIG, copy, FRONT, NOTES, PRO, renderPage, SITE, viewOf } from './fixture.client.tsx'

afterEach(cleanup)

/** 同名的按钮里，聊天框的控件排在层列表的单元格之前。 */
const button = (name: string | RegExp): HTMLElement => screen.getAllByRole('button', { name })[0]!
const items = (): HTMLElement[] => within(screen.getByRole('menu')).getAllByRole('menuitem')
const pickItem = (name: string | RegExp): void => { fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name })) }
const pickLayer = (name: string): void => { fireEvent.click(screen.getByRole('radio', { name })) }
const layerNames = (): string[] => screen.getAllByRole('listitem').map(row => row.getAttribute('aria-label') ?? '')
const row = (name: string): HTMLElement => screen.getByRole('listitem', { name })
const grip = (name: string): HTMLElement => within(row(name)).getByLabelText(copy('order.move', { layer: name }))
const announced = (): string[] => screen.getAllByRole('status').map(({ textContent }) => textContent)

/** 把一层拖到另一行的上半边或下半边。 */
function dragOver(from: string, to: string, side: 'before' | 'after'): (type: 'dragOver' | 'drop') => void {
  const dataTransfer = { effectAllowed: '', dropEffect: '', setData: () => {}, setDragImage: () => {} }
  fireEvent.dragStart(grip(from), { dataTransfer })
  return (type) => {
    const event = createEvent[type](row(to), { dataTransfer })
    Object.defineProperty(event, 'clientY', { value: side === 'before' ? -1 : 1 })
    fireEvent(row(to), event)
  }
}

describe('page states', () => {
  it('shows placeholders until the first read answers, and a retry when it fails', async () => {
    const page = await renderPage(viewOf())
    expect(page.load).toHaveBeenCalledOnce()
    act(() => { page.controller.store.set({ status: 'loading', view: null, draft: null, dirty: false, saving: false, problem: null }) })
    expect(screen.getByLabelText(copy('loading'))).toBeTruthy()
    act(() => { page.controller.store.set({ status: 'error', view: null, draft: null, dirty: false, saving: false, problem: null }) })
    fireEvent.click(button(copy('retry')))
    expect(page.load).toHaveBeenCalledTimes(2)
  })

  it('says what a click does while nothing is set', async () => {
    const page = await renderPage(viewOf())
    expect(screen.getByText(copy('empty'))).toBeTruthy()
    act(() => { page.controller.edit(settings => ({ ...settings, user: { permission: 'write' } })) })
    expect(screen.queryByText(copy('empty'))).toBeNull()
  })

  it('is view only without a writable settings service', async () => {
    await renderPage(viewOf({ user: { permission: 'write', startText: { mode: 'append', text: 'Hello' } } }, { writable: false }))
    expect(screen.getByText(copy('readOnly'))).toBeTruthy()
    expect(button(/^Session mode: Standard/)).toHaveProperty('disabled', true)
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(within(button(copy('field.named', { field: 'Opening text', value: 'From Global' })).parentElement!).getByText('Hello')).toBeTruthy()
    expect(screen.queryByRole('button', { name: copy('more') })).toBeNull()
    expect(screen.queryByText(copy('empty'))).toBeNull()
  })

  it('shows the composer placeholder where nothing can be written and nothing is set', async () => {
    await renderPage(viewOf({}, { writable: false }))
    expect(screen.getByText(copy('composer.placeholder'))).toBeTruthy()
  })

  it('names the model that is gone and the one used instead', async () => {
    await renderPage(viewOf({ user: { model: { provider: 'deepseek', model: 'gone' } } }))
    expect(screen.getByText(copy('missing', { model: 'gone', fallback: 'DeepSeek-Pro' }))).toBeTruthy()
  })

  it('says which values the kit of a layer gives, and jumps to that layer', async () => {
    const kits = { review: { permission: 'write', reasoningEffort: 'low', promptTemplates: [] } }
    await renderPage(viewOf({ user: { permission: 'auto' }, groups: { [FRONT]: { kit: 'review' } } }, { kits }), { current: APP })
    expect(within(row('Front')).getByRole('button', { name: copy('value.kit', { value: 'Permission: Write' }) })).toBeTruthy()
    const source = button(copy('field.named', { field: 'Permission', value: copy('source.over', { layer: 'Kit · Front', layers: 'Global' }) }))
    fireEvent.click(source)
    pickItem(/^Kit · Front/)
    expect(screen.getByRole('radio', { name: 'Group' })).toHaveProperty('ariaChecked', 'true')
  })

  it('marks a value that is no longer available', async () => {
    await renderPage(viewOf({ user: { agentPreset: 'old', permission: 'write' }, workspaces: { [APP]: { permission: 'auto' } } }))
    expect(button(copy('field.named', { field: 'Session mode', value: copy('value.unusable', { value: 'Old' }) }))).toBeTruthy()
    const cells = within(row('Global'))
    expect(cells.getByRole('button', { name: `Session mode: ${copy('value.unusable', { value: 'Old' })}` })).toBeTruthy()
    expect(cells.getByRole('button', { name: `Permission: ${copy('value.overridden', { value: 'Write', layer: 'App' })}` })).toBeTruthy()
  })
})

describe('editing a layer', () => {
  it('writes a choice to the selected layer and inherits again', async () => {
    const page = await renderPage(viewOf())
    fireEvent.click(button('Session mode: Standard'))
    expect(items().map(({ textContent }) => textContent)).toEqual(['InheritStandard', 'Standard', 'Chat'])
    pickItem('Chat')
    expect(page.draft().user).toEqual({ agentPreset: 'chat' })
    fireEvent.click(button('Session mode: Chat'))
    pickItem(/^Inherit/)
    expect(page.draft().user).toEqual({})
  })

  it('asks for confirmation before a permission enters the draft', async () => {
    const page = await renderPage(viewOf())
    page.confirm.mockResolvedValueOnce(false)
    const choose = async (): Promise<void> => {
      fireEvent.click(button('Permission: Ask'))
      await act(async () => { pickItem(/^Auto/); await Promise.resolve() })
    }
    await choose()
    expect(page.confirm).toHaveBeenLastCalledWith('auto')
    expect(page.draft().user).toEqual({})
    await choose()
    expect(page.draft().user).toEqual({ permission: 'auto' })
    fireEvent.click(button('Permission: Auto'))
    pickItem(/^Inherit/)
    expect(page.draft().user).toEqual({})
    expect(page.confirm).toHaveBeenCalledTimes(2)
  })

  it('follows a newly chosen model instead of the assumed one', async () => {
    const page = await renderPage(viewOf())
    fireEvent.click(button(copy('preview.model')))
    pickItem('Flash')
    expect(button(`${copy('preview.model')}: Flash`)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Reasoning effort/ })).toBeNull()
    fireEvent.click(button('Model: Flash'))
    pickItem('Big')
    expect(page.draft().user).toEqual({ model: BIG })
    expect(button(copy('preview.model'))).toBeTruthy()
    fireEvent.click(button(/^Reasoning effort/))
    pickItem('High')
    expect(page.draft().user.reasoningEffort).toBe('high')
  })

  it('returns from an assumed model to the preset one', async () => {
    await renderPage(viewOf())
    fireEvent.click(button(copy('preview.model')))
    pickItem('Big')
    fireEvent.click(button(`${copy('preview.model')}: Big`))
    pickItem(copy('preview.follow'))
    expect(button(copy('preview.model'))).toBeTruthy()
  })

  it('offers no value for provider and model layers that they cannot set', async () => {
    await renderPage(viewOf())
    pickLayer('Provider')
    expect(button('Model: DeepSeek-Pro')).toHaveProperty('disabled', true)
    expect(button('Permission: Ask')).toHaveProperty('disabled', false)
  })

  it('writes opening text, clears it, and replaces the layers below', async () => {
    const page = await renderPage(viewOf({ user: { startText: { mode: 'append', text: 'Base' } } }))
    pickLayer('Workspace')
    const area = screen.getByRole('textbox', { name: 'Opening text' })
    fireEvent.change(area, { target: { value: 'Mine' } })
    expect(page.draft().workspaces).toEqual({ [APP]: { startText: { mode: 'append', text: 'Mine' } } })
    fireEvent.change(area, { target: { value: '' } })
    expect(page.draft().workspaces).toEqual({})
    fireEvent.click(button(copy('stack.append')))
    pickItem(copy('stack.append'))
    expect(page.draft().workspaces).toEqual({})
    fireEvent.click(button(copy('stack.append')))
    pickItem(copy('stack.replace'))
    expect(page.draft().workspaces).toEqual({ [APP]: { startText: { mode: 'replace', text: '' } } })
    expect(within(row('App')).getByText(copy('startText.cleared'))).toBeTruthy()
    fireEvent.change(area, { target: { value: 'Only' } })
    expect(page.draft().workspaces).toEqual({ [APP]: { startText: { mode: 'replace', text: 'Only' } } })
    fireEvent.click(button(copy('stack.replace')))
    pickItem(copy('stack.append'))
    expect(page.draft().workspaces).toEqual({ [APP]: { startText: { mode: 'append', text: 'Only' } } })
  })

  it('opens the layer behind a line of opening text', async () => {
    await renderPage(viewOf({ user: { startText: { mode: 'append', text: 'Base' } }, workspaces: { [APP]: { startText: { mode: 'append', text: 'App line' } } } }))
    fireEvent.click(button('Opening text: From App'))
    expect(screen.getByRole('radio', { name: 'Workspace' })).toHaveProperty('ariaChecked', 'true')
    expect(screen.getByRole('textbox')).toHaveProperty('value', 'App line')
  })
})

describe('sources and unused values', () => {
  const covered = { user: { permission: 'write', agentPreset: 'chat' }, workspaces: { [APP]: { permission: 'auto' } }, groups: { [FRONT]: { agentPreset: 'standard' } } }

  it('traces a value through its layers and opens one of them', async () => {
    await renderPage(viewOf(covered))
    fireEvent.click(button('Permission: From App, overriding Global'))
    expect(items().map(({ textContent }) => textContent)).toEqual(['AppAuto', 'GlobalWrite', 'DefaultAsk'])
    pickItem(/^App/)
    expect(screen.getByRole('radio', { name: 'Workspace' })).toHaveProperty('ariaChecked', 'true')
  })

  it('lists the unused values of the edited layer, opens the covering layer, and raises the edited one', async () => {
    const page = await renderPage(viewOf(covered))
    expect(screen.getByText(copy('unused', { count: 2 }))).toBeTruthy()
    fireEvent.click(button(copy('unused.raise')))
    expect(page.draft().order.at(-1)).toBe('user')
    expect(screen.queryByText(copy('unused', { count: 2 }))).toBeNull()
    expect(document.activeElement?.tagName).toBe('DIV')
    expect(announced()).toContain(copy('order.moved', { layer: 'Global', position: 1, count: 6 }))
    act(() => { void page.controller.revert() })
    fireEvent.click(button(/^AppPermission/))
    expect(screen.getByRole('radio', { name: 'Workspace' })).toHaveProperty('ariaChecked', 'true')
  })

  it('offers no raise while saving is impossible', async () => {
    await renderPage(viewOf(covered, { writable: false }))
    expect(screen.queryByRole('button', { name: copy('unused.raise') })).toBeNull()
  })

  it('lights the values of the layer under the pointer and the column of the control', async () => {
    const page = await renderPage(viewOf(covered))
    const lit = (): string[] => [...page.container.querySelectorAll<HTMLElement>('[data-field][data-lit]')].map(({ dataset }) => dataset.field ?? '')
    const cells = within(row('App')).getByRole('button', { name: 'App' }).parentElement!
    fireEvent.pointerEnter(cells)
    expect(lit()).toEqual(['permission'])
    fireEvent.pointerLeave(cells)
    expect(lit()).toEqual([])
    const seat = page.container.querySelector<HTMLElement>('[data-field="permission"]')!
    const column = (): string | null | undefined => page.container.querySelector('span[data-lit]:not([data-field])')?.textContent
    const draft = screen.getByRole('textbox').parentElement!.parentElement!
    for (const [target, name] of [[seat, 'Permission'], [draft, 'Opening']] as const) {
      fireEvent.pointerEnter(target)
      expect(column()).toContain(name)
      fireEvent.pointerLeave(target)
      expect(column()).toBeUndefined()
      fireEvent.focus(target)
      expect(column()).toContain(name)
      fireEvent.blur(target)
      expect(column()).toBeUndefined()
    }
  })

  it('opens a layer from its row or one of its values, but not the default layer', async () => {
    await renderPage(viewOf(covered))
    const checked = (): string | null | undefined => screen.getAllByRole('radio').find(({ ariaChecked }) => ariaChecked === 'true')?.textContent
    fireEvent.click(within(row('Front')).getByRole('button', { name: 'Front' }))
    expect(checked()).toBe('Group')
    fireEvent.click(within(row('App')).getByRole('button', { name: /^Permission/ }))
    expect(checked()).toBe('Workspace')
    fireEvent.click(within(row('Default')).getByRole('button', { name: /^Permission/ }))
    expect(checked()).toBe('Workspace')
  })
})

describe('where the preview is', () => {
  it('opens on the workspace of the main view, and on the first one without it', async () => {
    const page = await renderPage(viewOf(), { current: SITE })
    expect(button(copy('preview.workspace', { name: 'Site' }))).toBeTruthy()
    page.unmount()
    await renderPage(viewOf())
    fireEvent.click(button(copy('preview.workspace', { name: 'App' })))
    pickItem('Notes')
    expect(layerNames()).toEqual(['Pro', 'DeepSeek', 'Notes', 'Group', 'Global', 'Default'])
    fireEvent.pointerEnter(within(row('Group')).getByRole('button', { name: 'Group' }).parentElement!)
    expect(within(row('Group')).getByRole('button', { name: 'Group' })).toHaveProperty('disabled', true)
  })

  it('keeps an assumed model when the workspace changes', async () => {
    await renderPage(viewOf())
    fireEvent.click(button(copy('preview.model')))
    pickItem('Big')
    fireEvent.click(button(copy('preview.workspace', { name: 'App' })))
    pickItem('Notes')
    expect(button(`${copy('preview.model')}: Big`)).toBeTruthy()
  })

  it('edits another group, workspace, provider, or model', async () => {
    const page = await renderPage(viewOf())
    pickLayer('Group')
    fireEvent.click(button(/^Group/))
    pickItem('Idle')
    expect(layerNames()).toContain('Idle')
    pickLayer('Provider')
    fireEvent.click(button(/^Provider/))
    pickItem('Other')
    fireEvent.click(button('Session mode: Standard'))
    pickItem('Chat')
    pickLayer('Model')
    fireEvent.click(button(/^Model.*Big/))
    pickItem('DeepSeek-Pro')
    fireEvent.click(button(/^Session mode/))
    pickItem('Chat')
    expect(page.draft().providers).toEqual({ other: { defaults: { agentPreset: 'chat' } }, deepseek: { models: { pro: { agentPreset: 'chat' } } } })
  })

  it('picks the first group for a workspace that has none, and disables layers without objects', async () => {
    await renderPage(viewOf(), { current: NOTES })
    pickLayer('Group')
    expect(layerNames()).toContain('Front')
    cleanup()
    await renderPage(viewOf({}, { groups: [] }), { workspaces: { items: [] }, models: { value: null, status: 'loading', error: null } })
    expect(['Global', 'Group', 'Workspace'].map(name => screen.getByRole('radio', { name })).map(radio => radio.hasAttribute('disabled') || radio.ariaDisabled === 'true'))
      .toEqual([false, true, true])
    expect(screen.queryByRole('button', { name: /^Workspace for preview/ })).toBeNull()
  })
})

describe('priority', () => {
  const settings = { user: { permission: 'write' }, workspaces: { [APP]: { permission: 'auto' } } }

  it('previews the dragged order and applies it on drop', async () => {
    const page = await renderPage(viewOf(settings))
    for (const [side, to, order] of [
      ['before', 'App', ['default', 'group', 'workspace', 'user', 'provider', 'model']],
      ['after', 'Pro', ['default', 'group', 'workspace', 'provider', 'user', 'model']],
    ] as const) {
      const fire = dragOver('Global', to, side)
      expect(page.container.querySelector('[data-held]')).not.toBeNull()
      fire('dragOver')
      expect(button('Permission: Write')).toBeTruthy()
      expect(page.draft().order).toEqual(DEFAULT_ORDER)
      fire('drop')
      fireEvent.dragEnd(grip('Global'), { dataTransfer: {} })
      expect(page.draft().order).toEqual(order)
      expect(page.container.querySelector('[data-held]')).toBeNull()
      await act(async () => { await page.controller.revert() })
    }
  })

  it('moves a layer with the arrow keys and says where it is', async () => {
    const page = await renderPage(viewOf(settings))
    fireEvent.keyDown(grip('App'), { key: 'ArrowDown' })
    expect(layerNames()).toEqual(['Pro', 'DeepSeek', 'Front', 'App', 'Global', 'Default'])
    expect(announced()).toContain(copy('order.moved', { layer: 'App', position: 4, count: 6 }))
    fireEvent.click(button(copy('more')))
    pickItem(copy('order.restore'))
    expect(page.draft().order).toEqual(DEFAULT_ORDER)
  })
})

describe('saving', () => {
  it('saves and reverts through the bar at the bottom', async () => {
    const page = await renderPage(viewOf())
    expect(screen.queryByRole('button', { name: copy('save') })).toBeNull()
    act(() => { page.controller.edit(settings => ({ ...settings, user: { model: PRO } })) })
    fireEvent.click(button(copy('revert')))
    await waitFor(() => { expect(screen.queryByRole('button', { name: copy('save') })).toBeNull() })
    act(() => { page.controller.edit(settings => ({ ...settings, user: { model: BIG } })) })
    fireEvent.click(button(copy('save')))
    await waitFor(() => { expect(screen.queryByRole('button', { name: copy('save') })).toBeNull() })
    expect(page.host.view.settings.user).toEqual({ model: BIG })
    expect(BASELINE.model).toEqual(PRO)
  })

  it('explains a failed save', async () => {
    const page = await renderPage(viewOf())
    act(() => { page.controller.edit(settings => ({ ...settings, user: { permission: 'write' } })) })
    page.host.failure = new RemoteError('session-defaults/invalid', 'bad', { reason: 'order' })
    fireEvent.click(button(copy('save')))
    expect(await screen.findByText(copy('saveFailedReason', { reason: 'order' }))).toBeTruthy()
    page.host.failure = new RemoteError('gateway/internal', 'down', {})
    fireEvent.click(button(copy('save')))
    expect(await screen.findByText(copy('saveFailed'))).toBeTruthy()
  })

  it('keeps the edits after a conflict until the user reloads', async () => {
    const page = await renderPage(viewOf())
    act(() => { page.controller.edit(settings => ({ ...settings, user: { permission: 'write' } })) })
    page.elsewhere({ user: { permission: 'auto' } })
    fireEvent.click(button(copy('save')))
    expect(await screen.findByText(copy('conflict'))).toBeTruthy()
    expect(screen.getByText(copy('conflict.short'))).toBeTruthy()
    expect(button(copy('save'))).toHaveProperty('disabled', true)
    expect(button('Permission: Write')).toBeTruthy()
    fireEvent.click(button(copy('reload')))
    await waitFor(() => { expect(button('Permission: Auto')).toBeTruthy() })
  })
})
