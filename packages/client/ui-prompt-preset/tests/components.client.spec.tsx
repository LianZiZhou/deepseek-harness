// @vitest-environment jsdom
/**
 * The two surfaces, fed plain props: the task header's switcher and the
 * settings page with its rule editor and preview.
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
import { PromptPresetSection } from '../src/client/PromptPresetSection.tsx'
import type { PromptPresetSectionProps } from '../src/client/PromptPresetSection.tsx'
import { PromptPresetPreview } from '../src/client/PromptPreview.tsx'
import { TextArea } from '../src/client/TextArea.tsx'
import type { ModelCatalogState, ModelsDevState, PromptPresetSeatState, PromptPresetSectionState } from '../src/client/index.ts'
import { mintRuleKey } from '../src/client/preset-model.ts'
import { en } from '../src/client/locales.ts'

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

const SECTION_READY: PromptPresetSectionState = {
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
  create: null,
  pendingDelete: null,
  deleting: false,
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
}

/** The open draft used by the editor tests. */
function draftOf(...rules: PromptPresetSectionState['rows'][number]['rules']): PromptPresetSectionState['draft'] {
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

const CATALOG_READY: ModelCatalogState = {
  status: 'ready',
  partial: false,
  groups: [
    { id: 'deepseek-account', name: 'DeepSeek Account', models: [{ id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash' }] },
    { id: 'magpie', name: 'Magpie', models: [{ id: 'kimi/k3.1-pro', name: 'K3.1 Pro' }] },
  ],
}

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

function renderSection(
  state: Partial<PromptPresetSectionState> = {},
  overrides: Record<string, unknown> = {},
  catalog: Partial<ModelCatalogState> = {},
  modelsDev: Partial<ModelsDevState> = {},
) {
  const store = createSnapshotStore<PromptPresetSectionState>({ ...SECTION_READY, ...state })
  const catalogStore = createSnapshotStore<ModelCatalogState>({ ...CATALOG_READY, ...catalog })
  const modelsDevStore = createSnapshotStore<ModelsDevState>({ ...MODELS_DEV_READY, ...modelsDev })
  const localeStore = createSnapshotStore({ active: 'en' })
  const actions = {
    load: () => Promise.resolve(),
    select: vi.fn(),
    confirmSwitch: vi.fn(),
    cancelSwitch: vi.fn(),
    beginCreate: vi.fn(),
    cancelCreate: vi.fn(),
    patchCreate: vi.fn(),
    confirmCreate: () => Promise.resolve(),
    createBlocker: () => undefined,
    setName: vi.fn(),
    setDescription: vi.fn(),
    setAutoModels: vi.fn(),
    setAutoScope: vi.fn(),
    ensureModelCatalog: vi.fn(),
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
    hasSession: () => true,
    ...overrides,
  }
  const props = {
    // The settings shell's own close, which the page must not take for its editor's.
    close: vi.fn(),
    usePromptPresetSection: bindSnapshotSelector(store),
    usePromptPresetModelCatalog: bindSnapshotSelector(catalogStore),
    usePromptPresetModelsDev: bindSnapshotSelector(modelsDevStore),
    useLocale: bindSnapshotSelector(localeStore),
    t: translate,
    ...actions,
  } as PromptPresetSectionProps
  render(<PromptPresetSection {...props} />)
  return actions
}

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

  it('shows no preset when the task selected none', () => {
    renderSeat({}, {
      useSessions: <Selected,>(selector: (value: never) => Selected): Selected =>
        selector({ byId: { [SESSION]: { projectionValues: {} } } } as never),
    })
    expect(screen.getByRole('button', { name: SEAT_NAME }).textContent)
      .toContain(en['seat.none'])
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

describe('the settings page', () => {
  it('renders nothing when the deployment stores no presets', () => {
    renderSection({ status: 'unavailable' })
    expect(screen.queryByText(en.nav)).toBeNull()
  })

  it('lists the roster, marking the default and the built-in rows', () => {
    renderSection()
    expect(screen.getByText('Shipped')).toBeTruthy()
    expect(screen.getByText(en.defaultTag)).toBeTruthy()
    expect(screen.getByText(en.builtIn)).toBeTruthy()
    expect(screen.getByText(translate('ruleCount', { count: '1' }))).toBeTruthy()
  })

  it('opens a preset, makes one default, and asks before deleting', () => {
    const actions = renderSection()
    fireEvent.click(screen.getByRole('button', { name: `${en.edit}: Shout` }))
    expect(actions.select).toHaveBeenCalledWith('shout')

    fireEvent.click(screen.getByRole('button', { name: en.setDefault }))
    expect(actions.setDefault).toHaveBeenCalledWith('shout')

    fireEvent.click(screen.getByRole('button', { name: `${en.deletePreset}: Shout` }))
    expect(actions.confirmDelete).toHaveBeenCalledWith('shout')
    // A preset the deployment ships cannot be deleted from here.
    expect(screen.queryByRole('button', { name: `${en.deletePreset}: Shipped` })).toBeNull()
  })

  it('stops using the default preset by default', () => {
    const actions = renderSection()
    fireEvent.click(screen.getByRole('button', { name: en.clearDefault }))
    expect(actions.setDefault).toHaveBeenCalledWith('')
  })

  it('closes the open editor from its card and from Cancel', () => {
    const actions = renderSection({ selectedId: 'shout', draft: draftOf({ kind: 'append', text: 'x' }) })
    const toggle = screen.getByRole('button', { name: `${en.edit}: Shout` })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(toggle)
    fireEvent.click(screen.getByRole('button', { name: en.cancel }))
    expect(actions.closeEditor).toHaveBeenCalledTimes(2)
    expect(actions.select).not.toHaveBeenCalled()
  })

  it('shows a read-only roster without write actions', () => {
    renderSection({ writable: false })
    expect(screen.getByText(en.readOnly)).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.setDefault })).toBeNull()
    expect(screen.queryByRole('button', { name: `${en.deletePreset}: Shout` })).toBeNull()
    expect(screen.queryByText(en.newPreset)).toBeNull()
  })

  it('shows only the header until the first read answers', () => {
    renderSection({ status: 'loading', rows: [] })
    expect(screen.getByText(en.nav)).toBeTruthy()
    expect(screen.queryByText(en.newPreset)).toBeNull()
  })

  it('offers a retry when the first read failed', () => {
    const load = vi.fn(() => Promise.resolve())
    renderSection({ status: 'error', rows: [], error: 'offline' }, { load })
    expect(screen.getByRole('alert').textContent).toBe(translate('error', { message: 'offline' }))
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('words a failed first read that named no reason', () => {
    renderSection({ status: 'error', rows: [], error: null })
    expect(screen.getByRole('alert').textContent).toBe(translate('error', { message: '' }))
  })

  it('shows a preset’s description beside its rule count', () => {
    renderSection({ rows: [{ ...SECTION_READY.rows[1]!, description: 'Loud answers.' }] })
    expect(screen.getByText(`Loud answers. · ${translate('ruleCount', { count: '1' })}`)).toBeTruthy()
  })

  it('offers every rule kind and adds the chosen one', () => {
    const actions = renderSection({ selectedId: 'shout', draft: draftOf({ kind: 'append', text: 'x' }) })
    fireEvent.click(screen.getByText(en.addRule))
    fireEvent.click(screen.getByText(en['rule.substitute.name']))
    expect(actions.addRule).toHaveBeenCalledWith('substitute')
  })

  it('blocks Save while a rule is unusable, and offers it once the rule is fixed', () => {
    renderSection({ selectedId: 'shout', draft: draftOf({ kind: 'remove', sections: [] }) })
    expect(screen.getByText(en.saveBlocked)).toBeTruthy()
    expect(screen.getByText(en['rule.error.sectionsRequired'])).toBeTruthy()
    expect(screen.getByRole('button', { name: en.save }).getAttribute('disabled')).not.toBeNull()

    cleanup()
    const actions = renderSection({ selectedId: 'shout', draft: draftOf({ kind: 'append', text: 'x' }) })
    fireEvent.click(screen.getByRole('button', { name: en.save }))
    expect(actions.save).toHaveBeenCalledOnce()
  })

  it('disables the move buttons at the ends of the stack', () => {
    renderSection({
      selectedId: 'shout',
      draft: draftOf({ kind: 'append', text: 'a' }, { kind: 'append', text: 'b' }),
    })
    const cards = screen.getAllByRole('listitem').filter(item => item.getAttribute('aria-label') !== null)
    const first = within(cards[0]!).getByRole('button', { name: en['rule.moveUp'] })
    const last = within(cards[1]!).getByRole('button', { name: en['rule.moveDown'] })
    expect(first.hasAttribute('disabled')).toBe(true)
    expect(last.hasAttribute('disabled')).toBe(true)
  })

  it('marks a rule an earlier replace leaves nothing to act on', () => {
    renderSection({
      selectedId: 'shout',
      draft: draftOf({ kind: 'replace', text: 'only' }, { kind: 'remove', sections: ['x'] }),
    })
    expect(screen.getByText(en['rule.badge.shadowed'])).toBeTruthy()
  })

  it('refuses a second enabled replace', () => {
    renderSection({
      selectedId: 'shout',
      draft: draftOf({ kind: 'replace', text: 'a' }, { kind: 'replace', text: 'b' }),
    })
    expect(screen.getByText(en['rule.error.replaceDuplicate'])).toBeTruthy()
  })

  it('shows a pattern the engine rejects, beside its field', () => {
    renderSection({
      selectedId: 'shout',
      draft: draftOf({ kind: 'substitute', pattern: '(', replacement: '' }),
    })
    expect(screen.getByText(/not valid/)).toBeTruthy()
  })

  it('asks before discarding a dirty draft, and before deleting', () => {
    const switching = renderSection({ pendingSwitch: { to: 'other' } })
    expect(screen.getByText(en.unsavedTitle)).toBeTruthy()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.unsavedDiscard }))
    expect(switching.confirmSwitch).toHaveBeenCalledOnce()

    cleanup()
    const deleting = renderSection({ pendingDelete: 'shout' })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.deleteConfirm }))
    expect(deleting.remove).toHaveBeenCalledOnce()
  })

  it('creates a preset through the dialog, and reports what blocks it', () => {
    const actions = renderSection(
      { create: { id: 'Not Valid', name: '', saving: false, error: null } },
      { createBlocker: () => ({ key: 'idInvalid' }) },
    )
    expect(screen.getByText(en.idInvalid)).toBeTruthy()
    expect(screen.getByRole('textbox', { name: en.presetId }).getAttribute('aria-invalid')).toBe('true')
    fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: en.cancel })[0]!)
    expect(actions.cancelCreate).toHaveBeenCalled()
  })

  it('waits for an id before calling a blank one wrong', () => {
    renderSection(
      { create: { id: '', name: '', saving: false, error: null } },
      { createBlocker: () => ({ key: 'idRequired' }) },
    )
    expect(screen.queryByText(en.idRequired)).toBeNull()
    expect(screen.getByRole('button', { name: en.create }).hasAttribute('disabled')).toBe(true)
  })

  it('creates from the keyboard, and only once the id is usable', () => {
    const confirmCreate = vi.fn(() => Promise.resolve())
    renderSection({ create: { id: 'terse', name: '', saving: false, error: null } }, { confirmCreate })
    fireEvent.submit(screen.getByRole('textbox', { name: en.presetId }))
    expect(confirmCreate).toHaveBeenCalledOnce()

    cleanup()
    const blocked = vi.fn(() => Promise.resolve())
    renderSection(
      { create: { id: 'Bad', name: '', saving: false, error: null } },
      { confirmCreate: blocked, createBlocker: () => ({ key: 'idInvalid' }) },
    )
    fireEvent.submit(screen.getByRole('textbox', { name: en.presetId }))
    expect(blocked).not.toHaveBeenCalled()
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
        preview={SECTION_READY.preview}
        hasSession={false}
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
          ...SECTION_READY.preview,
          baseline: [
            { name: 'harness:identity', text: 'identity' },
            { name: 'tool:bash', text: 'bash' },
          ],
          sections: [
            { name: 'harness:identity', text: 'IDENTITY' },
            { name: 'prompt-preset:append-0', text: 'LOUD', fromRule: 0 },
          ],
        }}
        hasSession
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
        preview={{ ...SECTION_READY.preview, prompt: 'FINAL PROMPT' }}
        hasSession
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
          ...SECTION_READY.preview,
          status: 'loading',
          warnings: [
            { code: 'no-match', rule: 1 },
            { code: 'unknown-section', section: 'tool:absent' },
            { code: 'weird' as never, detail: 'raw text' },
          ],
        }}
        hasSession
        onRefresh={vi.fn()}
        t={translate as never}
      />,
    )
    expect(screen.getByText(translate('preview.warn.noMatch', { position: '2' }))).toBeTruthy()
    expect(screen.getByText(translate('preview.warn.unknownSection', { section: 'tool:absent' }))).toBeTruthy()
    expect(screen.getByText('raw text')).toBeTruthy()
    expect(screen.getByText(en['preview.loading'])).toBeTruthy()
  })

  it('reports a failed preview', () => {
    render(
      <PromptPresetPreview
        scope="stack"
        onScope={vi.fn()}
        draftId="shout"
        names={{}}
        preview={{ ...SECTION_READY.preview, status: 'error', error: 'boom' }}
        hasSession
        onRefresh={vi.fn()}
        t={translate as never}
      />,
    )
    expect(screen.getByText(translate('preview.error', { message: 'boom' }))).toBeTruthy()
  })
})

