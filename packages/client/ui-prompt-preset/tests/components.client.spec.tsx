// @vitest-environment jsdom
/**
 * The two surfaces, fed plain props: the task header's switcher and the
 * Library page with its list, its editor, and the preview.
 */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { PromptRule, PromptTemplateSelector } from '@deepseek-ai/dsh-prompt-presets/types'
import type { CanonicalModelId, ModelCatalogEntry } from '@deepseek-ai/dsh-api-remotes/client'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { PromptPresetSeat } from '../src/client/PromptPresetSeat.tsx'
import type { PromptPresetSeatProps } from '../src/client/PromptPresetSeat.tsx'
import { PresetsPage } from '../src/client/PresetsPage.tsx'
import type { PromptPresetPageProps } from '../src/client/PresetsPage.tsx'
import { PromptPresetPreview } from '../src/client/PromptPreview.tsx'
import type { ModelCatalogState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { ModelProviderGroup } from '@deepseek-ai/dsh-api-settings-controller/types'
import type { ModelsDevState, PromptPresetSeatState, PromptPresetPageState } from '../src/client/index.ts'
import { mintRuleKey } from '../src/client/preset-model.ts'
import { en } from '../src/client/locales.ts'
import type { DefaultTargetsState } from '@deepseek-ai/dsh-client-ui-session-defaults/client'

afterEach(cleanup)

const SESSION = SessionId('task')

/** The chip's accessible name: what it is, then what the task runs. */
const SEAT_NAME = new RegExp(`^${en['seat.label']}: `)

/** The runtime's own `{name}` substitution, so a test reads the shown text. */
function translate(key: keyof typeof en, params?: Record<string, unknown>): string {
  const template = en[key]
  return params === undefined
    ? template
    : template.replace(/\{(\w+)\}/g, (match, name: string) => name in params ? String(params[name]) : match)
}

const SEAT_READY: PromptPresetSeatState = {
  status: 'ready',
  options: [{ id: 'shout', name: 'Shout', enabled: true }, { id: 'terse', name: 'Terse', enabled: true }],
  switching: false,
  error: null,
}

const PAGE_READY: PromptPresetPageState = {
  status: 'ready',
  error: null,
  writable: true,
  protectedSections: [],
  rows: [
    { promptPreset: 'shipped', name: 'Shipped', rules: [], source: 'deployment', isDefault: true, enabled: true, order: 0, exclusive: false },
    {
      promptPreset: 'shout',
      name: 'Shout',
      rules: [{ kind: 'append', text: 'BE LOUD.' }],
      source: 'user',
      isDefault: false,
      enabled: true,
      order: 0,
      exclusive: false,
    },
  ],
  defaultId: 'shipped',
  busy: false,
  revision: 1,
  previewScope: 'stack',
  selectedId: null,
  draft: null,
  saving: false,
  saveError: null,
  saveConflict: false,
  pendingDelete: null,
  deleting: false,
  deleteRefused: null,
  layeredDefaults: false,
  targets: null,
  defaultDropped: false,
  targetsUnsaved: false,
  pendingSwitch: null,
  preview: {
    status: 'ready',
    error: null,
    baseline: [{ name: 'harness:identity', text: 'identity' }],
    sections: [{ name: 'harness:identity', text: 'identity' }],
    prompt: 'identity',
    baselinePrompt: 'identity',
    warnings: [],
    templates: ['shout'],
  },
  previewTask: 'Speed up the page',
  notice: null,
}

/** The open draft used by the editor tests. */
function draftOf(...rules: PromptPresetPageState['rows'][number]['rules']): PromptPresetPageState['draft'] {
  return {
    id: 'shout',
    name: 'Shout',
    description: '',
    rules: rules.map(rule => ({ key: mintRuleKey(), rule })),
    autoModels: '',
    autoScopes: ['main', 'subagent'],
    exclusive: false,
    match: [],
    revision: undefined,
    creating: false,
    dirty: true,
  }
}

function renderSeat(state: Partial<PromptPresetSeatState> = {}, overrides: Partial<PromptPresetSeatProps> = {}) {
  const store = createSnapshotStore<PromptPresetSeatState>({ ...SEAT_READY, ...state })
  const select = vi.fn(() => Promise.resolve())
  const toggle = vi.fn(() => Promise.resolve())
  const reset = vi.fn(() => Promise.resolve())
  const props = {
    sessionId: SESSION,
    useSessions: <Selected,>(selector: (value: never) => Selected): Selected =>
      selector({ byId: { [SESSION]: { projectionValues: { promptPreset: 'shout' } } } } as never),
    usePromptPresetSeat: bindSnapshotSelector(store),
    load: () => Promise.resolve(),
    select,
    toggle,
    reset,
    clearError: vi.fn(),
    variant: 'hero',
    t: translate,
    ...overrides,
  } as PromptPresetSeatProps
  render(<PromptPresetSeat {...props} />)
  return { select, toggle, reset, props }
}

const CATALOG_READY = {
  status: 'ready',
  error: null,
  value: { default: { provider: 'magpie', model: 'kimi/k3.1-pro' }, routableProviders: [], failures: [], groups: [
    { id: 'deepseek-account', name: 'DeepSeek Account', models: [{ id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash' }] },
    { id: 'magpie', name: 'Magpie', models: [{ id: 'kimi/k3.1-pro', name: 'K3.1 Pro' }] },
  ] },
} satisfies ModelCatalogState

const ENTRY = (id: string, name: string, family: string, version: string): ModelCatalogEntry => ({
  canonicalId: `anthropic/${id}` as CanonicalModelId, vendor: 'anthropic', id, name, family,
  familyPath: family.split('-').map((_, i, parts) => parts.slice(0, i + 1).join('-')), version,
})

const MODELS_DEV_READY: ModelsDevState = {
  status: 'ready',
  hierarchy: {
    retrievedAt: '2026-12-01T00:00:00.000Z',
    vendors: [{
      vendor: 'anthropic',
      models: [],
      families: [{
        family: 'claude',
        versions: [],
        families: [
          {
            family: 'claude-haiku',
            families: [],
            versions: [{ version: '4.5', models: [ENTRY('claude-haiku-4-5', 'Claude Haiku 4.5', 'claude-haiku', '4.5')] }],
          },
          {
            family: 'claude-sonnet',
            families: [],
            versions: [{ version: '5.5', models: [ENTRY('claude-sonnet-5-5', 'Claude Sonnet 5.5', 'claude-sonnet', '5.5')] }],
          },
        ],
      }],
    }],
  },
  catalog: {
    source: 'bundled', url: 'https://models.dev/api.json', retrievedAt: '2026-12-01T00:00:00.000Z',
    checkedAt: '2026-12-01T00:00:00.000Z', modelCount: 2, networkEnabled: true, refreshing: false,
  },
  refreshing: false,
  failure: null,
  refreshed: null,
}

function renderPage(
  state: Partial<PromptPresetPageState> = {},
  overrides: Record<string, unknown> = {},
  catalog: Partial<ModelCatalogState> = {},
  modelsDev: Partial<ModelsDevState> = {},
) {
  const store = createSnapshotStore<PromptPresetPageState>({ ...PAGE_READY, ...state })
  const catalogStore = createSnapshotStore<ModelCatalogState>({ ...CATALOG_READY, ...catalog })
  const modelsDevStore = createSnapshotStore<ModelsDevState>({ ...MODELS_DEV_READY, ...modelsDev })
  const localeStore = createSnapshotStore({ active: 'en' })
  const actions = {
    load: () => Promise.resolve(),
    select: vi.fn(),
    confirmSwitch: vi.fn(),
    cancelSwitch: vi.fn(),
    beginCreate: vi.fn(),
    duplicate: vi.fn(),
    changeTargets: vi.fn(),
    reloadTargets: vi.fn(),
    dropDefault: vi.fn(),
    discard: vi.fn(),
    setId: vi.fn(),
    idBlocker: () => undefined,
    setName: vi.fn(),
    setDescription: vi.fn(),
    setAutoModels: vi.fn(),
    setAutoScope: vi.fn(),
    pickerGroups: (groups: readonly ModelProviderGroup[]) => groups,
    refreshModelCatalog: vi.fn(),
    ensureModelsDev: vi.fn(),
    refreshModelsDev: vi.fn(),
    setEnabled: vi.fn(() => Promise.resolve()),
    move: vi.fn(() => Promise.resolve()),
    setExclusive: vi.fn(),
    setMatch: vi.fn((match: PromptTemplateSelector[]) => {
      const current = store.getSnapshot()
      store.set({ ...current, draft: { ...current.draft!, match } })
    }),
    setPreviewScope: vi.fn(),
    addRule: vi.fn(),
    removeRule: vi.fn(),
    moveRule: vi.fn(),
    patchRule: vi.fn((key: string, rule: PromptRule) => {
      const current = store.getSnapshot()
      const draft = current.draft!
      store.set({ ...current, draft: { ...draft, rules: draft.rules.map(entry => entry.key === key ? { key, rule } : entry) } })
    }),
    setRuleEnabled: vi.fn(),
    save: vi.fn(() => Promise.resolve()),
    closeEditor: vi.fn(),
    setDefault: vi.fn(() => Promise.resolve()),
    confirmDelete: vi.fn(),
    remove: vi.fn(() => Promise.resolve()),
    refreshPreview: vi.fn(),
    dismissNotice: vi.fn(),
    ...overrides,
  }
  const props = {
    view: 'page',
    usePromptPresetPage: bindSnapshotSelector(store),
    usePromptPresetModelCatalog: bindSnapshotSelector(catalogStore),
    usePromptPresetModelsDev: bindSnapshotSelector(modelsDevStore),
    useLocale: bindSnapshotSelector(localeStore),
    // Without the session defaults plugin, its parts render nothing.
    renderFactorySlot: () => null,
    t: translate,
    ...actions,
  } as PromptPresetPageProps
  render(<PresetsPage {...props} />)
  return actions
}

/** Render the open preset's page with every rule unfolded. */
function renderEditor(...args: Parameters<typeof renderPage>) {
  const actions = renderPage(...args)
  for (const rule of ruleItems()) {
    const toggle = within(rule).getAllByRole('button').find(button => button.getAttribute('aria-expanded') === 'false')
    if (toggle !== undefined) fireEvent.click(toggle)
  }
  return actions
}

/** The rules of the open preset, in order. */
function ruleItems(): HTMLElement[] {
  return screen.getAllByRole('listitem').filter(item => item.getAttribute('aria-label') !== null)
}

/** Choose an entry of the menu a button opens. */
function chooseFrom(button: string | RegExp, entry: string | RegExp): void {
  fireEvent.click(screen.getByRole('button', { name: button }))
  fireEvent.click(screen.getByRole('menuitem', { name: entry }))
}

/** The name of one row's action menu. */
const actionsOf = (name: string): string => translate('actions', { name })

describe('the task switcher', () => {
  it('names the preset the task runs, and toggles a stored one on for this task', () => {
    const { toggle } = renderSeat()
    fireEvent.click(screen.getByRole('button', { name: SEAT_NAME }))
    expect(screen.getByText('Terse')).toBeTruthy()

    fireEvent.click(screen.getByText('Terse'))
    expect(toggle).toHaveBeenCalledWith('terse', 'on')
  })

  it('shows the whole stack the task runs and turns a running preset off for this task', () => {
    const { toggle, reset, select } = renderSeat({}, {
      useSessions: <Selected,>(selector: (value: never) => Selected): Selected => selector({
        byId: { [SESSION]: { projectionValues: { promptTemplates: { active: ['shout', 'terse'], manual: { on: ['terse'], off: [], only: false } } } } },
      } as never),
    })
    const chip = screen.getByRole('button', { name: `${en['seat.label']}: Shout, Terse` })
    expect(chip.textContent).toContain(translate('seat.stack', { first: 'Shout', more: '1' }))
    fireEvent.click(chip)
    expect(screen.getByText(en['seat.markOn'])).toBeTruthy()
    fireEvent.click(screen.getByText('Shout'))
    expect(toggle).toHaveBeenCalledWith('shout', 'off')
    fireEvent.click(screen.getByText(en['seat.reset']))
    expect(reset).toHaveBeenCalledOnce()
    fireEvent.click(chip)
    fireEvent.click(screen.getByText(en['seat.none']))
    expect(select).toHaveBeenCalledWith('')
  })

  it('offers no reset without hand-made toggles, and no way to turn a disabled preset on', () => {
    renderSeat({ options: [{ id: 'shout', name: 'Shout', enabled: true }, { id: 'off', name: 'Retired', enabled: false }] })
    fireEvent.click(screen.getByRole('button', { name: SEAT_NAME }))
    expect(screen.getByText(en['seat.reset']).closest('button')?.disabled).toBe(true)
    expect(screen.getByText('Retired').closest('button')?.disabled).toBe(true)
    expect(screen.getByText(en['seat.markDisabled'])).toBeTruthy()
  })

  it('says a change applies from the next turn', () => {
    renderSeat()
    fireEvent.click(screen.getByRole('button', { name: SEAT_NAME }))
    expect(screen.getByText(en['seat.appliesNextTurn'])).toBeTruthy()
  })

  it('shows no preset on a Hero that has no task yet', () => {
    // The Hero seat is session-maybe: before a task exists there is no log to
    // read a selection from, and the control still offers the roster.
    renderSeat({}, { sessionId: undefined })
    expect(screen.getByRole('button', { name: SEAT_NAME }).textContent)
      .toContain(en['seat.none'])
  })

  it('shows no preset when the task selected none, and checks that menu row', () => {
    /** Whether the menu row of this name carries the selection check. */
    const checked = (name: string): boolean =>
      (screen.getByRole('menuitem', { name: new RegExp(`^${name}`) }).querySelector('svg')) !== null
    renderSeat({}, {
      useSessions: <Selected,>(selector: (value: never) => Selected): Selected =>
        selector({ byId: { [SESSION]: { projectionValues: {} } } } as never),
    })
    const chip = screen.getByRole('button', { name: SEAT_NAME })
    expect(chip.textContent).toContain(en['seat.none'])
    fireEvent.click(chip)
    expect(checked(en['seat.none'])).toBe(true)
    expect(checked('Shout')).toBe(false)
    cleanup()

    renderSeat()
    fireEvent.click(screen.getByRole('button', { name: SEAT_NAME }))
    expect(checked('Shout')).toBe(true)
    expect(checked(en['seat.none'])).toBe(false)
  })

  it('renders nothing while the deployment stores none', () => {
    const { container } = render(<div />)
    cleanup()
    renderSeat({ status: 'unavailable', options: [] })
    expect(screen.queryByRole('button', { name: SEAT_NAME })).toBeNull()
    expect(container).toBeTruthy()
  })

  it('banners a refused switch and clears it once the banner has run', () => {
    vi.useFakeTimers()
    try {
      const clearError = vi.fn()
      renderSeat({ error: 'locked' }, { clearError })
      expect(screen.getByText(translate('seat.switchFailed', { message: 'locked' }))).toBeTruthy()
      act(() => { vi.advanceTimersByTime(20_000) })
      expect(clearError).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('names each preset over its summary, and says what no preset means', () => {
    renderSeat({ options: [{ id: 'shout', name: 'Shout', description: 'Loud answers.', enabled: true }, { id: 'terse', name: 'Terse', enabled: true }] })
    fireEvent.click(screen.getByRole('button', { name: SEAT_NAME }))
    expect(screen.getByText('Loud answers.')).toBeTruthy()
    expect(screen.getByText(en.noDescription)).toBeTruthy()
    expect(screen.getByText(en['seat.noneHint'])).toBeTruthy()
  })

  it('takes the header label size in the task header and the full chip on the Hero', () => {
    renderSeat({}, { variant: 'header' })
    const header = screen.getByRole('button', { name: SEAT_NAME })
    cleanup()
    renderSeat({}, { variant: 'hero' })
    const hero = screen.getByRole('button', { name: SEAT_NAME })
    expect(header.className).not.toBe(hero.className)
    expect(header.textContent).toBe(hero.textContent)
  })
})

describe('the list of presets', () => {
  it('says that the deployment stores no presets', () => {
    renderPage({ status: 'unavailable', rows: [] })
    expect(screen.getByText(en.unavailable)).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.new })).toBeNull()
  })

  it('shows its glyph and the number of presets in the rail', () => {
    const load = vi.fn(() => Promise.resolve())
    renderPage({}, { view: 'count', load })
    expect(document.body.textContent).toBe('2')
    expect(load).toHaveBeenCalledOnce()
    cleanup()
    renderPage({ status: 'loading' }, { view: 'count' })
    expect(document.body.textContent).toBe('')
    cleanup()
    renderPage({}, { view: 'icon' })
    expect(document.querySelector('svg')).toBeTruthy()
  })

  it('lists the roster, marking the default and the built-in rows', () => {
    renderPage()
    expect(screen.getByRole('heading', { name: new RegExp(`^${en.nav}\\s*2$`) })).toBeTruthy()
    expect(screen.getByText('Shipped')).toBeTruthy()
    expect(screen.getByText(en.defaultTag)).toBeTruthy()
    expect(screen.getByText(en.builtIn)).toBeTruthy()
    expect(screen.getByText(translate('ruleCount', { count: '1' }))).toBeTruthy()
  })

  it('opens a preset, makes one default, and asks before deleting', () => {
    const actions = renderPage()
    fireEvent.click(screen.getByRole('button', { name: 'Shout' }))
    expect(actions.select).toHaveBeenCalledWith('shout')

    chooseFrom(actionsOf('Shout'), en.setDefault)
    expect(actions.setDefault).toHaveBeenCalledWith('shout')

    chooseFrom(actionsOf('Shout'), en.deletePreset)
    expect(actions.confirmDelete).toHaveBeenCalledWith('shout')
    // A preset the deployment ships cannot be deleted from here.
    fireEvent.click(screen.getByRole('button', { name: actionsOf('Shipped') }))
    expect(screen.queryByRole('menuitem', { name: en.deletePreset })).toBeNull()
  })

  it('stops using the default preset by default', () => {
    const actions = renderPage()
    chooseFrom(actionsOf('Shipped'), en.clearDefault)
    expect(actions.setDefault).toHaveBeenCalledWith('')
  })

  it('shows a read-only roster without write actions', () => {
    renderPage({ writable: false, rows: [{ ...PAGE_READY.rows[1]!, enabled: false }] })
    expect(screen.getByText(en.readOnly)).toBeTruthy()
    expect(screen.getByText(en['card.disabled'])).toBeTruthy()
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.queryByRole('button', { name: actionsOf('Shout') })).toBeNull()
    expect(screen.queryByRole('button', { name: en.new })).toBeNull()
  })

  it('shows a skeleton until the first read answers', () => {
    renderPage({ status: 'loading', rows: [] })
    expect(screen.getByRole('status', { name: en.loading })).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.new })).toBeNull()
  })

  it('offers a retry when the first read failed', () => {
    const load = vi.fn(() => Promise.resolve())
    renderPage({ status: 'error', rows: [], error: 'offline' }, { load })
    expect(screen.getByRole('alert').textContent).toContain(en.loadFailed)
    expect(screen.getByText('offline')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('keeps the rows of an earlier read beside a failed one', () => {
    renderPage({ status: 'error', error: 'offline' })
    expect(screen.getByRole('alert').textContent).toBe(translate('error', { message: 'offline' }))
    expect(screen.getByText('Shout')).toBeTruthy()
    cleanup()
    renderPage({ status: 'error', rows: [], error: null })
    expect(screen.getByRole('alert').textContent).toContain(en.loadFailed)
  })

  it('shows a preset’s description beside its rule count', () => {
    renderPage({ rows: [{ ...PAGE_READY.rows[1]!, description: 'Loud answers.' }] })
    expect(screen.getByText('Loud answers.')).toBeTruthy()
    expect(screen.getByText(translate('ruleCount', { count: '1' }))).toBeTruthy()
  })

  it('creates the first preset of an empty roster, and says a read-only one is empty', () => {
    const actions = renderPage({ rows: [] })
    expect(screen.getByText(en.rosterEmpty)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.new }))
    expect(actions.beginCreate).toHaveBeenCalledOnce()

    cleanup()
    renderPage({ rows: [], writable: false })
    expect(screen.getByText(en.rosterEmpty)).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.new })).toBeNull()
  })

  it('names a finished write until its toast ends', () => {
    vi.useFakeTimers()
    try {
      const actions = renderPage({ notice: { id: 1, kind: 'saved', name: 'Shout' } })
      expect(screen.getByText(translate('notice.saved', { name: 'Shout' }))).toBeTruthy()
      act(() => { vi.advanceTimersByTime(20_000) })
      expect(actions.dismissNotice).toHaveBeenCalledOnce()
      // Another page of the Library does not show it.
      cleanup()
      expect(actions.dismissNotice).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the page of one preset', () => {
  it('returns to the list from its crumb, and drops the edits from Cancel', () => {
    const actions = renderPage({ selectedId: 'shout', draft: draftOf({ kind: 'append', text: 'x' }) })
    expect(screen.getByRole('heading', { name: 'Shout' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.nav }))
    expect(actions.closeEditor).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: en.cancel }))
    expect(actions.discard).toHaveBeenCalledOnce()
  })

  it('switches, defaults, and deletes the open preset from its heading', () => {
    const actions = renderPage({ selectedId: 'shout', draft: draftOf() })
    fireEvent.click(screen.getByRole('switch', { name: translate('card.enabled', { name: 'Shout' }) }))
    expect(actions.setEnabled).toHaveBeenCalledWith('shout', false)
    chooseFrom(actionsOf('Shout'), en.deletePreset)
    expect(actions.confirmDelete).toHaveBeenCalledWith('shout')
  })

  it('shows no save bar before the first edit', () => {
    renderPage({ selectedId: 'shout', draft: { ...draftOf()!, dirty: false } })
    expect(screen.queryByRole('button', { name: en.save })).toBeNull()
  })

  it('shows a read-only preset without write actions', () => {
    renderEditor({ writable: false, selectedId: 'shout', draft: { ...draftOf({ kind: 'append', text: 'x' })!, dirty: false } })
    expect(screen.getByText(en.readOnly)).toBeTruthy()
    for (const name of [en.addRule, en['models.add'], en['rule.delete'], en.save]) expect(screen.queryByRole('button', { name })).toBeNull()
    expect(screen.getByRole('textbox', { name: en['rule.field.text'] }).hasAttribute('disabled')).toBe(true)
  })

  it('offers every rule kind and opens the added one', () => {
    const draft = draftOf({ kind: 'append', text: 'x' })!
    const actions = renderPage({ selectedId: 'shout', draft }, { addRule: vi.fn(() => draft.rules[0]!.key) })
    expect(screen.queryByRole('textbox', { name: en['rule.field.text'] })).toBeNull()
    chooseFrom(en.addRule, new RegExp(en['rule.substitute.name']))
    expect(actions.addRule).toHaveBeenCalledWith('substitute')
    expect(screen.getByRole('textbox', { name: en['rule.field.text'] })).toBeTruthy()
  })

  it('waits for a new rule to be filled in before calling it wrong', () => {
    const rule = { key: mintRuleKey(), rule: { kind: 'append' as const, text: '' }, fresh: true as const }
    renderPage({ selectedId: 'shout', draft: { ...draftOf()!, rules: [rule] } }, { addRule: vi.fn(() => rule.key) })
    expect(screen.getByText(en.rulesUnfinished)).toBeTruthy()
    expect(screen.queryByText(en['rule.badge.invalid'])).toBeNull()
    expect(screen.queryByText(en['rule.error.textRequired'])).toBeNull()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.save }).disabled).toBe(true)
    // Adding it opens its fields and starts in the text, which comes before the optional section ID.
    chooseFrom(en.addRule, new RegExp(en['rule.append.hint']))
    const text = screen.getByRole('textbox', { name: en['rule.field.text'] })
    expect(document.activeElement).toBe(text)
    fireEvent.change(text, { target: { value: 'x' } })
    fireEvent.change(text, { target: { value: '' } })
    expect(screen.getByText(en['rule.badge.invalid'])).toBeTruthy()
    expect(screen.getByText(en.saveBlocked)).toBeTruthy()
  })

  it('says at once that a second replace rule cannot be on', () => {
    renderPage({
      selectedId: 'shout',
      draft: {
        ...draftOf()!,
        rules: [
          { key: mintRuleKey(), rule: { kind: 'replace', text: 'x' } },
          { key: mintRuleKey(), rule: { kind: 'replace', text: '' }, fresh: true },
        ],
      },
    })
    expect(screen.getByText(en['rule.error.replaceDuplicate'])).toBeTruthy()
  })

  it('says that a save would overwrite a change made elsewhere', () => {
    renderPage({ selectedId: 'shout', draft: draftOf(), saveError: 'moved', saveConflict: true })
    expect(screen.getByRole('alert').textContent).toBe(en.saveConflict)
  })

  it('folds a rule to a line that says what it does', () => {
    renderEditor({ selectedId: 'shout', draft: draftOf({ kind: 'rewrite', section: 'harness:identity', text: 'You are terse.' }) })
    const [rule] = ruleItems()
    expect(within(rule!).queryByText('You are terse.', { selector: 'span' })).toBeNull()
    fireEvent.click(within(rule!).getByRole('button', { name: new RegExp(`^${en['rule.rewrite.name']}`) }))
    expect(within(rule!).getByText('harness:identity')).toBeTruthy()
    expect(within(rule!).getByText('You are terse.')).toBeTruthy()
  })

  it('blocks Save while a rule is unusable, and offers it once the rule is fixed', () => {
    renderPage({ selectedId: 'shout', draft: draftOf({ kind: 'remove', sections: [] }) })
    expect(screen.getByText(en.saveBlocked)).toBeTruthy()
    expect(screen.getByText(en['rule.error.sectionsRequired'])).toBeTruthy()
    expect(screen.getByRole('button', { name: en.save }).getAttribute('disabled')).not.toBeNull()

    cleanup()
    const actions = renderPage({ selectedId: 'shout', draft: draftOf({ kind: 'append', text: 'x' }) })
    expect(screen.getByText(en.unsaved)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.save }))
    expect(actions.save).toHaveBeenCalledOnce()
  })

  it('marks a rule an earlier replace leaves nothing to act on', () => {
    renderPage({
      selectedId: 'shout',
      draft: draftOf({ kind: 'replace', text: 'only' }, { kind: 'remove', sections: ['x'] }),
    })
    expect(screen.getByText(en['rule.badge.shadowed'])).toBeTruthy()
  })

  it('refuses a second enabled replace', () => {
    renderPage({
      selectedId: 'shout',
      draft: draftOf({ kind: 'replace', text: 'a' }, { kind: 'replace', text: 'b' }),
    })
    expect(screen.getByText(en['rule.error.replaceDuplicate'])).toBeTruthy()
  })

  it('shows a pattern the engine rejects, beside its field', () => {
    renderEditor({
      selectedId: 'shout',
      draft: draftOf({ kind: 'substitute', pattern: '(', replacement: '' }),
    })
    expect(screen.getByText(/not valid/)).toBeTruthy()
  })

  it('asks before discarding a dirty draft, and before deleting', () => {
    const switching = renderPage({ pendingSwitch: { to: 'other' } })
    expect(screen.getByText(en.unsavedTitle)).toBeTruthy()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.unsavedDiscard }))
    expect(switching.confirmSwitch).toHaveBeenCalledOnce()

    cleanup()
    const deleting = renderPage({ pendingDelete: 'shout' })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.deleteConfirm }))
    expect(deleting.remove).toHaveBeenCalledOnce()
  })
})

