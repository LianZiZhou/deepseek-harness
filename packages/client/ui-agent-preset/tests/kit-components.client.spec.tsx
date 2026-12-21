// @vitest-environment jsdom
/** The kit picker on the new-task screen and the Scenario kits settings page, fed plain props. */

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ScenarioKitRow } from '@deepseek-ai/dsh-scenario-kits/types'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { KitSeat } from '../src/client/KitSeat.tsx'
import type { KitSeatProps } from '../src/client/KitSeat.tsx'
import { KitSection } from '../src/client/KitSection.tsx'
import type { KitSectionProps } from '../src/client/KitSection.tsx'
import type { KitSeatState, KitSectionState } from '../src/client/kit-store.ts'
import type { KitResource } from '../src/client/kit-store.ts'
import { en } from '../src/client/kit-locales.ts'

afterEach(cleanup)

const SESSION = SessionId('task')
const SEAT_NAME = new RegExp(`^${en['seat.label']}: `)

function translate(key: keyof typeof en, params?: Record<string, unknown>): string {
  const template = en[key]
  return params === undefined
    ? template
    : template.replace(/\{(\w+)\}/g, (match, name: string) => name in params ? String(params[name]) : match)
}

const CODING: ScenarioKitRow = {
  kit: 'coding',
  document: { name: 'Coding', description: 'Build and test.', icon: 'code', agentPreset: 'standard', skills: { mode: 'only', items: ['git'] } },
  expansion: { chain: ['coding'], agentPreset: 'standard', promptTemplates: ['terse'], skills: { mode: 'only', items: ['git'] } },
  missing: [],
  source: 'user',
}
const OFFICE: ScenarioKitRow = {
  kit: 'office',
  document: { name: 'Office', extends: 'coding', skills: { mode: 'add', items: ['office'] } },
  expansion: { chain: ['office', 'coding'], promptTemplates: [], skills: { mode: 'add', items: ['git', 'office'] } },
  missing: [{ kind: 'skill', name: 'office' }],
  source: 'deployment',
}

function renderSeat(session: { blank: boolean; kit: string | null }, overrides: Partial<KitSeatState> = {}) {
  const store = createSnapshotStore<KitSeatState>({
    status: 'ready', rows: [CODING, OFFICE], workspaceId: 'w1' as never,
    projectDefault: { kit: 'coding', layer: 'private' }, busy: false, error: null, ...overrides,
  })
  const select = vi.fn(() => Promise.resolve())
  const setDefault = vi.fn(() => Promise.resolve())
  const props = {
    sessionId: SESSION,
    useSessions: <Selected,>(selector: (value: never) => Selected): Selected =>
      selector({
        byId: {
          [SESSION]: { blank: session.blank, projectionValues: { scenarioKit: { kit: session.kit, expansion: null, chosen: true } } },
        },
      } as never),
    useKitSeat: bindSnapshotSelector(store),
    load: () => Promise.resolve(),
    select,
    setDefault,
    clearError: vi.fn(),
    t: translate,
  } as KitSeatProps
  render(<KitSeat {...props} />)
  return { select, setDefault }
}

describe('the kit picker', () => {
  it('names the kit the blank task runs and applies another one', () => {
    const { select } = renderSeat({ blank: true, kit: 'coding' })
    const chip = screen.getByRole('button', { name: SEAT_NAME })
    expect(chip.textContent).toContain('Coding')
    fireEvent.click(chip)
    expect(screen.getByText(`Coding · ${en['seat.projectDefault']}`)).toBeTruthy()
    expect(screen.getByText('Missing: Skill office')).toBeTruthy()
    fireEvent.click(screen.getByText(en['seat.none']))
    expect(select).toHaveBeenCalledWith(null)
  })

  it('distinguishes library switches and project trust from missing resources', () => {
    const row: ScenarioKitRow = { ...CODING, disabled: [{ kind: 'skill', name: 'git' }], untrusted: ['db'] }
    const { select } = renderSeat({ blank: true, kit: null }, { rows: [row] })
    fireEvent.click(screen.getByRole('button', { name: SEAT_NAME }))
    fireEvent.click(screen.getByText('Off in the library before applying: Skill git · Project MCP servers awaiting trust: db'))
    expect(select).toHaveBeenCalledWith('coding')
  })

  it('sets and clears the project default from the menu footer', () => {
    const { setDefault } = renderSeat({ blank: true, kit: 'coding' })
    fireEvent.click(screen.getByRole('button', { name: SEAT_NAME }))
    fireEvent.click(screen.getByText(en['seat.makeDefaultShared']))
    expect(setDefault).toHaveBeenCalledWith('coding', 'shared')
    fireEvent.click(screen.getByRole('button', { name: SEAT_NAME }))
    fireEvent.click(screen.getByText(en['seat.clearDefault']))
    expect(setDefault).toHaveBeenLastCalledWith(null, 'private')
  })

  it('stays hidden once the task has started or no kit is stored', () => {
    renderSeat({ blank: false, kit: 'coding' })
    expect(screen.queryByRole('button', { name: SEAT_NAME })).toBeNull()
    cleanup()
    renderSeat({ blank: true, kit: null }, { rows: [] })
    expect(screen.queryByRole('button', { name: SEAT_NAME })).toBeNull()
  })
})