describe('the multi-line field', () => {
  it('reports each keystroke and grows with its text', () => {
    const onChange = vi.fn()
    render(<TextArea value="a" onChange={onChange} ariaLabel="body" rows={2} maxRows={4} />)
    const field = screen.getByLabelText('body')
    fireEvent.change(field, { target: { value: 'ab' } })
    expect(onChange).toHaveBeenCalledWith('ab')
    expect(field.getAttribute('style')).toContain('height')
  })

  it('marks itself rejected and refuses edits when disabled', () => {
    render(<TextArea value="" onChange={vi.fn()} ariaLabel="body" invalid monospace disabled />)
    const field = screen.getByLabelText('body')
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(field.hasAttribute('disabled')).toBe(true)
  })
})

describe('the rule editor', () => {
  it('reports a rename, a redescription, and a rule edit', () => {
    const actions = renderSection({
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
    const actions = renderSection({
      selectedId: 'shout',
      draft: draftOf({ kind: 'append', text: 'a' }, { kind: 'append', text: 'b' }),
    })
    const cards = screen.getAllByRole('listitem').filter(item => item.getAttribute('aria-label') !== null)

    fireEvent.click(within(cards[0]!).getByRole('switch'))
    expect(actions.setRuleEnabled).toHaveBeenCalledWith(expect.any(String), false)

    fireEvent.click(within(cards[1]!).getByRole('button', { name: en['rule.moveUp'] }))
    expect(actions.moveRule).toHaveBeenCalledWith(expect.any(String), -1)

    fireEvent.click(within(cards[0]!).getByRole('button', { name: en['rule.delete'] }))
    expect(actions.removeRule).toHaveBeenCalledOnce()
  })

  it('edits a removal list and a substitution, and offers the interpolation switch', () => {
    const actions = renderSection({
      selectedId: 'shout',
      draft: draftOf(
        { kind: 'remove', sections: ['a'] },
        { kind: 'substitute', pattern: 'p', flags: 'g', replacement: 'r' },
      ),
    })
    const cards = screen.getAllByRole('listitem').filter(item => item.getAttribute('aria-label') !== null)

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
    renderSection({
      selectedId: 'shout',
      draft: draftOf({ kind: 'prepend', text: 'a', enabled: false }),
    })
    expect(screen.getByText(en['rule.badge.disabled'])).toBeTruthy()
    expect(screen.getByLabelText(en['rule.field.text']).hasAttribute('disabled')).toBe(true)
  })

  it('offers the interpolation switch on a text rule', () => {
    const actions = renderSection({
      selectedId: 'shout',
      draft: draftOf({ kind: 'prepend', text: 'a' }),
    })
    fireEvent.click(screen.getByLabelText(en['rule.field.interpolate']))
    expect(actions.patchRule).toHaveBeenCalledWith(expect.any(String), {
      kind: 'prepend', text: 'a', interpolate: true,
    })
  })

  it('refreshes the preview and says an empty stack is empty', () => {
    const actions = renderSection({ selectedId: 'shout', draft: draftOf() })
    expect(screen.getByText(en.rulesEmpty)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['preview.refresh'] }))
    expect(actions.refreshPreview).toHaveBeenCalledOnce()
  })

  it('reports a refused save and a refused roster read', () => {
    renderSection({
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

  it('offers the first preset on an empty roster, and says a read-only one is empty', () => {
    const actions = renderSection({ rows: [] })
    expect(screen.queryByText(en.rosterEmpty)).toBeNull()
    fireEvent.click(screen.getByText(en.newPreset))
    expect(actions.beginCreate).toHaveBeenCalledOnce()

    cleanup()
    renderSection({ rows: [], writable: false })
    expect(screen.getByText(en.rosterEmpty)).toBeTruthy()
  })

  it('edits the create dialog and confirms it', () => {
    const actions = renderSection({ create: { id: 'terse', name: '', saving: false, error: 'taken' } })
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.change(dialog.getByLabelText(en.presetId), { target: { value: 'terser' } })
    expect(actions.patchCreate).toHaveBeenCalledWith({ id: 'terser' })
    fireEvent.change(dialog.getByLabelText(en.displayName), { target: { value: 'Terser' } })
    expect(actions.patchCreate).toHaveBeenCalledWith({ name: 'Terser' })
    expect(screen.getByText(translate('error', { message: 'taken' }))).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: en.create }))
  })

  it('keeps editing when the unsaved question is dismissed', () => {
    const actions = renderSection({ pendingSwitch: { to: null } })
    fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: en.unsavedKeep })[0]!)
    expect(actions.cancelSwitch).toHaveBeenCalled()
  })

  it('cancels a delete from every affordance the dialog offers', () => {
    const actions = renderSection({ pendingDelete: 'shout' })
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
    const actions = renderSection({ selectedId: 'shout', draft: draftOf({ kind: 'append', text: 'a' }) })
    fireEvent.click(screen.getByText(en.addRule))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(actions.addRule).not.toHaveBeenCalled()
  })

  it('closes the create dialog from its own close affordance', () => {
    const actions = renderSection({ create: { id: '', name: '', saving: true, error: null } })
    expect(screen.getByText(en.creating)).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(actions.cancelCreate).toHaveBeenCalled()
  })

  it('closes the delete dialog from its own close affordance', () => {
    const actions = renderSection({ pendingDelete: 'shout', deleting: true })
    expect(screen.getByText(en.deleting)).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(actions.confirmDelete).toHaveBeenCalledWith(null)
  })

  it('moves a rule later from its own card', () => {
    const actions = renderSection({
      selectedId: 'shout',
      draft: draftOf({ kind: 'append', text: 'a' }, { kind: 'append', text: 'b' }),
    })
    const cards = screen.getAllByRole('listitem').filter(item => item.getAttribute('aria-label') !== null)
    fireEvent.click(within(cards[0]!).getByRole('button', { name: en['rule.moveDown'] }))
    expect(actions.moveRule).toHaveBeenCalledWith(expect.any(String), 1)
  })

  it('marks a protected section and locates a warning with no rule of its own', () => {
    render(
      <PromptPresetPreview
        scope="stack"
        onScope={vi.fn()}
        draftId="shout"
        names={{}}
        preview={{
          ...SECTION_READY.preview,
          sections: [{ name: 'tools:ptc-only', text: 'ptc', protectedSection: true }],
          warnings: [{ code: 'empty-prompt' }],
        }}
        hasSession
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
    renderSection({ selectedId: 'shout', draft: draftOf({ kind: 'append', text: '' }) })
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
        preview={{ ...SECTION_READY.preview, status: 'error', error: null }}
        hasSession
        onRefresh={vi.fn()}
        t={translate as never}
      />,
    )
    expect(screen.getByRole('alert').textContent).toBe(translate('preview.error', { message: '' }))
  })
})

