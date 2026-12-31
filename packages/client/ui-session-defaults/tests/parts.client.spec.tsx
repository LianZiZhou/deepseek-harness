// @vitest-environment jsdom
/** 资源库编辑器里的三个部件：套装的聊天框、“默认用于”和“最终结果”。 */
import { useState, type ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector, RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { withTarget, type DefaultsTarget } from '@deepseek-ai/dsh-session-defaults/resolve'
import type { SessionDefaultsPreview, SessionDefaultsSettings, SessionDefaultsView } from '@deepseek-ai/dsh-session-defaults/types'
import { FinalResult, type FinalResultProps } from '../src/client/FinalResult.tsx'
import { KitComposer, type KitComposerProps } from '../src/client/KitComposer.tsx'
import { NO_NAMES, type ItemNames } from '../src/client/names.ts'
import { FinalResultController } from '../src/client/result-store.ts'
import type { FinalResultInput, KitComposerValues } from '../src/client/slot-contract.ts'
import { createDefaultTargets } from '../src/client/targets-store.ts'
import type { WorkspaceTitles } from '../src/client/use-catalog.ts'
import { Targets, type TargetsProps } from '../src/client/Targets.tsx'
import { UsedBy, type UsedByProps } from '../src/client/UsedBy.tsx'
import { answerOf, APP, BIG, catalogProps, copy, FLASH, FRONT, hostOf, IDLE, MODELS, NOTES, PRO, SITE, viewOf } from './fixture.client.tsx'

afterEach(cleanup)

const NAMES: ItemNames = {
  ...NO_NAMES,
  kits: new Map([['deploy', 'Deploy'], ['review', 'Review']]),
  promptPresets: new Map([['a11y', 'Accessibility'], ['tone', 'Tone']]),
}
const REVIEW: DefaultsTarget = { kind: 'kit', id: 'review' }
const A11Y: DefaultsTarget = { kind: 'prompt-preset', id: 'a11y' }
const button = (name: string | RegExp): HTMLElement => screen.getByRole('button', { name })
const pick = (name: string | RegExp): void => { fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name })) }

describe('composer of a kit', () => {
  function open(initial: KitComposerValues, inherited: KitComposerValues = {}, patch: Partial<KitComposerProps> = {}) {
    const onChange = vi.fn<(values: KitComposerValues) => void>()
    const confirmPermission = vi.fn(() => Promise.resolve(true))
    function Host(): ReactNode {
      const [values, setValues] = useState(initial)
      const change = (next: KitComposerValues): void => {
        onChange(next)
        setValues(next)
      }
      const props = {
        ...catalogProps(), values, inherited, disabled: false, confirmPermission, onChange: change, ...patch,
      } as KitComposerProps
      return <KitComposer {...props} />
    }
    render(<Host />)
    return { onChange, confirmPermission }
  }
  const field = (name: 'agentPreset' | 'permission' | 'model' | 'reasoningEffort', value: string): HTMLElement =>
    button(copy('field.named', { field: copy(`label.${name}`), value }))

  it('sets a value and goes back to inheriting', () => {
    const { onChange } = open({}, { agentPreset: 'chat' })
    fireEvent.click(field('agentPreset', 'Chat'))
    pick('Standard')
    expect(onChange).toHaveBeenLastCalledWith({ agentPreset: 'standard' })
    fireEvent.click(field('agentPreset', 'Standard'))
    pick(/^Inherit/)
    expect(onChange).toHaveBeenLastCalledWith({})
  })

  it('hides effort when the model has none', () => {
    open({})
    expect(button(new RegExp(`^${copy('label.reasoningEffort')}`))).toBeTruthy()
    fireEvent.click(button(new RegExp(`^${copy('label.model')}`)))
    pick(/^Flash/)
    expect(screen.queryByRole('button', { name: new RegExp(copy('label.reasoningEffort')) })).toBeNull()
  })

  it('writes a permission only after it is confirmed', async () => {
    const { onChange, confirmPermission } = open({})
    confirmPermission.mockResolvedValueOnce(false)
    fireEvent.click(button(new RegExp(`^${copy('label.permission')}`)))
    pick(/Auto/)
    await waitFor(() => { expect(confirmPermission).toHaveBeenCalledWith('auto') })
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.click(button(new RegExp(`^${copy('label.permission')}`)))
    pick(/Auto/)
    await waitFor(() => { expect(onChange).toHaveBeenCalledWith({ permission: 'auto' }) })
  })

  it('adds opening text after that of the included kits, or replaces it', () => {
    const { onChange } = open({}, { startText: { mode: 'append', text: 'From another kit' } })
    expect(screen.getByText('From another kit')).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Mine' } })
    fireEvent.click(button(copy('stack.append')))
    pick(copy('stack.replace'))
    expect(onChange).toHaveBeenLastCalledWith({ startText: { mode: 'replace', text: 'Mine' } })
    expect(screen.queryByText('From another kit')).toBeNull()
    fireEvent.click(button(copy('stack.replace')))
    pick(copy('stack.append'))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '' } })
    expect(onChange).toHaveBeenLastCalledWith({})
  })

  it('refuses edits while it is disabled', () => {
    open({ agentPreset: 'chat', model: PRO }, {}, { disabled: true })
    expect(field('agentPreset', 'Chat')).toHaveProperty('disabled', true)
    expect(screen.getByRole('textbox')).toHaveProperty('disabled', true)
  })
})