function resource(kind: KitResource['kind'], name: string, description = ''): KitResource {
  return {
    kind, name, description, source: { kind: 'unknown' }, scope: 'global', bundled: false, removable: false,
    present: true, globalEnabled: true, overrides: {}, effective: true, calls: 0,
  }
}

const SECTION_READY: KitSectionState = {
  status: 'ready', rows: [CODING, OFFICE], revision: 1, writable: true, error: null,
  agentPresets: [{ id: 'standard', name: 'Standard' }], promptTemplates: [{ id: 'terse', name: 'Terse' }],
  resources: { status: 'ready', skills: [resource('skill', 'git')], mcp: [resource('mcp', 'browser')] },
  draft: null, draftError: null, preview: null, saving: false, pendingDelete: null, importer: null,
}

function renderSection(overrides: Partial<KitSectionState> = {}) {
  const store = createSnapshotStore<KitSectionState>({ ...SECTION_READY, ...overrides })
  const actions = {
    load: vi.fn(() => Promise.resolve()),
    loadResources: vi.fn(() => Promise.resolve()),
    beginCreate: vi.fn(),
    edit: vi.fn(),
    patch: vi.fn(),
    cancelEdit: vi.fn(),
    blocker: vi.fn(() => undefined),
    preview: vi.fn(() => Promise.resolve()),
    save: vi.fn(() => Promise.resolve()),
    confirmDelete: vi.fn(),
    remove: vi.fn(() => Promise.resolve()),
    download: vi.fn(() => Promise.resolve()),
    beginImport: vi.fn(),
    patchImport: vi.fn(),
    runImport: vi.fn(() => Promise.resolve()),
    closeImport: vi.fn(),
  }
  const props = { useKitSection: bindSnapshotSelector(store), t: translate, ...actions } as KitSectionProps
  render(<KitSection {...props} />)
  return actions
}