describe('the page of a new preset', () => {
  const fresh = (patch: object = {}) => ({ selectedId: null, draft: { ...draftOf()!, id: '', name: '', creating: true, ...patch } })

  it('takes an id and a name, and reports what blocks the id', () => {
    const actions = renderPage(fresh({ id: 'Not Valid' }), { idBlocker: () => ({ key: 'idInvalid' }) })
    expect(screen.getByRole('heading', { name: en.newPreset })).toBeTruthy()
    expect(screen.getByText(en.idInvalid)).toBeTruthy()
    const field = screen.getByRole('textbox', { name: en.presetId })
    expect(field.getAttribute('aria-invalid')).toBe('true')
    fireEvent.change(field, { target: { value: 'terser' } })
    expect(actions.setId).toHaveBeenCalledWith('terser')
    expect(screen.getByRole('button', { name: en.create }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: en.cancel }))
    expect(actions.discard).toHaveBeenCalledOnce()
  })

  it('waits for an id before calling a blank one wrong', () => {
    renderPage(fresh({ dirty: false }), { idBlocker: () => ({ key: 'idRequired' }) })
    expect(screen.getByRole('textbox', { name: en.presetId }).getAttribute('aria-invalid')).toBe('false')
    // The save bar names what is still missing.
    expect(screen.getByText(en.idRequired)).toBeTruthy()
    expect(screen.getByRole('button', { name: en.create }).hasAttribute('disabled')).toBe(true)
  })

  it('creates once the id is usable, and says why the Host refused', () => {
    const actions = renderPage({ ...fresh({ id: 'terse' }), saveError: 'taken' })
    expect(screen.getByText(translate('error', { message: 'taken' }))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.create }))
    expect(actions.save).toHaveBeenCalledOnce()
    cleanup()
    renderPage({ ...fresh({ id: 'terse' }), saving: true })
    expect(screen.getByText(en.creating)).toBeTruthy()
  })
})