describe('default for', () => {
  async function open(item: DefaultsTarget, view: SessionDefaultsView = viewOf(), patch: Partial<TargetsProps> = {}) {
    const bench = hostOf(view)
    const editor = createDefaultTargets(bench.ctx).service.edit(item.kind, item.id)
    await vi.waitFor(() => { expect(editor.store.getSnapshot().status).not.toBe('loading') })
    const useTargets = bindSnapshotSelector(editor.store)
    const reload = vi.fn(() => { void editor.revert() })
    const useNames = bindSnapshotSelector(createSnapshotStore(NAMES))
    const catalog = catalogProps()
    const loadNames = vi.fn()
    function Host(): ReactNode {
      const targets = useTargets(value => value)
      return (
        <Targets {...{
          ...catalog, useNames, loadNames, targets, disabled: false, onChange: editor.change, onReload: reload, ...patch,
        } as TargetsProps} />
      )
    }
    render(<Host />)
    return { ...bench, editor, reload, draft: () => editor.store.getSnapshot().draft as SessionDefaultsSettings }
  }

  it('picks several layers from one grouped menu', async () => {
    const { draft } = await open(A11Y)
    expect(screen.getByText(copy('targets.none'))).toBeTruthy()
    fireEvent.click(button(copy('targets.add')))
    for (const name of ['Global', 'Front', 'App', 'DeepSeek', /^Flash/]) pick(name)
    const added = { promptPresets: { mode: 'append', items: ['a11y'] } }
    expect(draft()).toMatchObject({
      user: added, groups: { [FRONT]: added }, workspaces: { [APP]: added },
      providers: { deepseek: { defaults: added, models: { flash: added } } },
    })
    pick('Global')
    expect(draft().user).toEqual({})
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(button(copy('targets.remove', { layer: 'Front' })))
    expect(draft().groups).toEqual({})
  })

  it('searches a long menu by the names of layers, providers, and models', async () => {
    const model = (id: string, name: string) => ({ id, name })
    const groups = [
      { id: 'router', name: 'Open Router', models: [...Array.from({ length: 12 }, (_, index) => model(`m${index}`, `Model ${index}`)), model('vendor/opus-5', 'Opus')] },
      { id: 'direct', name: 'Direct', models: [model('opus', 'Opus'), model('haiku', 'Haiku')] },
    ]
    const useModels = bindSnapshotSelector(createSnapshotStore({ ...MODELS, value: { ...MODELS.value!, groups } }))
    const { draft } = await open(REVIEW, viewOf(), { useModels })
    fireEvent.click(button(copy('targets.add')))
    const search = (value: string): void => { fireEvent.change(screen.getByRole('searchbox', { name: copy('targets.search') }), { target: { value } }) }
    const rows = (): string[] => screen.queryAllByRole('menuitem').map(row => row.textContent)
    search('direct')
    expect(rows()).toEqual(['Direct', 'OpusDirect', 'Haiku'])
    for (const kind of ['provider', 'model'] as const) expect(within(screen.getByRole('menu')).getByText(copy(`layer.${kind}`))).toBeTruthy()
    expect(within(screen.getByRole('menu')).queryByText(copy('layer.workspace'))).toBeNull()
    search('vendor/opus')
    expect(rows()).toEqual(['OpusOpen Router'])
    search('notes')
    expect(rows()).toEqual(['Notes'])
    pick('Notes')
    expect(draft().workspaces).toEqual({ [NOTES]: { kit: 'review' } })
    search('nothing like this')
    expect(rows()).toEqual([])
    expect(screen.getByText(copy('targets.searchEmpty'))).toBeTruthy()
    // 再次打开时从完整的列表开始。
    fireEvent.click(button(copy('targets.add')))
    fireEvent.click(button(copy('targets.add')))
    expect(rows()).toContain('Global')
  })

  it('shows a short menu without a search field', async () => {
    await open(REVIEW, viewOf({}, { groups: [] }), { useWorkspaceTitles: catalogProps({ items: [] }).useWorkspaceTitles })
    fireEvent.click(button(copy('targets.add')))
    expect(screen.queryByRole('searchbox')).toBeNull()
  })

  it('warns that a layer switches from another kit', async () => {
    await open(REVIEW, viewOf({
      user: { kit: 'deploy' }, groups: { [FRONT]: { kit: 'review' }, [IDLE]: { kit: '' } }, workspaces: { [APP]: { kit: 'gone' } },
    }))
    fireEvent.click(button(copy('targets.add')))
    for (const name of ['Global', 'Idle', 'App']) pick(name)
    for (const [layer, kit] of [['Global', 'Deploy'], ['Idle', copy('kit.none')], ['App', 'gone']] as const) {
      expect(screen.getByText(copy('targets.replacesKit', { layer, kit }))).toBeTruthy()
      expect(screen.getByRole('img', { name: copy('targets.instead', { kit }) })).toBeTruthy()
    }
    expect(screen.queryByRole('button', { name: copy('stack.combine') })).toBeNull()
  })

  it('says what replacing drops', async () => {
    const { draft } = await open(A11Y, viewOf({ user: { promptPresets: { mode: 'append', items: ['a11y'] } } }))
    fireEvent.click(button(copy('stack.combine')))
    pick(copy('stack.replace'))
    expect(draft().user.promptPresets).toEqual({ mode: 'replace', items: ['a11y'] })
    expect(screen.getByText(copy('targets.replacesPrompts', { layer: 'Global' }))).toBeTruthy()
  })

  it('offers no edits without a writable store', async () => {
    await open(A11Y, viewOf({ user: { promptPresets: { mode: 'append', items: ['a11y'] } } }, { writable: false }))
    expect(screen.queryByRole('button', { name: copy('targets.add') })).toBeNull()
    expect(screen.queryByRole('button', { name: copy('targets.remove', { layer: 'Global' }) })).toBeNull()
    expect(button(copy('stack.combine'))).toHaveProperty('disabled', true)
  })

  it('removes the default set by the deployment', async () => {
    const onRemove = vi.fn()
    await open(A11Y, viewOf(), { builtin: { onRemove } })
    fireEvent.click(button(copy('targets.remove', { layer: copy('targets.builtin') })))
    expect(onRemove).toHaveBeenCalledOnce()
  })

  it('reloads after a change made elsewhere, and after a failed read', async () => {
    const { editor, elsewhere, reload, host } = await open(REVIEW)
    act(() => { editor.change(settings => withTarget(settings, { kind: 'user' }, REVIEW)) })
    elsewhere({ user: { permission: 'write' } })
    await act(async () => { await editor.save('review') })
    expect(screen.getByText(copy('targets.conflict'))).toBeTruthy()
    fireEvent.click(button(copy('reload')))
    await waitFor(() => { expect(screen.queryByText(copy('targets.conflict'))).toBeNull() })
    cleanup()
    host.failure = new RemoteError('session-defaults/read-only', 'offline', { reason: '' })
    const failing = createDefaultTargets(hostOf(viewOf()).ctx).service.edit('kit', 'review').store.getSnapshot()
    render(<Targets {...{
      ...catalogProps(), useNames: bindSnapshotSelector(createSnapshotStore(NAMES)), loadNames: vi.fn(), disabled: false,
      onChange: editor.change, onReload: reload, targets: { ...failing, status: 'error' },
    } as TargetsProps} />)
    fireEvent.click(button(copy('retry')))
    expect(reload).toHaveBeenCalledTimes(2)
  })
})