describe('the Scenario kits page', () => {
  it('shows each kit with its merged parts, parent, and missing referents', () => {
    const actions = renderSection()
    expect(screen.getByText('Build and test.')).toBeTruthy()
    expect(screen.getByText('Extends Coding')).toBeTruthy()
    expect(screen.getByText('Cannot be applied. Missing: Skill office')).toBeTruthy()
    expect(screen.getByText('Only these: git')).toBeTruthy()
    expect(screen.getByText('Add to the project: git, office')).toBeTruthy()
    expect(screen.getAllByText('Terse').length).toBeGreaterThan(0)
    // A shipped kit cannot be deleted.
    expect(screen.getAllByRole('button', { name: en.deleteKit })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: en.deleteKit }))
    expect(actions.confirmDelete).toHaveBeenCalledWith('coding')
    fireEvent.click(screen.getByRole('button', { name: en.exportAll }))
    expect(actions.download).toHaveBeenCalledWith([])
    fireEvent.click(screen.getByRole('button', { name: `${en.edit}: Coding` }))
    expect(actions.edit).toHaveBeenCalledWith('coding')
  })

  it('edits a draft: icon, templates in order, and a list mode', () => {
    const actions = renderSection({
      draft: {
        id: 'frontend', creating: true, name: 'Frontend', description: '', icon: '', includes: ['coding'], agentPreset: '',
        promptTemplates: [], skills: { mode: 'unset', items: [] }, mcp: { mode: 'add', items: ['browser'] },
      },
    })
    fireEvent.click(screen.getByRole('radio', { name: en['icon.globe'] }))
    expect(actions.patch).toHaveBeenCalledWith({ icon: 'globe' })
    fireEvent.click(screen.getByLabelText('Terse'))
    expect(actions.patch).toHaveBeenCalledWith({ promptTemplates: ['terse'] })
    expect(screen.getByLabelText<HTMLInputElement>('browser').checked).toBe(true)
    expect(screen.getAllByRole('searchbox')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: en.save }))
    expect(actions.save).toHaveBeenCalled()
  })

  it('limits both bulk actions to the matches and retains names outside the library', () => {
    const actions = renderSection({
      resources: { status: 'ready', skills: [
        resource('skill', 'compact', 'Résumé helper'), resource('skill', 'compress', 'Other'), resource('skill', 'git'),
      ], mcp: [] },
      draft: { id: 'work', creating: false, name: 'Work', description: '', icon: '', includes: [], agentPreset: '',
        promptTemplates: [], skills: { mode: 'only', items: ['external', 'git', 'compact'] }, mcp: { mode: 'add', items: [] } },
    })
    const group = within(screen.getByRole('group', { name: 'Skills' }))
    expect(group.getByText(en['picker.missing'])).toBeTruthy()
    const missing = group.getByLabelText<HTMLInputElement>('external')
    expect(missing.checked).toBe(true)
    fireEvent.click(missing)
    expect(actions.patch).toHaveBeenCalledWith({ skills: { mode: 'only', items: ['git', 'compact'] } })
    const query = group.getByRole('searchbox')
    fireEvent.change(query, { target: { value: 'cpt resume' } })
    expect(group.getAllByRole('checkbox')).toHaveLength(1)
    expect(group.getByLabelText<HTMLInputElement>('compact').checked).toBe(true)
    expect(fireEvent.keyDown(query, { key: 'Enter' })).toBe(false)
    expect(actions.save).not.toHaveBeenCalled()
    fireEvent.change(query, { target: { value: 'ＣＯＭ' } })
    fireEvent.click(group.getByRole('button', { name: en['picker.select'] }))
    expect(actions.patch).toHaveBeenLastCalledWith({ skills: { mode: 'only', items: ['external', 'git', 'compact', 'compress'] } })
    fireEvent.click(group.getByRole('button', { name: en['picker.clear'] }))
    expect(actions.patch).toHaveBeenLastCalledWith({ skills: { mode: 'only', items: ['external', 'git'] } })
    fireEvent.change(query, { target: { value: 'no matches' } })
    expect(group.getByText(en['picker.noMatch'])).toBeTruthy()
    expect(group.getByRole<HTMLButtonElement>('button', { name: en['picker.select'] }).disabled).toBe(true)
    expect(group.getByRole<HTMLButtonElement>('button', { name: en['picker.clear'] }).disabled).toBe(true)
    expect(within(screen.getByRole('group', { name: 'MCP servers' })).getByText(en['picker.empty'])).toBeTruthy()
  })

  it('keeps the saved names visible and offers retry when the resource list fails', () => {
    const actions = renderSection({
      resources: { status: 'error', message: 'Access denied' },
      draft: { id: 'work', creating: false, name: 'Work', description: '', icon: '', includes: [], agentPreset: '',
        promptTemplates: [], skills: { mode: 'unset', items: [] }, mcp: { mode: 'add', items: ['browser'] } },
    })
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByRole('alert').textContent).toContain('Access denied')
    expect(dialog.getByText('browser')).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: en.retry }))
    expect(actions.loadResources).toHaveBeenCalled()
  })

  it('reorders parents and shows the Host order, duplicate sources and missing references', () => {
    const actions = renderSection({
      draft: { id: 'full', creating: true, name: 'Full', description: '', icon: '', includes: ['coding', 'office'], agentPreset: '',
        promptTemplates: [], skills: { mode: 'only', items: ['git'] }, mcp: { mode: 'unset', items: [] } },
      preview: { expansion: { ...OFFICE.expansion, chain: ['full', 'office', 'coding'] }, missing: [{ kind: 'mcp', name: 'db' }] },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Move up: Office' }))
    expect(actions.patch).toHaveBeenCalledWith({ includes: ['office', 'coding'] })
    fireEvent.click(screen.getByRole('button', { name: 'Remove: Office' }))
    expect(actions.patch).toHaveBeenCalledWith({ includes: ['coding'] })
    fireEvent.click(screen.getByRole('button', { name: en.preview }))
    expect(actions.preview).toHaveBeenCalled()
    expect(screen.getByText('Application order: coding → office → full')).toBeTruthy()
    expect(screen.getByText('Skills: git counted once · Sources: coding, full')).toBeTruthy()
    expect(screen.getByText('Cannot be applied. Missing: MCP server db')).toBeTruthy()
  })

  it('excludes the current kit and its descendants and lists dependents before deletion', () => {
    renderSection({ draft: { id: 'coding', creating: false, name: 'Coding', description: '', icon: '', includes: [], agentPreset: '',
      promptTemplates: [], skills: { mode: 'unset', items: [] }, mcp: { mode: 'unset', items: [] } } })
    expect(screen.queryByRole('button', { name: en['field.addKit'] })).toBeNull()
    cleanup()
    const actions = renderSection({ pendingDelete: 'coding' })
    expect(screen.getByText('Remove references from these kits first: office')).toBeTruthy()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.deleteKit }))
    expect(actions.remove).not.toHaveBeenCalled()
  })

  it('reports an import with skipped and missing kits', () => {
    renderSection({
      importer: {
        yaml: 'kits: {}', replace: false, busy: false, error: null,
        report: { imported: ['a'], skipped: [{ kit: 'b', reason: 'bad' }], missing: [{ kit: 'a', referents: [{ kind: 'mcp', name: 'db' }] }] },
      },
    })
    expect(screen.getByText('Imported 1')).toBeTruthy()
    expect(screen.getByText('Skipped b: bad')).toBeTruthy()
    expect(screen.getByText('a is missing MCP server db')).toBeTruthy()
  })

  it('renders nothing without a kit store', () => {
    renderSection({ status: 'unavailable', rows: [] })
    expect(screen.queryByText(en.nav)).toBeNull()
  })
})