describe('the preview pane', () => {
  it('asks for a task when none is open', () => {
    render(
      <PromptPresetPreview
        scope="stack"
        onScope={vi.fn()}
        draftId="shout"
        names={{}}
        preview={PAGE_READY.preview}
        task={null}
        onRefresh={vi.fn()}
        t={translate as never}
      />,
    )
    expect(screen.getByText(en['preview.needsSession'])).toBeTruthy()
  })

  it('marks what the rules added, changed, and removed', () => {
    render(
      <PromptPresetPreview
        scope="stack"
        onScope={vi.fn()}
        draftId="shout"
        names={{}}
        preview={{
          ...PAGE_READY.preview,
          baseline: [
            { name: 'harness:identity', text: 'identity' },
            { name: 'tool:bash', text: 'bash' },
          ],
          sections: [
            { name: 'harness:identity', text: 'IDENTITY' },
            { name: 'prompt-preset:append-0', text: 'LOUD', fromRule: 0 },
          ],
        }}
        task="Speed up the page"
        onRefresh={vi.fn()}
        t={translate as never}
      />,
    )
    expect(screen.getByText(en['preview.tag.changed'])).toBeTruthy()
    expect(screen.getByText(en['preview.tag.added'])).toBeTruthy()
    expect(screen.getByText(en['preview.tag.removed'])).toBeTruthy()
  })

  it('switches to the rendered prompt and back', () => {
    const onRefresh = vi.fn()
    render(
      <PromptPresetPreview
        scope="stack"
        onScope={vi.fn()}
        draftId="shout"
        names={{}}
        preview={{ ...PAGE_READY.preview, prompt: 'FINAL PROMPT' }}
        task="Speed up the page"
        onRefresh={onRefresh}
        t={translate as never}
      />,
    )
    fireEvent.click(screen.getByText(en['preview.prompt']))
    expect(screen.getByText('FINAL PROMPT')).toBeTruthy()
    fireEvent.click(screen.getByText(en['preview.sections']))
    expect(screen.getByText('identity')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['preview.refresh'] }))
    expect(onRefresh).toHaveBeenCalledOnce()
  })

  it('words every warning the Host sent, and prints an unrecognized one verbatim', () => {
    render(
      <PromptPresetPreview
        scope="stack"
        onScope={vi.fn()}
        draftId="shout"
        names={{}}
        preview={{
          ...PAGE_READY.preview,
          status: 'loading',
          warnings: [
            { code: 'no-match', rule: 1 },
            { code: 'unknown-section', section: 'tool:absent' },
            { code: 'weird' as never, detail: 'raw text' },
          ],
        }}
        task="Speed up the page"
        onRefresh={vi.fn()}
        t={translate as never}
      />,
    )
    expect(screen.getByText(translate('preview.warn.noMatch', { position: '2' }))).toBeTruthy()
    expect(screen.getByText(translate('preview.warn.unknownSection', { section: 'tool:absent' }))).toBeTruthy()
    expect(screen.getByText('raw text')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe(en['preview.loading'])
  })

  it('reports a failed preview', () => {
    render(
      <PromptPresetPreview
        scope="stack"
        onScope={vi.fn()}
        draftId="shout"
        names={{}}
        preview={{ ...PAGE_READY.preview, status: 'error', error: 'boom' }}
        task="Speed up the page"
        onRefresh={vi.fn()}
        t={translate as never}
      />,
    )
    expect(screen.getByText(translate('preview.error', { message: 'boom' }))).toBeTruthy()
  })
})