describe('marks of a list row', () => {
  function open(item: DefaultsTarget, view: SessionDefaultsView | null, workspaces?: WorkspaceTitles) {
    const saved = createSnapshotStore({ view })
    const load = vi.fn()
    const injected = { ...catalogProps(workspaces), item, load, useSaved: bindSnapshotSelector(saved) } as UsedByProps
    const { container } = render(<UsedBy {...injected} />)
    return { container, load, saved }
  }

  it('shows the first layer, counts the others, and follows the saved settings', () => {
    const { container, load, saved } = open(REVIEW, null)
    expect(load).toHaveBeenCalledOnce()
    expect(container.innerHTML).toBe('')
    act(() => { saved.set({ view: viewOf({ groups: { [FRONT]: { kit: 'review' } }, workspaces: { [NOTES]: { kit: 'review' } } }) }) })
    const both = screen.getByRole('img', { name: copy('field.named', { field: copy('targets'), value: 'Front, Notes' }) })
    expect(both.textContent).toBe('Front+1')
    act(() => { saved.set({ view: viewOf({ workspaces: { [NOTES]: { kit: 'review' } } }) }) })
    expect(screen.getByRole('img').textContent).toBe('Notes')
    act(() => { saved.set({ view: viewOf({ user: { kit: 'deploy' } }) }) })
    expect(container.innerHTML).toBe('')
  })

  it('names the default workspace in the language of the page', () => {
    const workspaces = { items: [{ workspaceId: APP, title: 'default-workspace' }] }
    open(REVIEW, viewOf({ workspaces: { [APP]: { kit: 'review' } } }), workspaces)
    expect(screen.getByRole('img').textContent).toBe('Default workspace')
  })

  it('shows the layers that add a prompt preset', () => {
    open(A11Y, viewOf({ user: { promptPresets: { mode: 'append', items: ['tone', 'a11y'] } } }))
    expect(screen.getByRole('img').textContent).toBe('Global')
  })
})