describe('the insert rule card', () => {
  it('adds its exact anchor with Enter, then edits its text', () => {
    const actions = renderSection({
      selectedId: 'shout',
      draft: draftOf({ kind: 'insert', after: 'harness:identity', text: 'HERE.' }),
    })
    const card = screen.getAllByRole('listitem').find(item => item.getAttribute('aria-label') !== null)!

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
    const actions = renderSection({
      selectedId: 'shout',
      draft: draftOf({ kind: 'insert', after: 'harness:identity', text: 'On {{model}}.' }),
    })
    const card = screen.getAllByRole('listitem').find(item => item.getAttribute('aria-label') !== null)!

    fireEvent.click(within(card).getByLabelText(en['rule.field.interpolate']))
    expect(actions.patchRule).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ kind: 'insert', interpolate: true }),
    )
  })

  it('picks its anchor from the sections the preview names', () => {
    const actions = renderSection({
      selectedId: 'shout',
      draft: draftOf({ kind: 'insert', after: 'harness:identity', text: 'HERE.' }),
      preview: {
        ...SECTION_READY.preview,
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
    renderSection({
      selectedId: 'shout',
      draft: draftOf({ kind: 'insert', after: '', text: 'HERE.' }),
    })
    expect(screen.getAllByRole('alert').map(node => node.textContent))
      .toContain(en['rule.error.anchorRequired'])

    cleanup()
    renderSection({
      selectedId: 'shout',
      draft: draftOf({ kind: 'insert', after: 'harness:identity', text: '' }),
    })
    expect(screen.getAllByRole('alert').map(node => node.textContent))
      .toContain(en['rule.error.textRequired'])
  })
})

describe('picking sections', () => {
  const PREVIEW = {
    ...SECTION_READY.preview,
    baseline: [{ name: 'harness:identity', text: 'identity' }, { name: 'tool:bash', text: 'bash' }],
  }

  it('toggles a removal target in and out of the list', () => {
    const actions = renderSection({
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
    const actions = renderSection({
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
    const actions = renderSection({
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
    const actions = renderSection({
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
    renderSection({
      selectedId: 'shout', draft: draftOf({ kind: 'remove', sections: ['custom'] }),
      preview: { ...PREVIEW, ruleSectionNames: [[]] },
    })
    const empty = within(screen.getByRole('group', { name: en['rule.field.sections'] }))
    expect(empty.queryByRole('button', { name: 'tool:bash' })).toBeNull()
    expect(empty.getByRole('button', { name: 'custom', pressed: true })).toBeTruthy()
  })

  it.each(['rewrite', 'remove'] as const)('blocks protected %s targets from the list and the keyboard', (kind) => {
    const actions = renderSection({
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
    const actions = renderSection({ selectedId: 'shout', draft: draftOf({ kind: 'append', text: 'x' }) })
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
  it('lists an automatically selected preset\'s patterns on its card', () => {
    renderSection({
      rows: [{ ...SECTION_READY.rows[1]!, autoSelect: { models: ['deepseek-*'], scopes: ['main'] } }],
    })
    expect(screen.getByText(translate('match.mainOnly', { selector: 'deepseek-*' }))).toBeTruthy()
  })

  it('edits patterns and offers one checkbox per agent scope', () => {
    const actions = renderSection({ selectedId: 'shout', draft: { ...draftOf()!, autoScopes: ['main'] } })
    fireEvent.change(screen.getByRole('textbox', { name: en['autoSelect.models'] }), { target: { value: 'deepseek-*' } })
    expect(actions.setAutoModels).toHaveBeenCalledWith('deepseek-*')

    const auto = within(screen.getByRole('group', { name: en['autoSelect.heading'] }))
    const main = auto.getByRole('checkbox', { name: en['autoSelect.main'] }) as HTMLInputElement
    const subagent = auto.getByRole('checkbox', { name: en['autoSelect.subagent'] }) as HTMLInputElement
    expect([main.checked, subagent.checked]).toEqual([true, false])
    fireEvent.click(subagent)
    expect(actions.setAutoScope).toHaveBeenCalledWith('subagent', true)
  })

  it('offers catalog models by provider and toggles their patterns into the text', () => {
    const actions = renderSection({ selectedId: 'shout', draft: { ...draftOf()!, autoModels: 'kimi/*\nmagpie/kimi/k3.1-pro' } })
    expect(actions.ensureModelCatalog).toHaveBeenCalled()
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
    renderSection({ selectedId: 'shout', draft: { ...draftOf()!, autoModels: 'kimi/*' } })
    const exact = screen.getByRole<HTMLInputElement>('checkbox', { name: /K3\.1 Pro/ })
    expect(exact.checked).toBe(false)
    expect(screen.getByText(en['autoSelect.catalogMatched'])).toBeTruthy()
  })

  it('reports catalog loading, failure, partial, and empty answers', () => {
    renderSection({ selectedId: 'shout', draft: draftOf()! }, {}, { status: 'loading', groups: [] })
    expect(screen.getByText(en['autoSelect.catalogLoading'])).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en['autoSelect.catalogRefresh'] }).disabled).toBe(true)
    cleanup()
    renderSection({ selectedId: 'shout', draft: draftOf()! }, {}, { status: 'error', partial: true })
    expect(screen.getByText(en['autoSelect.catalogFailed'])).toBeTruthy()
    expect(screen.getByText(en['autoSelect.catalogPartial'])).toBeTruthy()
    cleanup()
    renderSection({ selectedId: 'shout', draft: draftOf()! }, {}, { groups: [] })
    expect(screen.getByText(en['autoSelect.catalogEmpty'])).toBeTruthy()
  })

  it('blocks saving patterns that apply to no agent', () => {
    renderSection({ selectedId: 'shout', draft: { ...draftOf()!, autoModels: 'deepseek-*', autoScopes: [] } })
    expect(screen.getByText(en['autoSelect.error.scopeRequired'])).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.save }).disabled).toBe(true)
  })
})

describe('ordering and switching presets on the page', () => {
  it('switches a preset off for every task from its card', () => {
    const actions = renderSection()
    fireEvent.click(screen.getByRole('switch', { name: translate('card.enabled', { name: 'Shout' }) }))
    expect(actions.setEnabled).toHaveBeenCalledWith('shout', false)
  })

  it('marks a switched-off and an exclusive preset', () => {
    renderSection({ rows: [{ ...SECTION_READY.rows[1]!, enabled: false, exclusive: true }] })
    expect(screen.getByText(en['card.disabled'])).toBeTruthy()
    expect(screen.getByText(en['card.exclusive'])).toBeTruthy()
  })

  it('moves a preset with the arrow keys on its handle', () => {
    const actions = renderSection()
    const grip = screen.getByRole('button', { name: translate('card.reorder', { name: 'Shout' }) })
    fireEvent.keyDown(grip, { key: 'ArrowUp' })
    expect(actions.move).toHaveBeenCalledWith('shout', 0)
    fireEvent.keyDown(grip, { key: 'Enter' })
    expect(actions.move).toHaveBeenCalledOnce()
  })

  it('drops a dragged preset behind the card under the pointer', () => {
    const actions = renderSection()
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

  it('offers no reordering on a read-only roster or while its editor is open', () => {
    renderSection({ writable: false })
    expect(screen.queryByRole('button', { name: translate('card.reorder', { name: 'Shout' }) })).toBeNull()
    cleanup()
    renderSection({ selectedId: 'shout', draft: draftOf() })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: translate('card.reorder', { name: 'Shout' }) }).disabled).toBe(true)
  })

  it('summarizes a preset\'s model selectors as chips, folding the rest into a count', () => {
    renderSection({
      rows: [{
        ...SECTION_READY.rows[1]!,
        match: [{ family: 'claude' }, { family: 'claude-haiku' }, { family: 'claude', version: '5.5' }, { vendor: 'openai' }, { model: 'gpt-*' }],
      }],
    })
    expect(screen.getByText('Claude')).toBeTruthy()
    expect(screen.getByText('Claude Haiku')).toBeTruthy()
    expect(screen.getByText(`Claude ${translate('match.version', { version: '5.5' })}`)).toBeTruthy()
    expect(screen.getByText(translate('match.more', { count: '1' }))).toBeTruthy()
  })

  it('makes the open preset exclusive', () => {
    const actions = renderSection({ selectedId: 'shout', draft: draftOf() })
    fireEvent.click(screen.getByRole('checkbox', { name: en['editor.exclusive'] }))
    expect(actions.setExclusive).toHaveBeenCalledWith(true)
  })
})

describe('the model selectors in the editor', () => {
  const open = (match: PromptTemplateSelector[] = [], modelsDev: Partial<ModelsDevState> = {}) => {
    const actions = renderSection({ selectedId: 'shout', draft: { ...draftOf()!, match } }, {}, {}, modelsDev)
    return actions
  }
  const browse = () => { fireEvent.click(screen.getByRole('button', { name: en['match.browse'] })) }
  const tree = () => within(screen.getByRole('list', { name: en['match.tree'] }))

  it('reads the catalog when the tree opens and shows where it came from', () => {
    const actions = open()
    browse()
    expect(actions.ensureModelsDev).toHaveBeenCalled()
    expect(screen.getByRole('status').textContent).toContain('2')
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
    expect(screen.getByRole('list', { name: en['match.selected'] }).textContent).toContain('Claude')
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
    fireEvent.click(screen.getByRole('button', { name: en['match.custom'] }))
    fireEvent.change(screen.getByRole('textbox', { name: en['match.field.family'] }), { target: { value: 'claude' } })
    fireEvent.change(screen.getByRole('textbox', { name: en['match.field.version'] }), { target: { value: 'latest' } })
    expect(screen.getByText(en['match.error.version'])).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: en['match.field.version'] }), { target: { value: '>=5 <6' } })
    fireEvent.click(screen.getByRole('button', { name: en['match.add'] }))
    expect(actions.setMatch).toHaveBeenLastCalledWith([{ family: 'claude', version: '>=5 <6' }])
    expect(screen.getByText(`Claude ${translate('match.versionRange', { range: '>=5 <6' })}`)).toBeTruthy()
  })

  it('removes a chosen selector and narrows every selector to one agent kind', () => {
    const actions = open([{ family: 'claude' }, { vendor: 'openai' }])
    const scopes = within(screen.getByRole('group', { name: en['match.heading'] }))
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
    renderSection({
      selectedId: 'shout',
      draft: draftOf({ kind: 'replace', text: 'ALL' }),
      preview: {
        ...SECTION_READY.preview,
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
    const actions = renderSection({ selectedId: 'shout', draft: draftOf() })
    fireEvent.click(screen.getByRole('button', { name: en['preview.alone'] }))
    expect(actions.setPreviewScope).toHaveBeenCalledWith('alone')
    expect(screen.getByRole('button', { name: en['preview.withStack'] }).getAttribute('aria-pressed')).toBe('true')
  })
})