describe('the rule editor', () => {
  it('reports a rename, a redescription, and a rule edit', () => {
    const actions = renderEditor({
      selectedId: 'shout',
      draft: draftOf({ kind: 'append', text: 'x' }),
    })
    fireEvent.change(screen.getByLabelText(en.presetName), { target: { value: 'Louder' } })
    expect(actions.setName).toHaveBeenCalledWith('Louder')

    fireEvent.change(screen.getByLabelText(en.presetDescription), { target: { value: 'note' } })
    expect(actions.setDescription).toHaveBeenCalledWith('note')

    fireEvent.change(screen.getByLabelText(en['rule.field.text']), { target: { value: 'y' } })
    expect(actions.patchRule).toHaveBeenCalledWith(expect.any(String), { kind: 'append', text: 'y' })
  })

  it('reports a toggle, a move, and a removal', () => {
    const actions = renderEditor({
      selectedId: 'shout',
      draft: draftOf({ kind: 'append', text: 'a' }, { kind: 'append', text: 'b' }),
    })
    const cards = ruleItems()

    fireEvent.click(within(cards[0]!).getByRole('switch', { name: en['rule.enabled'] }))
    expect(actions.setRuleEnabled).toHaveBeenCalledWith(expect.any(String), false)

    fireEvent.keyDown(within(cards[1]!).getByRole('button', { name: translate('rule.reorder', { position: '2' }) }), { key: 'ArrowUp' })
    expect(actions.moveRule).toHaveBeenCalledWith(expect.any(String), 0)

    fireEvent.click(within(cards[0]!).getByRole('button', { name: en['rule.delete'] }))
    expect(actions.removeRule).toHaveBeenCalledOnce()
  })

  it('edits a removal list and a substitution, and offers the interpolation switch', () => {
    const actions = renderEditor({
      selectedId: 'shout',
      draft: draftOf(
        { kind: 'remove', sections: ['a'] },
        { kind: 'substitute', pattern: 'p', flags: 'g', replacement: 'r' },
      ),
    })
    const cards = ruleItems()

    const removeFilter = within(cards[0]!).getByLabelText(en['rule.field.filter'])
    fireEvent.change(removeFilter, { target: { value: 'b' } })
    fireEvent.keyDown(removeFilter, { key: 'Enter' })
    expect(actions.patchRule).toHaveBeenCalledWith(expect.any(String), { kind: 'remove', sections: ['a', 'b'] })

    fireEvent.change(within(cards[1]!).getByLabelText(en['rule.field.pattern']), { target: { value: 'q' } })
    fireEvent.change(within(cards[1]!).getByLabelText(en['rule.field.flags']), { target: { value: 'gi' } })
    fireEvent.change(within(cards[1]!).getByLabelText(en['rule.field.replacement']), { target: { value: 's' } })
    const scopeFilter = within(cards[1]!).getByLabelText(en['rule.field.filter'])
    fireEvent.change(scopeFilter, { target: { value: 'x' } })
    fireEvent.click(within(cards[1]!).getByRole('button', { name: translate('rule.field.addId', { section: 'x' }) }))
    expect(actions.patchRule).toHaveBeenCalledTimes(5)
  })

  it('marks a rule its author turned off, and keeps its fields readable', () => {
    renderEditor({
      selectedId: 'shout',
      draft: draftOf({ kind: 'prepend', text: 'a', enabled: false }),
    })
    expect(screen.getByRole('switch', { name: en['rule.enabled'] }).getAttribute('aria-checked')).toBe('false')
    expect(screen.getByLabelText(en['rule.field.text']).hasAttribute('disabled')).toBe(true)
  })

  it('offers the interpolation switch on a text rule', () => {
    const actions = renderEditor({
      selectedId: 'shout',
      draft: draftOf({ kind: 'prepend', text: 'a' }),
    })
    fireEvent.click(screen.getByLabelText(en['rule.field.interpolate']))
    expect(actions.patchRule).toHaveBeenCalledWith(expect.any(String), {
      kind: 'prepend', text: 'a', interpolate: true,
    })
  })

  it('refreshes the preview and says an empty stack is empty', () => {
    const actions = renderEditor({ selectedId: 'shout', draft: draftOf() })
    expect(screen.getByText(en.rulesEmpty)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['preview.refresh'] }))
    expect(actions.refreshPreview).toHaveBeenCalledOnce()
  })

  it('reports a refused save and a refused roster read', () => {
    renderEditor({
      selectedId: 'shout',
      draft: draftOf({ kind: 'append', text: 'a' }),
      saveError: 'stale',
      error: 'offline',
      saving: true,
    })
    expect(screen.getByText(translate('error', { message: 'stale' }))).toBeTruthy()
    expect(screen.getByText(translate('error', { message: 'offline' }))).toBeTruthy()
    expect(screen.getByText(en.saving)).toBeTruthy()
  })

  it('keeps editing when the unsaved question is dismissed', () => {
    const actions = renderEditor({ pendingSwitch: { to: null } })
    fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: en.unsavedKeep })[0]!)
    expect(actions.cancelSwitch).toHaveBeenCalled()
  })

  it('cancels a delete from every affordance the dialog offers', () => {
    const actions = renderEditor({ pendingDelete: 'shout' })
    const buttons = within(screen.getByRole('dialog')).getAllByRole('button', { name: en.cancel })
    expect(buttons.length).toBeGreaterThan(1)
    for (const button of buttons) fireEvent.click(button)
    expect(actions.confirmDelete).toHaveBeenCalledTimes(buttons.length)
    expect(actions.confirmDelete).toHaveBeenLastCalledWith(null)
  })
})