describe('final result', () => {
  const KIT: FinalResultInput['draft'] = {
    kind: 'kit', id: 'review',
    document: { name: 'Front review', permission: 'write', reasoningEffort: 'low', startText: { mode: 'append', text: 'List the problems' } },
  }
  const PRESET: FinalResultInput['draft'] = { kind: 'prompt-preset', id: 'a11y', document: { name: 'Accessible UI', rules: [] } }

  async function open(options: {
    readonly draft?: FinalResultInput['draft']
    readonly view?: SessionDefaultsView
    readonly answer?: Partial<SessionDefaultsPreview> | ((value: SessionDefaultsPreview) => SessionDefaultsPreview)
    readonly current?: typeof APP
    readonly unsaved?: boolean
    readonly workspaces?: WorkspaceTitles
    /** 各层读不到。 */
    readonly unread?: boolean
    readonly change?: (settings: SessionDefaultsSettings) => SessionDefaultsSettings
  } = {}) {
    const { draft = KIT, view = viewOf(), answer = {}, current, unsaved = false, change, workspaces, unread = false } = options
    const bench = hostOf(view)
    if (unread) bench.host.failure = new RemoteError('session-defaults/read-only', 'offline', { reason: '' })
    bench.preview.mockImplementation((request) => {
      const value = answerOf(bench.host.view, request)
      return Promise.resolve({ ok: true, value: typeof answer === 'function' ? answer(value) : { ...value, ...answer } })
    })
    const editor = createDefaultTargets(bench.ctx).service.edit(draft.kind, unsaved ? undefined : draft.id)
    if (change !== undefined) {
      await vi.waitFor(() => { expect(editor.store.getSnapshot().status).toBe('ready') })
      editor.change(change)
    }
    const controller = new FinalResultController(bench.ctx)
    const useTargets = bindSnapshotSelector(editor.store)
    const injected = {
      ...catalogProps(workspaces),
      useNames: bindSnapshotSelector(createSnapshotStore(NAMES)), useResult: bindSnapshotSelector(controller.store),
      loadNames: vi.fn(), currentWorkspace: () => current,
      show: (request) => { controller.show(request) }, retry: () => { controller.refresh() }, close: () => { controller.close() },
    } as Partial<FinalResultProps>
    function Host(): ReactNode {
      const targets = useTargets(value => value)
      return <FinalResult {...{ ...injected, draft, targets } as FinalResultProps} />
    }
    const page = render(<Host />)
    await waitFor(() => { expect(controller.store.getSnapshot().status).toBe('ready') })
    return { ...bench, ...page, editor, controller, asked: () => bench.preview.mock.calls.at(-1)?.[0] }
  }
  const value = (field: 'agentPreset' | 'permission' | 'model' | 'reasoningEffort', text: string): HTMLElement =>
    button(copy('field.named', { field: copy(`label.${field}`), value: text }))

  it('shows a kit without targets as if it were picked by hand', async () => {
    const { asked } = await open({ current: APP })
    expect(asked()).toMatchObject({ kit: 'review', workspaceId: APP })
    expect(value('permission', 'Write')).toHaveProperty('disabled', true)
    expect(screen.getByText('Front review')).toBeTruthy()
    expect(screen.getByText('List the problems')).toBeTruthy()
    const marks = screen.getAllByLabelText(new RegExp(copy('source.kit', { layer: copy('layer.session') })))
    expect(marks.length).toBeGreaterThan(2)
  })

  it('starts where the kit applies, and follows the picked workspace and model', async () => {
    const { asked } = await open({ view: viewOf({ groups: { [FRONT]: { kit: 'review' } } }), current: NOTES })
    expect(asked()).toMatchObject({ workspaceId: APP })
    expect(asked()).not.toHaveProperty('kit')
    fireEvent.pointerEnter(value('permission', 'Write'))
    fireEvent.pointerLeave(value('permission', 'Write'))
    fireEvent.focus(value('permission', 'Write'))
    fireEvent.click(button(copy('preview.workspace', { name: 'App' })))
    pick('Notes')
    await waitFor(() => { expect(asked()).toMatchObject({ workspaceId: NOTES }) })
    await waitFor(() => { expect(screen.getByText(copy('notCovered.kit', { place: 'Notes' }))).toBeTruthy() })
    fireEvent.click(button(copy('preview.model')))
    pick(/^Big/)
    await waitFor(() => { expect(asked()).toMatchObject({ route: BIG }) })
    fireEvent.click(button(new RegExp(`^${copy('preview.model')}`)))
    pick(copy('preview.follow'))
    await waitFor(() => { expect(asked()).not.toHaveProperty('route') })
  })

  it.each([
    ['a workspace', { workspaces: { [SITE]: { kit: 'review' } } }, { workspaceId: SITE }],
    ['a model', { providers: { deepseek: { models: { flash: { kit: 'review' } } } } }, { route: FLASH }],
    ['a provider', { providers: { deepseek: { defaults: { kit: 'review' } } } }, { route: PRO }],
    ['a provider without models', { providers: { bare: { defaults: { kit: 'review' } } } }, { workspaceId: APP }],
  ])('starts at %s that uses the kit', async (_name, settings, expected) => {
    const { asked } = await open({ view: viewOf(settings) })
    expect(asked()).toMatchObject(expected)
  })

  it('sends a new item under the id it will be saved with', async () => {
    const { asked } = await open({ unsaved: true, change: settings => withTarget(settings, { kind: 'user' }, { kind: 'kit', id: ':unsaved' }) })
    expect(asked()?.settings?.user).toEqual({ kit: 'review' })
  })

  it('names the layer that uses another kit', async () => {
    const view = viewOf({ user: { kit: 'review' }, groups: { [FRONT]: { kit: 'deploy' } } }, { kits: { deploy: { promptTemplates: [] } } })
    await open({ view, current: APP })
    expect(screen.getByText(copy('notUsed', { layer: 'Front', kit: 'Deploy' }))).toBeTruthy()
    cleanup()
    await open({ view: viewOf({ user: { kit: 'review' }, groups: { [FRONT]: { kit: '' } } }), current: APP })
    expect(screen.getByText(copy('notUsed', { layer: 'Front', kit: copy('kit.none') }))).toBeTruthy()
    cleanup()
    await open({ view: viewOf({ user: { kit: 'review' }, groups: { [FRONT]: { kit: 'odd' } } }, { kits: { odd: { promptTemplates: [] } } }), current: APP })
    expect(screen.getByText(copy('notUsed', { layer: 'Front', kit: 'odd' }))).toBeTruthy()
  })

  it('explains every value that was not applied', async () => {
    const sources = [{ scope: { kind: 'user' } as const }]
    await open({ answer: { skipped: [
      { field: 'kit', value: 'review', sources, reason: 'missing-referent', missing: [{ kind: 'skill', name: 'lint' }, { kind: 'mcp', name: 'docs' }], message: '' },
      { field: 'kit', value: 'gone', sources: [], reason: 'not-stored', message: '' },
      { field: 'promptPresets', value: 'tone', sources, reason: 'not-stored', message: '' },
      { field: 'promptPresets', value: 'old', sources, reason: 'not-stored', message: '' },
      { field: 'model', value: 'deepseek/flash', sources, reason: 'unanswered', message: '' },
      { field: 'permission', value: 'locked', sources, reason: 'unavailable', message: '' },
    ] } })
    const shown = (reason: 'not-stored' | 'missing-referent' | 'unavailable' | 'unanswered', params: Record<string, string>): void => {
      expect(screen.getByText((_text, node) => node?.firstChild?.textContent === copy(`skipped.${reason}`, params) && node.tagName === 'SPAN')).toBeTruthy()
    }
    shown('missing-referent', { field: 'Kit', value: 'Front review', names: 'lint, docs' })
    shown('not-stored', { field: 'Kit', value: 'gone' })
    shown('not-stored', { field: 'Prompt presets', value: 'Tone' })
    shown('not-stored', { field: 'Prompt presets', value: 'old' })
    shown('unanswered', { field: 'Model', value: 'Flash' })
    shown('unavailable', { field: 'Permission', value: 'Locked' })
  })

  it('shows what the session gets when it differs from the layers', async () => {
    await open({ answer: (value) => {
      const { agentPreset: _mode, ...session } = value.session
      return { ...value, session: { ...session, permission: 'ask', model: FLASH, startText: '' }, promptPresets: { active: [], dropped: [] } }
    } })
    expect(value('permission', 'Ask')).toBeTruthy()
    expect(value('model', 'Flash')).toBeTruthy()
    expect(screen.getByText(copy('prompts.none'))).toBeTruthy()
  })

  it('lists the items of the kit that are off or not trusted', async () => {
    await open({ answer: value => ({ ...value, ...value.kit === undefined ? {} : {
      kit: { ...value.kit, disabled: [{ kind: 'skill', name: 'lint' }], untrusted: ['docs'] },
    } }) })
    expect(screen.getByText(copy('kit.disabled', { names: 'lint' }))).toBeTruthy()
    expect(screen.getByText(copy('kit.untrusted', { names: 'docs' }))).toBeTruthy()
  })

  it('orders prompt presets, and says who decided each capability', async () => {
    const skills = Array.from({ length: 9 }, (_, index) => `skill-${index}`)
    const item = { scope: 'global', present: true } as const
    await open({ draft: PRESET, answer: {
      promptPresets: {
        active: [
          { id: 'a11y', reasons: [{ kind: 'match' }, { kind: 'layer', scope: { kind: 'user' }, via: 'review' }] },
          { id: 'odd', reasons: [{ kind: 'match' }] }, { id: 'base', reasons: [{ kind: 'default' }] }, { id: 'none', reasons: [] },
        ],
        dropped: [{ id: 'tone', reasons: [{ kind: 'default' }], cause: 'replaced' }],
      },
      capabilities: [
        ...skills.map(name => ({ ...item, kind: 'skill' as const, name, enabled: true, decidedBy: { by: 'default' as const } })),
        { ...item, kind: 'mcp', name: 'browser', enabled: false, decidedBy: { by: 'library' } },
        { ...item, kind: 'mcp', name: 'files', enabled: true, decidedBy: { by: 'project-file' } },
        { ...item, kind: 'mcp', name: 'docs', enabled: true, decidedBy: { by: 'shared' } },
        { ...item, kind: 'mcp', name: 'local', enabled: true, decidedBy: { by: 'private' } },
        { ...item, kind: 'mcp', name: 'search', enabled: true, decidedBy: { by: 'kit', kit: 'review' } },
        { ...item, kind: 'mcp', name: 'old', enabled: true, decidedBy: { by: 'kit', kit: 'gone' } },
      ] as SessionDefaultsPreview['capabilities'] & object,
    } })
    expect(screen.getByText('Accessible UI')).toBeTruthy()
    expect(screen.getByText(copy('prompts.count', { count: 4 }))).toBeTruthy()
    expect(screen.getByRole('img', { name: `${copy('reason.match')}, ${copy('source.from', { layer: 'Kit · Global' })}` })).toBeTruthy()
    expect(screen.getByRole('img', { name: `${copy('reason.default')}, ${copy('reason.replaced')}` })).toBeTruthy()
    for (const by of ['library', 'project-file', 'shared', 'private'] as const) expect(screen.getByRole('img', { name: copy(`decided.${by}`) })).toBeTruthy()
    for (const kit of ['Review', 'gone']) expect(screen.getByRole('img', { name: copy('decided.kit', { kit }) })).toBeTruthy()
    expect(screen.queryByText('skill-8')).toBeNull()
    fireEvent.click(button(copy('resource.more', { name: 'Skills', count: 1 })))
    expect(screen.getByText('skill-8')).toBeTruthy()
    fireEvent.click(button(copy('resource.less', { name: 'Skills' })))
    expect(screen.queryByText('skill-8')).toBeNull()
  })

  it('says why a prompt preset is not used', async () => {
    const targeted = viewOf({ groups: { [FRONT]: { promptPresets: { mode: 'append', items: ['a11y'] } } } })
    const reasons = [{ kind: 'match' as const }]
    await open({ draft: PRESET, view: targeted, answer: { promptPresets: { active: [], dropped: [{ id: 'a11y', reasons, cause: 'exclusive' }] } } })
    expect(screen.getByText(copy('reason.exclusive'))).toBeTruthy()
    cleanup()
    await open({
      draft: PRESET, view: targeted,
      answer: { capabilities: [], promptPresets: { active: [{ id: 'tone', reasons }], dropped: [] } },
    })
    expect(screen.getByText(copy('notCovered.promptPreset', { place: 'App' }))).toBeTruthy()
    expect(screen.getAllByText(copy('resource.none'))).toHaveLength(2)
    expect(screen.getByText('Tone')).toBeTruthy()
    cleanup()
    await open({ draft: PRESET })
    expect(screen.queryByText(/isn’t covered/)).toBeNull()
  })

  it('still answers when the layers cannot be read and there is no workspace', async () => {
    const { asked } = await open({ draft: PRESET, unread: true, workspaces: { items: [] }, answer: { skipped: [
      { field: 'promptPresets', value: 'a11y', sources: [], reason: 'not-stored', message: '' },
    ] } })
    expect(asked()).toEqual({ draftPromptPreset: { id: 'a11y', document: PRESET.document } })
    expect(value('permission', 'Ask')).toBeTruthy()
    expect(screen.getByText(copy('skipped.not-stored', { field: 'Prompt presets', value: 'Accessible UI' }))).toBeTruthy()
  })

  it('keeps the last result after a failure, and asks again', async () => {
    const { controller, preview } = await open()
    preview.mockResolvedValueOnce({ ok: false, error: new RemoteError('session-defaults/read-only', 'offline', { reason: '' }) })
    act(() => { controller.refresh() })
    await waitFor(() => { expect(screen.getByText(copy('result.failed', { reason: 'offline' }))).toBeTruthy() })
    expect(value('permission', 'Write')).toBeTruthy()
    fireEvent.click(button(copy('retry')))
    await waitFor(() => { expect(screen.queryByText(copy('result.failed', { reason: 'offline' }))).toBeNull() })
    act(() => { controller.store.set({ status: 'loading', value: null, answered: null, error: null }) })
    expect(screen.getByRole('status', { name: copy('loading') })).toBeTruthy()
    act(() => { controller.store.set({ status: 'error', value: null, answered: null, error: null }) })
    expect(screen.queryByRole('status', { name: copy('loading') })).toBeNull()
  })
})