describe('closing menus and dialogs', () => {
  it('closes the switcher menu without choosing', () => {
    const { select } = renderSeat()
    fireEvent.click(screen.getByRole('button', { name: SEAT_NAME }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(select).not.toHaveBeenCalled()
  })

  it('closes the add-rule menu without adding', () => {
    const actions = renderEditor({ selectedId: 'shout', draft: draftOf({ kind: 'append', text: 'a' }) })
    fireEvent.click(screen.getByText(en.addRule))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(actions.addRule).not.toHaveBeenCalled()
  })

  it('closes the delete dialog from its own close affordance', () => {
    const actions = renderEditor({ pendingDelete: 'shout', deleting: true })
    expect(screen.getByText(en.deleting)).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(actions.confirmDelete).toHaveBeenCalledWith(null)
  })

  it('marks a protected section and locates a warning with no rule of its own', () => {
    render(
      <PromptPresetPreview
        scope="stack"
        onScope={vi.fn()}
        draftId="shout"
        names={{}}
        preview={{
          ...PAGE_READY.preview,
          sections: [{ name: 'tools:ptc-only', text: 'ptc', protectedSection: true }],
          warnings: [{ code: 'empty-prompt' }],
        }}
        task="Speed up the page"
        onRefresh={vi.fn()}
        t={translate as never}
      />,
    )
    expect(screen.getByText(en['preview.tag.protected'])).toBeTruthy()
    expect(screen.getByText(en['preview.warn.emptyPrompt'])).toBeTruthy()
  })
})

describe('reporting what is wrong', () => {
  it('says what a text rule is missing, right under the field', () => {
    renderEditor({ selectedId: 'shout', draft: draftOf({ kind: 'append', text: '' }) })
    const alerts = screen.getAllByRole('alert').map(node => node.textContent)
    expect(alerts).toContain(en['rule.error.textRequired'])
  })

  it('reports a failed preview even when the Host named no reason', () => {
    render(
      <PromptPresetPreview
        scope="stack"
        onScope={vi.fn()}
        draftId="shout"
        names={{}}
        preview={{ ...PAGE_READY.preview, status: 'error', error: null }}
        task="Speed up the page"
        onRefresh={vi.fn()}
        t={translate as never}
      />,
    )
    expect(screen.getByRole('alert').textContent).toBe(translate('preview.error', { message: '' }))
  })
})

describe('the insert rule card', () => {
  it('adds its exact anchor with Enter, then edits its text', () => {
    const actions = renderEditor({
      selectedId: 'shout',
      draft: draftOf({ kind: 'insert', after: 'harness:identity', text: 'HERE.' }),
    })
    const card = ruleItems()[0]!

    const filter = within(card).getByLabelText(en['rule.field.filter'])
    fireEvent.change(filter, { target: { value: '  tool:bash  ' } })
    fireEvent.keyDown(filter, { key: 'Enter' })
    expect(actions.patchRule).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ kind: 'insert', after: 'tool:bash' }),
    )

    fireEvent.change(within(card).getByLabelText(en['rule.field.text']), { target: { value: 'NEW.' } })
    expect(actions.patchRule).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({ kind: 'insert', text: 'NEW.' }),
    )
  })

  it('opts into interpolation from the card', () => {
    const actions = renderEditor({
      selectedId: 'shout',
      draft: draftOf({ kind: 'insert', after: 'harness:identity', text: 'On {{model}}.' }),
    })
    const card = ruleItems()[0]!

    fireEvent.click(within(card).getByLabelText(en['rule.field.interpolate']))
    expect(actions.patchRule).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ kind: 'insert', interpolate: true }),
    )
  })

  it('picks its anchor from the sections the preview names', () => {
    const actions = renderEditor({
      selectedId: 'shout',
      draft: draftOf({ kind: 'insert', after: 'harness:identity', text: 'HERE.' }),
      preview: {
        ...PAGE_READY.preview,
        baseline: [{ name: 'harness:identity', text: 'identity' }, { name: 'tool:bash', text: 'bash' }],
      },
    })
    const picker = screen.getByRole('group', { name: en['rule.field.after'] })
    expect(within(picker).getByRole('button', { name: 'harness:identity' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(within(picker).getByRole('button', { name: 'tool:bash' }))
    expect(actions.patchRule).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ kind: 'insert', after: 'tool:bash' }),
    )
  })

  it('says which of the two fields is missing', () => {
    renderEditor({
      selectedId: 'shout',
      draft: draftOf({ kind: 'insert', after: '', text: 'HERE.' }),
    })
    expect(screen.getAllByRole('alert').map(node => node.textContent))
      .toContain(en['rule.error.anchorRequired'])

    cleanup()
    renderEditor({
      selectedId: 'shout',
      draft: draftOf({ kind: 'insert', after: 'harness:identity', text: '' }),
    })
    expect(screen.getAllByRole('alert').map(node => node.textContent))
      .toContain(en['rule.error.textRequired'])
  })
})

describe('picking sections', () => {
  const PREVIEW = {
    ...PAGE_READY.preview,
    baseline: [{ name: 'harness:identity', text: 'identity' }, { name: 'tool:bash', text: 'bash' }],
  }

  it('toggles a removal target in and out of the list', () => {
    const actions = renderEditor({
      selectedId: 'shout',
      draft: draftOf({ kind: 'remove', sections: ['tool:bash'] }),
      preview: PREVIEW,
    })
    const picker = screen.getByRole('group', { name: en['rule.field.sections'] })
    fireEvent.click(within(picker).getByRole('button', { name: 'harness:identity' }))
    expect(actions.patchRule).toHaveBeenLastCalledWith(
      expect.any(String),
      { kind: 'remove', sections: ['tool:bash', 'harness:identity'] },
    )
    fireEvent.click(within(picker).getByRole('button', { name: 'tool:bash' }))
    expect(actions.patchRule).toHaveBeenLastCalledWith(expect.any(String), { kind: 'remove', sections: ['harness:identity'] })
  })

  it('narrows a substitution to the picked sections', () => {
    const actions = renderEditor({
      selectedId: 'shout',
      draft: draftOf({ kind: 'substitute', pattern: 'p', replacement: 'r' }),
      protectedSections: ['tool:bash'],
      preview: PREVIEW,
    })
    const picker = screen.getByRole('group', { name: en['rule.field.sections'] })
    fireEvent.click(within(picker).getByRole('button', { name: 'tool:bash' }))
    expect(actions.patchRule).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({ kind: 'substitute', sections: ['tool:bash'] }),
    )
  })

  it('keeps selections visible and removable across queries, including IDs absent from preview', () => {
    const actions = renderEditor({
      selectedId: 'shout',
      draft: draftOf({ kind: 'remove', sections: ['a'] }),
      preview: PREVIEW,
    })
    const picker = within(screen.getByRole('group', { name: en['rule.field.sections'] }))
    const filter = picker.getByLabelText(en['rule.field.filter'])
    fireEvent.change(filter, { target: { value: 'BASH' } })
    expect(picker.queryByRole('button', { name: 'harness:identity' })).toBeNull()
    fireEvent.click(picker.getByRole('button', { name: 'tool:bash' }))
    fireEvent.change(filter, { target: { value: 'other,section' } })
    fireEvent.keyDown(filter, { key: 'Enter', isComposing: true })
    expect(actions.patchRule).toHaveBeenCalledTimes(1)
    expect(picker.getByRole('button', { name: 'tool:bash', pressed: true })).toBeTruthy()
    fireEvent.keyDown(filter, { key: 'Enter' })
    expect(actions.patchRule.mock.lastCall?.[1]).toEqual({ kind: 'remove', sections: ['a', 'tool:bash', 'other,section'] })
    fireEvent.change(filter, { target: { value: 'other,section' } })
    fireEvent.keyDown(filter, { key: 'Enter' })
    expect(actions.patchRule).toHaveBeenCalledTimes(2)
    fireEvent.click(picker.getByRole('button', { name: 'a', pressed: true }))
    expect(actions.patchRule.mock.lastCall?.[1]).toEqual({ kind: 'remove', sections: ['tool:bash', 'other,section'] })
  })

  it('uses each rule’s host-provided names, including an empty list, and allows manual entry', () => {
    const actions = renderEditor({
      selectedId: 'shout',
      draft: draftOf({ kind: 'append', sectionId: 'new', text: 'a' }, { kind: 'rewrite', section: '', text: 'b' }),
      preview: { ...PREVIEW, ruleSectionNames: [[], ['new']] },
    })
    const picker = within(screen.getByRole('group', { name: en['rule.field.section'] }))
    expect(picker.queryByRole('button', { name: 'tool:bash' })).toBeNull()
    fireEvent.click(picker.getByRole('button', { name: 'new' }))
    const filter = picker.getByLabelText(en['rule.field.filter'])
    fireEvent.change(filter, { target: { value: 'unseen' } })
    fireEvent.keyDown(filter, { key: 'Enter' })
    expect(picker.queryByRole('button', { name: 'new', pressed: true })).toBeNull()
    expect(actions.patchRule.mock.lastCall?.[1]).toEqual({ kind: 'rewrite', section: 'unseen', text: 'b' })
    fireEvent.click(screen.getAllByLabelText(en['rule.field.interpolate'])[1]!)
    expect(actions.patchRule.mock.lastCall?.[1]).toEqual({ kind: 'rewrite', section: 'unseen', text: 'b', interpolate: true })
    fireEvent.click(picker.getByRole('button', { name: 'unseen', pressed: true }))
    expect(screen.getByText(en['rule.error.sectionRequired'])).toBeTruthy()
    cleanup()
    renderEditor({
      selectedId: 'shout', draft: draftOf({ kind: 'remove', sections: ['custom'] }),
      preview: { ...PREVIEW, ruleSectionNames: [[]] },
    })
    const empty = within(screen.getByRole('group', { name: en['rule.field.sections'] }))
    expect(empty.queryByRole('button', { name: 'tool:bash' })).toBeNull()
    expect(empty.getByRole('button', { name: 'custom', pressed: true })).toBeTruthy()
  })

  it.each(['rewrite', 'remove'] as const)('blocks protected %s targets from the list and the keyboard', (kind) => {
    const actions = renderEditor({
      selectedId: 'shout', protectedSections: ['tool:bash', 'unseen'],
      draft: draftOf(kind === 'remove' ? { kind, sections: ['a'] } : { kind, section: 'a', text: 'new' }),
      preview: PREVIEW,
    })
    const picker = within(screen.getByRole('group', { name: en[kind === 'rewrite' ? 'rule.field.section' : 'rule.field.sections'] }))
    const refused = picker.getByRole('button', { name: /tool:bash/ })
    expect(refused.hasAttribute('disabled')).toBe(true)
    expect(refused.textContent).toContain(en['rule.field.protected'])
    const filter = picker.getByLabelText(en['rule.field.filter'])
    fireEvent.change(filter, { target: { value: 'unseen' } })
    expect(picker.getByRole('button', { name: /unseen/ }).hasAttribute('disabled')).toBe(true)
    fireEvent.keyDown(filter, { key: 'Enter' })
    expect(actions.patchRule).not.toHaveBeenCalled()
  })

  it('blocks a duplicate created ID, then returns to an omitted ID when cleared', () => {
    const actions = renderEditor({ selectedId: 'shout', draft: draftOf({ kind: 'append', text: 'x' }) })
    const field = screen.getByLabelText(en['rule.field.sectionId'])
    fireEvent.change(field, { target: { value: 'harness:identity' } })
    expect(screen.getByText(translate('rule.error.duplicateSection', { section: 'harness:identity' }))).toBeTruthy()
    expect(field.getAttribute('aria-invalid')).toBe('true')
    fireEvent.change(field, { target: { value: 'not one ID' } })
    expect(screen.getByText(en['rule.error.sectionIdInvalid'])).toBeTruthy()
    expect(screen.getByRole('button', { name: en.save }).hasAttribute('disabled')).toBe(true)
    fireEvent.change(field, { target: { value: '' } })
    expect(actions.patchRule.mock.lastCall?.[1]).toEqual({ kind: 'append', text: 'x' })
    expect(screen.getByRole('button', { name: en.save }).hasAttribute('disabled')).toBe(false)
  })
})

describe('automatic selection in the editor', () => {
  /** The open preset with its model-name patterns unfolded. */
  const renderPatterns = (...args: Parameters<typeof renderPage>) => {
    const actions = renderPage(...args)
    const toggle = screen.getByRole('button', { name: new RegExp(`^${en['autoSelect.models']}`) })
    if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle)
    return actions
  }

  it('lists an automatically selected preset\'s patterns in its row', () => {
    renderPage({
      rows: [{ ...PAGE_READY.rows[1]!, autoSelect: { models: ['deepseek-*'], scopes: ['main'] } }],
    })
    // In a column of its own, and after the facts where the list is too narrow for the column.
    expect(screen.getAllByText(translate('match.mainOnly', { selector: 'deepseek-*' }))).toHaveLength(2)
  })

  it('edits patterns and offers one checkbox per agent scope', () => {
    const actions = renderPatterns({ selectedId: 'shout', draft: { ...draftOf()!, autoScopes: ['main'] } })
    fireEvent.change(screen.getByRole('textbox', { name: en['autoSelect.patterns'] }), { target: { value: 'deepseek-*' } })
    expect(actions.setAutoModels).toHaveBeenCalledWith('deepseek-*')

    const auto = within(screen.getByRole('group', { name: en['autoSelect.models'] }))
    const main = auto.getByRole('checkbox', { name: en['autoSelect.main'] }) as HTMLInputElement
    const subagent = auto.getByRole('checkbox', { name: en['autoSelect.subagent'] }) as HTMLInputElement
    expect([main.checked, subagent.checked]).toEqual([true, false])
    fireEvent.click(subagent)
    expect(actions.setAutoScope).toHaveBeenCalledWith('subagent', true)
  })

  it('offers catalog models by provider and toggles their patterns into the text', () => {
    const actions = renderPatterns({ selectedId: 'shout', draft: { ...draftOf()!, autoModels: 'kimi/*\nmagpie/kimi/k3.1-pro' } })
    const list = screen.getByRole('group', { name: en['autoSelect.catalog'] })
    expect(within(list).getByText('DeepSeek Account')).toBeTruthy()

    const providers = within(list).getAllByRole('checkbox', { name: new RegExp(en['autoSelect.catalogAllModels']) })
    fireEvent.click(providers[1]!)
    expect(actions.setAutoModels).toHaveBeenLastCalledWith('kimi/*\nmagpie/kimi/k3.1-pro\nmagpie/*')

    const exact = within(list).getByRole<HTMLInputElement>('checkbox', { name: /K3\.1 Pro/ })
    expect(exact.checked).toBe(true)
    fireEvent.click(exact)
    expect(actions.setAutoModels).toHaveBeenLastCalledWith('kimi/*')

    fireEvent.click(screen.getByRole('button', { name: en['autoSelect.catalogRefresh'] }))
    expect(actions.refreshModelCatalog).toHaveBeenCalled()
  })

  it('marks a model a typed wildcard already matches', () => {
    renderPatterns({ selectedId: 'shout', draft: { ...draftOf()!, autoModels: 'kimi/*' } })
    const exact = screen.getByRole<HTMLInputElement>('checkbox', { name: /K3\.1 Pro/ })
    expect(exact.checked).toBe(false)
    expect(screen.getByText(en['autoSelect.catalogMatched'])).toBeTruthy()
  })

  it('reports catalog loading, failure, partial, and empty answers', () => {
    renderPatterns({ selectedId: 'shout', draft: draftOf()! }, {}, { status: 'loading', value: null })
    expect(screen.getByText(en['autoSelect.catalogLoading'])).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en['autoSelect.catalogRefresh'] }).disabled).toBe(true)
    cleanup()
    renderPatterns({ selectedId: 'shout', draft: draftOf()! }, {}, {
      status: 'error', value: { ...CATALOG_READY.value, failures: [{ id: 'other', name: 'Other', message: 'down' }] },
    })
    expect(screen.getByText(en['autoSelect.catalogFailed'])).toBeTruthy()
    expect(screen.getByText(en['autoSelect.catalogPartial'])).toBeTruthy()
    cleanup()
    renderPatterns({ selectedId: 'shout', draft: draftOf()! }, {}, { value: { ...CATALOG_READY.value, groups: [] } })
    expect(screen.getByText(en['autoSelect.catalogEmpty'])).toBeTruthy()
  })

  it('blocks saving patterns that apply to no agent', () => {
    renderPatterns({ selectedId: 'shout', draft: { ...draftOf()!, autoModels: 'deepseek-*', autoScopes: [] } })
    expect(screen.getByText(en['autoSelect.error.scopeRequired'])).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.save }).disabled).toBe(true)
    // What blocks the save cannot be folded away.
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${en['autoSelect.models']}`) }))
    expect(screen.getByText(en['autoSelect.error.scopeRequired'])).toBeTruthy()
  })
})

describe('ordering and switching presets on the page', () => {
  it('switches a preset off for every task from its row', () => {
    const actions = renderPage()
    fireEvent.click(screen.getByRole('switch', { name: translate('card.enabled', { name: 'Shout' }) }))
    expect(actions.setEnabled).toHaveBeenCalledWith('shout', false)
  })

  it('marks a switched-off and an exclusive preset', () => {
    renderPage({ rows: [{ ...PAGE_READY.rows[1]!, enabled: false, exclusive: true }] })
    expect(screen.getByRole('switch', { name: translate('card.enabled', { name: 'Shout' }) }).getAttribute('aria-checked')).toBe('false')
    expect(screen.getByText(en['card.exclusive'])).toBeTruthy()
  })

  it('moves a preset with the arrow keys on its handle', () => {
    const actions = renderPage()
    const grip = screen.getByRole('button', { name: translate('card.reorder', { name: 'Shout' }) })
    fireEvent.keyDown(grip, { key: 'ArrowUp' })
    expect(actions.move).toHaveBeenCalledWith('shout', 0)
    fireEvent.keyDown(grip, { key: 'Enter' })
    expect(actions.move).toHaveBeenCalledOnce()
  })

  it('drops a dragged preset behind the card under the pointer', () => {
    const actions = renderPage()
    const cards = screen.getAllByRole('listitem').filter(item => item.querySelector('[draggable]') !== null)
    const [first, second] = cards
    const dataTransfer = { setData: vi.fn(), setDragImage: vi.fn(), effectAllowed: '', dropEffect: '' }
    fireEvent.dragStart(first!.querySelector('[draggable]')!, { dataTransfer })
    // jsdom lays nothing out, so the pointer is on the lower half of every card.
    fireEvent.dragOver(second!, { dataTransfer })
    expect(second!.getAttribute('data-drop-target')).toBe('after')
    fireEvent.drop(second!, { dataTransfer })
    expect(actions.move).toHaveBeenCalledWith('shipped', 1)
    expect(second!.getAttribute('data-drop-target')).toBeNull()
  })

  it('offers no reordering on a read-only roster or while a write runs', () => {
    renderPage({ writable: false })
    expect(screen.queryByRole('button', { name: translate('card.reorder', { name: 'Shout' }) })).toBeNull()
    cleanup()
    renderPage({ busy: true })
    expect(screen.getByRole('button', { name: translate('card.reorder', { name: 'Shout' }) }).getAttribute('aria-disabled')).toBe('true')
  })

  it('names a preset\'s first model selectors and counts the rest', () => {
    renderPage({
      rows: [{
        ...PAGE_READY.rows[1]!,
        match: [{ family: 'claude' }, { family: 'claude', version: '5.5' }, { vendor: 'openai' }, { model: 'gpt-*' }],
      }],
    })
    expect(screen.getByText(`Claude · Claude ${translate('match.version', { version: '5.5' })}`)).toBeTruthy()
    expect(screen.getByText(translate('match.more', { count: '2' }))).toBeTruthy()
  })

  it('makes the open preset exclusive', () => {
    const actions = renderPage({ selectedId: 'shout', draft: draftOf() })
    fireEvent.click(screen.getByRole('switch', { name: en['editor.exclusive'] }))
    expect(actions.setExclusive).toHaveBeenCalledWith(true)
  })
})

describe('the model selectors in the editor', () => {
  const open = (match: PromptTemplateSelector[] = [], modelsDev: Partial<ModelsDevState> = {}) => {
    const actions = renderPage({ selectedId: 'shout', draft: { ...draftOf()!, match } }, {}, {}, modelsDev)
    return actions
  }
  const browse = () => { fireEvent.click(screen.getByRole('button', { name: en['models.add'] })) }
  const tree = () => within(screen.getByRole('list', { name: en['match.tree'] }))

  it('reads the catalog when the tree opens and shows where it came from', () => {
    const actions = open()
    browse()
    expect(actions.ensureModelsDev).toHaveBeenCalled()
    expect(within(screen.getByRole('dialog')).getByRole('status').textContent).toContain('2')
    fireEvent.click(screen.getByRole('button', { name: en['match.refresh'] }))
    expect(actions.refreshModelsDev).toHaveBeenCalledOnce()
  })

  it('picks a family, which covers its sub-families and every model below it', () => {
    const actions = open()
    browse()
    fireEvent.click(tree().getByRole('button', { name: translate('match.expand', { name: 'anthropic' }) }))
    fireEvent.click(tree().getByRole('checkbox', { name: 'Claude' }))
    expect(actions.setMatch).toHaveBeenLastCalledWith([{ family: 'claude' }])

    fireEvent.click(tree().getByRole('button', { name: translate('match.expand', { name: 'Claude' }) }))
    const haiku = tree().getByRole('checkbox', { name: 'Claude Haiku' }) as HTMLInputElement
    expect([haiku.checked, haiku.disabled]).toEqual([true, true])
    expect(within(screen.getByRole('dialog')).getByRole('list', { name: en['match.selected'] }).textContent).toContain('Claude')
  })

  it('picks a version and a single model, and unpicks with a second click', () => {
    const actions = open([{ family: 'claude-sonnet', version: '5.5' }])
    browse()
    fireEvent.click(tree().getByRole('button', { name: translate('match.expand', { name: 'anthropic' }) }))
    fireEvent.click(tree().getByRole('button', { name: translate('match.expand', { name: 'Claude' }) }))
    fireEvent.click(tree().getByRole('button', { name: translate('match.expand', { name: 'Claude Haiku' }) }))
    fireEvent.click(tree().getByRole('checkbox', { name: translate('match.version', { version: '4.5' }) }))
    expect(actions.setMatch).toHaveBeenLastCalledWith([{ family: 'claude-sonnet', version: '5.5' }, { family: 'claude-haiku', version: '4.5' }])
    fireEvent.click(tree().getByRole('checkbox', { name: translate('match.version', { version: '4.5' }) }))
    expect(actions.setMatch).toHaveBeenLastCalledWith([{ family: 'claude-sonnet', version: '5.5' }])
  })

  it('narrows the tree to a search and unfolds the branches that hold hits', () => {
    open()
    browse()
    fireEvent.change(screen.getByRole('textbox', { name: en['match.search'] }), { target: { value: 'haiku' } })
    expect(tree().getByRole('checkbox', { name: 'Claude Haiku 4.5' })).toBeTruthy()
    expect(tree().queryByRole('checkbox', { name: 'Claude Sonnet 5.5' })).toBeNull()
    fireEvent.change(screen.getByRole('textbox', { name: en['match.search'] }), { target: { value: 'nothing-like-this' } })
    expect(screen.getByText(en['match.noResults'])).toBeTruthy()
  })

  it('says when the deployment has no catalog, and shows a refused refresh', () => {
    open([], { status: 'unavailable', hierarchy: null, catalog: null, failure: 'refresh is disabled' })
    browse()
    expect(screen.getByText(en['match.catalogUnavailable'])).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe(translate('match.catalogFailed', { message: 'refresh is disabled' }))
  })

  it('adds a version range by hand and refuses one that is not a requirement', () => {
    const actions = open()
    browse()
    fireEvent.click(screen.getByRole('tab', { name: en['models.manual'] }))
    fireEvent.change(screen.getByRole('textbox', { name: en['match.field.family'] }), { target: { value: 'claude' } })
    fireEvent.change(screen.getByRole('textbox', { name: en['match.field.version'] }), { target: { value: 'latest' } })
    expect(screen.getByText(en['match.error.version'])).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: en['match.field.version'] }), { target: { value: '>=5 <6' } })
    fireEvent.click(screen.getByRole('button', { name: en['match.add'] }))
    expect(actions.setMatch).toHaveBeenLastCalledWith([{ family: 'claude', version: '>=5 <6' }])
    expect(within(screen.getByRole('dialog')).getByText(`Claude ${translate('match.versionRange', { range: '>=5 <6' })}`)).toBeTruthy()
  })

  it('says under the chosen models which version the Host would refuse', () => {
    open([{ family: 'claude', version: 'latest' }])
    expect(screen.getByRole('alert').textContent).toBe(en['match.error.version'])
    expect(screen.getByText(en.saveBlocked)).toBeTruthy()
  })

  it('removes a chosen selector and narrows every selector to one agent kind', () => {
    const actions = open([{ family: 'claude' }, { vendor: 'openai' }])
    const scopes = within(screen.getByRole('group', { name: en['autoSelect.scope'] }))
    fireEvent.click(scopes.getByRole('checkbox', { name: en['autoSelect.subagent'] }))
    expect(actions.setMatch).toHaveBeenLastCalledWith([{ family: 'claude', scopes: ['main'] }, { vendor: 'openai', scopes: ['main'] }])
    // The last checked kind cannot be unchecked: no kind would read as every agent.
    expect(scopes.getByRole<HTMLInputElement>('checkbox', { name: en['autoSelect.main'] }).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: translate('match.remove', { selector: translate('match.mainOnly', { selector: 'Claude' }) }) }))
    expect(actions.setMatch).toHaveBeenLastCalledWith([{ vendor: 'openai', scopes: ['main'] }])
  })
})

describe('the stack preview', () => {
  it('names the preset that made each section and words other presets\' warnings with their name', () => {
    renderPage({
      selectedId: 'shout',
      draft: draftOf({ kind: 'replace', text: 'ALL' }),
      preview: {
        ...PAGE_READY.preview,
        templates: ['shipped', 'shout'],
        sections: [{ name: 'harness:identity', text: 'identity' }, { name: 'shout:1', text: 'ALL', fromTemplate: 'shout', fromRule: 0 }],
        warnings: [
          { code: 'earlier-templates-replaced', rule: 0, template: 'shout' },
          { code: 'no-match', rule: 1, template: 'shipped' },
        ],
      },
    })
    expect(screen.getByText(translate('preview.fromTemplate', { name: 'Shout' }))).toBeTruthy()
    // The replace warning stands beside the rule that caused it.
    const rule = screen.getByRole('listitem', { name: `1. ${en['rule.replace.name']}` })
    expect(within(rule).getByText(en['rule.replacedEarlier'])).toBeTruthy()
    expect(screen.getByText(translate('preview.inTemplate', {
      template: 'Shipped', warning: translate('preview.warn.noMatch', { position: '2' }),
    }))).toBeTruthy()
  })

  it('switches between the task\'s stack and the preset alone', () => {
    const actions = renderPage({ selectedId: 'shout', draft: draftOf() })
    chooseFrom(new RegExp(en['preview.withStack']), en['preview.alone'])
    expect(actions.setPreviewScope).toHaveBeenCalledWith('alone')
  })
})

const TARGETS: DefaultTargetsState = {
  item: { kind: 'prompt-preset', id: 'shout' }, status: 'ready', view: null, draft: null, dirty: false, saving: false, problem: null,
}

describe('the page of a preset with the session defaults plugin', () => {
  const page = (state: Partial<PromptPresetPageState> = {}, overrides: Record<string, unknown> = {}) => {
    const renderFactorySlot = vi.fn((name: string, _props: Record<string, unknown>) => <div data-testid={name} />)
    const draft = { ...draftOf({ kind: 'append', text: 'x' })!, dirty: false }
    const shown = { layeredDefaults: true, targets: TARGETS, selectedId: 'shout', draft, ...state }
    const actions = renderPage(shown, { renderFactorySlot, ...overrides })
    const propsOf = (name: string): Record<string, unknown> | undefined =>
      renderFactorySlot.mock.calls.findLast(call => call[0] === name)?.[1]
    return { actions, propsOf }
  }

  it('marks where each preset of the list is a default', () => {
    const { propsOf } = page({ selectedId: null, draft: null, targets: null })
    const rows = within(screen.getByRole('list', { name: en.nav })).getAllByRole('listitem')
    expect(screen.getAllByTestId('sessionDefaults.usedBy')).toHaveLength(rows.length)
    expect(propsOf('sessionDefaults.usedBy')).toMatchObject({ item: { kind: 'prompt-preset' } })
  })

  it('edits the name and description on one line, beside where the preset is a default and what a session gets', () => {
    const { actions, propsOf } = page()
    fireEvent.change(screen.getByRole('textbox', { name: en.presetName }), { target: { value: 'Loud' } })
    fireEvent.change(screen.getByRole('textbox', { name: en.presetDescription }), { target: { value: 'All caps' } })
    expect(actions.setName).toHaveBeenCalledWith('Loud')
    expect(actions.setDescription).toHaveBeenCalledWith('All caps')
    expect(propsOf('sessionDefaults.targets')).toEqual({
      targets: TARGETS, disabled: false, onChange: actions.changeTargets, onReload: actions.reloadTargets,
    })
    expect(propsOf('sessionDefaults.result')).toMatchObject({
      targets: TARGETS, draft: { kind: 'prompt-preset', id: 'shout', document: { name: 'Shout', rules: [{ kind: 'append', text: 'x' }] } },
    })
    fireEvent.click(screen.getByRole('switch', { name: en['editor.exclusive'] }))
    expect(actions.setExclusive).toHaveBeenCalledWith(true)
  })

  it('takes the id of a new preset, and says what is wrong with it', () => {
    const { actions } = page({ selectedId: null, draft: { ...draftOf()!, id: 'Loud', creating: true } }, {
      idBlocker: () => ({ key: 'idInvalid' }),
    })
    expect(screen.getByRole('alert').textContent).toBe(en.idInvalid)
    fireEvent.change(screen.getByRole('textbox', { name: en.presetId }), { target: { value: 'loud' } })
    expect(actions.setId).toHaveBeenCalledWith('loud')
    cleanup()
    page({ selectedId: null, draft: { ...draftOf()!, id: '', creating: true } }, { idBlocker: () => ({ key: 'idRequired' }) })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('stops being the deployment’s default from its chip', () => {
    const { actions, propsOf } = page({ defaultId: 'shout' })
    const { builtin } = propsOf('sessionDefaults.targets') as { builtin: { onRemove: () => void } }
    builtin.onRemove()
    expect(actions.dropDefault).toHaveBeenCalledOnce()
    cleanup()
    const dropped = page({ defaultId: 'shout', defaultDropped: true })
    expect(dropped.propsOf('sessionDefaults.targets')).not.toHaveProperty('builtin')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.save }).disabled).toBe(false)
  })

  it('keeps the model conditions behind one row that counts them', () => {
    const { actions } = page({ draft: { ...draftOf()!, dirty: false, match: [{ vendor: 'anthropic' }], autoModels: 'deepseek-*' } })
    const row = screen.getByRole('button', { name: `${en['autoSelect.models']}2` })
    expect(row.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('textbox', { name: en['autoSelect.patterns'] })).toBeNull()
    fireEvent.click(row)
    fireEvent.change(screen.getByRole('textbox', { name: en['autoSelect.patterns'] }), { target: { value: 'deepseek-r*' } })
    expect(actions.setAutoModels).toHaveBeenCalledWith('deepseek-r*')
    fireEvent.click(row)
    expect(screen.queryByRole('textbox', { name: en['autoSelect.patterns'] })).toBeNull()
  })

  it('shows model conditions that cannot be saved', () => {
    page({ draft: { ...draftOf()!, autoModels: 'deepseek-*', autoScopes: [] } })
    expect(screen.getByText(en['autoSelect.error.scopeRequired'])).toBeTruthy()
  })

  it('unfolds what the preset does to the prompt under the result', () => {
    page()
    const row = screen.getByRole('button', { name: en['preview.text'] })
    expect(screen.queryByRole('region', { name: en['preview.heading'] })).toBeNull()
    fireEvent.click(row)
    expect(screen.getByRole('region', { name: en['preview.heading'] })).toBeTruthy()
    fireEvent.click(row)
    expect(screen.queryByRole('region', { name: en['preview.heading'] })).toBeNull()
  })

  it('offers to save changed layers, and names the part that was not saved', () => {
    const dirty = { ...TARGETS, dirty: true }
    page({ targets: dirty })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.save }).disabled).toBe(false)
    cleanup()
    page({ targets: dirty, targetsUnsaved: true })
    expect(screen.getByText(en.targetsUnsaved)).toBeTruthy()
    cleanup()
    page({ targets: { ...dirty, problem: { kind: 'failed', reason: 'offline' } }, targetsUnsaved: true })
    expect(screen.getByText(translate('targetsUnsavedReason', { reason: 'offline' }))).toBeTruthy()
  })

  it('copies a preset without unsaved edits, and leaves the default to its page', () => {
    const { actions } = page({ draft: null, selectedId: null, targets: null })
    const menu = (): void => { fireEvent.click(screen.getByRole('button', { name: translate('actions', { name: 'Shout' }) })) }
    menu()
    expect(screen.queryByRole('menuitem', { name: en.setDefault })).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: en.duplicate }))
    expect(actions.duplicate).toHaveBeenCalledWith('shout', translate('copyName', { name: 'Shout' }))
    cleanup()
    page({ targets: { ...TARGETS, dirty: true } })
    menu()
    expect(screen.getByRole<HTMLButtonElement>('menuitem', { name: en.duplicate }).disabled).toBe(true)
  })

  it('says why a preset was not deleted', () => {
    page({ draft: null, targets: null, pendingDelete: 'shout', deleteRefused: {} })
    expect(screen.getByText(en.deleteLayered)).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe(en.deleteRefused)
    cleanup()
    page({ draft: null, targets: null, pendingDelete: 'shout', deleteRefused: { reason: 'offline' } })
    expect(screen.getByRole('alert').textContent).toBe(translate('deleteRefusedReason', { reason: 'offline' }))
  })
})
