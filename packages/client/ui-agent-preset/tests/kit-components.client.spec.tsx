// @vitest-environment jsdom
/** The kit picker on the new-task screen and the Library's Scenario kits page, fed plain props. */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ScenarioKitRow } from '@deepseek-ai/dsh-scenario-kits/types'
import type { DefaultTargetsState } from '@deepseek-ai/dsh-client-ui-session-defaults/client'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { KitSeat, kitDescription } from '../src/client/KitSeat.tsx'
import type { KitSeatProps } from '../src/client/KitSeat.tsx'
import { KitsPage, modeNameOf } from '../src/client/KitsPage.tsx'
import type { KitPageProps } from '../src/client/KitsPage.tsx'
import type { KitDraft, KitPageState, KitPreviewState, KitResource, KitSeatState } from '../src/client/kit-store.ts'
import { en, zh } from '../src/client/kit-locales.ts'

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
    projectDefault: { kit: 'coding', layer: 'private' }, busy: false, error: null, skipped: [], ...overrides,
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

  it('names what the kit could not set', () => {
    renderSeat({ blank: true, kit: 'coding' }, {
      skipped: [{ field: 'permission', reason: 'locked' }, { field: 'model', reason: 'unavailable' }],
    })
    expect(screen.getByText('Kit applied, except: Permission (the session has started), Model (unavailable)')).toBeTruthy()
    cleanup()
    renderSeat({ blank: true, kit: 'coding' }, { error: 'missing Skill' })
    expect(screen.getByText(translate('seat.failed', { message: 'missing Skill' }))).toBeTruthy()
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

  it('describes only the kits that have a description', () => {
    renderSeat({ blank: true, kit: null })
    fireEvent.click(screen.getByRole('button', { name: SEAT_NAME }))
    expect(screen.getByText('Build and test.')).toBeTruthy()
    expect(within(screen.getByRole('menuitem', { name: /Office/ })).getAllByText(/./).map(node => node.textContent))
      .not.toContain('')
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

const PAGE_READY: KitPageState = {
  status: 'ready', rows: [CODING, OFFICE], revision: 1, writable: true, error: null,
  agentPresets: [{ id: 'standard', name: 'Standard' }], promptTemplates: [{ id: 'terse', name: 'Terse' }],
  resources: { status: 'ready', skills: [resource('skill', 'git')], mcp: [resource('mcp', 'browser')] },
  draft: null, targets: null, targetsUnsaved: false, preview: { status: 'loading', value: null, error: null }, saveError: null, saveConflict: false,
  saving: false, pendingClose: null,
  pendingDelete: null, importer: null, notice: null,
}

/** An open draft; a stored kit unless the patch says otherwise. */
function draftOf(patch: Partial<KitDraft> = {}): KitDraft {
  return {
    id: 'work', creating: false, dirty: false, revision: 1, name: 'Work', description: '', icon: '', includes: [], values: {},
    promptTemplates: [], skills: { mode: 'unset', items: [] }, mcp: { mode: 'unset', items: [] }, ...patch,
  }
}

const settled = (value: KitPreviewState['value']): KitPreviewState => ({ status: 'ready', value, error: null })

function renderPage(overrides: Partial<KitPageState> = {}, props: Partial<KitPageProps> = {}) {
  const store = createSnapshotStore<KitPageState>({ ...PAGE_READY, ...overrides })
  const actions = {
    load: vi.fn(() => Promise.resolve()),
    loadResources: vi.fn(() => Promise.resolve()),
    beginCreate: vi.fn(),
    edit: vi.fn(),
    duplicate: vi.fn(),
    changeTargets: vi.fn(),
    reloadTargets: vi.fn(),
    patch: vi.fn(),
    closeEditor: vi.fn(),
    confirmClose: vi.fn(),
    cancelClose: vi.fn(),
    discard: vi.fn(),
    blocker: vi.fn(() => undefined),
    save: vi.fn(() => Promise.resolve()),
    confirmDelete: vi.fn(),
    remove: vi.fn(() => Promise.resolve()),
    download: vi.fn(() => Promise.resolve()),
    beginImport: vi.fn(),
    patchImport: vi.fn(),
    runImport: vi.fn(() => Promise.resolve()),
    closeImport: vi.fn(),
    dismissNotice: vi.fn(),
  }
  const full = {
    view: 'page',
    useKitPage: bindSnapshotSelector(store),
    // Without a Library, its shared picker and project menu render their fallbacks.
    renderFactorySlot: (_name: string, _props: object, options?: { fallback?: React.ReactNode }) => options?.fallback ?? null,
    modeName: (option: { name: string }) => option.name,
    t: translate,
    ...actions,
    ...props,
  } as KitPageProps
  render(<KitsPage {...full} />)
  return actions
}

/** Choose an entry of the menu a button opens. */
function chooseFrom(button: string | RegExp, entry: string | RegExp): void {
  fireEvent.click(screen.getByRole('button', { name: button }))
  fireEvent.click(screen.getByRole('menuitem', { name: entry }))
}

/** One row of what the open kit lists, by its name. */
function sectionOf(label: string) {
  return within(screen.getByRole('group', { name: label }))
}

const adding = (label: string): string => translate('addTo', { label })

describe('the description of a kit', () => {
  const described = (kit: string, description?: string) =>
    kitDescription({ kit, document: { name: 'Office', ...description === undefined ? {} : { description } } }, key => zh[key])

  it('localizes the shipped Office kit until its text changes', () => {
    const patch = readFileSync(join(import.meta.dirname, '../../../bundle/web-app/cordis.patch.yml'), 'utf8')
    expect(patch).toContain(`description: ${en['shipped.office']}`)
    expect(described('office', en['shipped.office'])).toBe(zh['shipped.office'])
    expect(described('office', 'Our templates')).toBe('Our templates')
    expect(described('reports', en['shipped.office'])).toBe(en['shipped.office'])
  })

  it('leaves out an empty one', () => {
    expect(described('office')).toBeUndefined()
    expect(described('office', '')).toBeUndefined()
  })
})

describe('the list of Scenario kits', () => {
  it('shows each kit with what it chooses, the kits it includes, and what it lacks', () => {
    const actions = renderPage()
    expect(screen.getByText('Build and test.')).toBeTruthy()
    expect(screen.getByText('Includes Coding')).toBeTruthy()
    // Once in a column, and once after the facts where the list is too narrow for the column.
    expect(screen.getAllByText('Standard · Presets: 1 · Skills: 1')).toHaveLength(2)
    expect(screen.getAllByText('Skills: 2')).toHaveLength(2)
    expect(screen.getByText(en.shipped)).toBeTruthy()
    const warning = screen.getByRole('button', { name: 'Missing: 1', description: 'Cannot be applied. Missing: Skill office' })
    expect(warning.textContent).toBe('Missing: 1')
    fireEvent.click(screen.getByRole('button', { name: 'Coding' }))
    expect(actions.edit).toHaveBeenCalledWith('coding')
  })

  it('counts servers that wait for trust before resources that are off', () => {
    const off = [{ kind: 'skill' as const, name: 'git' }, { kind: 'skill' as const, name: 'web' }]
    const gone = [{ kind: 'model' as const, name: 'deepseek/old' }]
    renderPage({
      rows: [
        { ...CODING, untrusted: ['db'], disabled: off }, { ...CODING, kit: 'web', disabled: off },
        { ...CODING, kit: 'old', unavailable: gone, untrusted: ['db'] },
      ],
    })
    expect(screen.getByRole('button', { name: 'Unavailable: 1', description: new RegExp(translate('modelGone', { names: 'deepseek/old' })) })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Untrusted: 1' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Off in library: 2' })).toBeTruthy()
  })

  it('copies, exports, and deletes from a row, and never deletes a shipped kit', () => {
    const actions = renderPage()
    chooseFrom('Actions for Coding', en.exportKit)
    expect(actions.download).toHaveBeenCalledWith(['coding'])
    chooseFrom('Actions for Coding', en.deleteKit)
    expect(actions.confirmDelete).toHaveBeenCalledWith('coding')
    chooseFrom('Actions for Coding', en.duplicate)
    expect(actions.duplicate).toHaveBeenCalledWith('coding', translate('copyName', { name: 'Coding' }))
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Office' }))
    expect(screen.getAllByRole('menuitem').map(entry => entry.textContent)).toEqual([en.duplicate, en.exportKit])
  })

  it('creates, imports, and exports every kit from the heading', () => {
    const actions = renderPage()
    fireEvent.click(screen.getByRole('button', { name: en.new }))
    expect(actions.beginCreate).toHaveBeenCalledOnce()
    chooseFrom(en.more, en.importKits)
    expect(actions.beginImport).toHaveBeenCalledOnce()
    chooseFrom(en.more, en.exportAll)
    expect(actions.download).toHaveBeenCalledWith([])
  })

  it('offers only the export while the store is read-only', () => {
    const actions = renderPage({ writable: false })
    expect(screen.getByText(en.readOnly)).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.new })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.more }))
    expect(screen.getAllByRole('menuitem').map(entry => entry.textContent)).toEqual([en.exportAll])
    expect(screen.queryByRole('button', { name: 'Actions for Coding' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Export Coding' }))
    expect(actions.download).toHaveBeenCalledWith(['coding'])
  })

  it('covers the states before and without kits', () => {
    renderPage({ status: 'loading', rows: [] })
    expect(screen.getByRole('status', { name: en.loading })).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.new })).toBeNull()
    cleanup()
    renderPage({ rows: [] })
    expect(screen.getByText(en.empty)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.more }))
    expect(screen.getAllByRole('menuitem').map(entry => entry.textContent)).toEqual([en.importKits])
    cleanup()
    renderPage({ status: 'unavailable', rows: [] })
    expect(screen.getByText(en.unavailable)).toBeTruthy()
  })

  it('offers a retry when the first read failed, and keeps the rows of an earlier one', () => {
    const load = vi.fn(() => Promise.resolve())
    renderPage({ status: 'error', rows: [], error: 'offline' }, { load })
    expect(screen.getByRole('alert').textContent).toContain('offline')
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(load).toHaveBeenCalledTimes(2)
    cleanup()
    renderPage({ status: 'error', error: 'offline' })
    expect(screen.getByRole('alert').textContent).toBe(translate('error', { message: 'offline' }))
    expect(screen.getByRole('button', { name: 'Coding' })).toBeTruthy()
  })

  it('shows its glyph and the number of kits in the rail', () => {
    renderPage({}, { view: 'count' })
    expect(document.body.textContent).toBe('2')
    cleanup()
    renderPage({ status: 'loading' }, { view: 'count' })
    expect(document.body.textContent).toBe('')
    cleanup()
    renderPage({}, { view: 'icon' })
    expect(document.querySelector('svg')).toBeTruthy()
  })

  it('names a finished write until its toast ends', () => {
    vi.useFakeTimers()
    try {
      const actions = renderPage({ notice: { id: 1, kind: 'deleted', name: 'Coding' } })
      expect(screen.getByText('Deleted Coding')).toBeTruthy()
      act(() => { vi.advanceTimersByTime(20_000) })
      expect(actions.dismissNotice).toHaveBeenCalledOnce()
      // Another page of the Library does not show it.
      cleanup()
      expect(actions.dismissNotice).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('lists dependents before deletion', () => {
    const blocked = renderPage({ pendingDelete: 'coding' })
    expect(screen.getByText('Remove references from these kits first: Office')).toBeTruthy()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.deleteKit }))
    expect(blocked.remove).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: en.cancel }).at(-1)!)
    expect(blocked.confirmDelete).toHaveBeenCalledWith(null)
    cleanup()
    const free = renderPage({ pendingDelete: 'office' })
    expect(screen.getByText(en.deleteDescription)).toBeTruthy()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.deleteKit }))
    expect(free.remove).toHaveBeenCalledOnce()
  })
})

describe('the page of one Scenario kit', () => {
  it('edits the name, description, icon, mode, and prompt presets', () => {
    const actions = renderPage({ draft: draftOf() })
    fireEvent.change(screen.getByRole('textbox', { name: en['field.name'] }), { target: { value: 'Works' } })
    expect(actions.patch).toHaveBeenLastCalledWith({ name: 'Works' })
    fireEvent.change(screen.getByRole('textbox', { name: en['field.description'] }), { target: { value: 'Daily' } })
    expect(actions.patch).toHaveBeenLastCalledWith({ description: 'Daily' })
    chooseFrom(en['field.icon'], en['icon.globe'])
    expect(actions.patch).toHaveBeenLastCalledWith({ icon: 'globe' })
    chooseFrom(new RegExp(`^${en['field.agentPreset']}`), 'Standard')
    expect(actions.patch).toHaveBeenLastCalledWith({ values: { agentPreset: 'standard' } })
    chooseFrom(adding(en['part.templates']), 'Terse')
    expect(actions.patch).toHaveBeenLastCalledWith({ promptTemplates: ['terse'] })
    // An id is fixed once the kit is stored.
    expect(screen.queryByRole('textbox', { name: en['field.id'] })).toBeNull()
  })

  it('returns to the mode of the included kits', () => {
    const actions = renderPage({ draft: draftOf({ includes: ['coding'], values: { agentPreset: 'standard', permission: 'ask' } }) })
    chooseFrom(new RegExp(`^${en['field.agentPreset']}`), en['mode.unset'])
    expect(actions.patch).toHaveBeenLastCalledWith({ values: { permission: 'ask' } })
  })

  it('takes the id of a new kit and says what stands in the way of saving it', () => {
    const blank = renderPage({ draft: draftOf({ id: '', name: '', creating: true }) }, { blocker: () => 'field.idInvalid' })
    const field = screen.getByRole('textbox', { name: en['field.id'] })
    expect(field.getAttribute('aria-invalid')).toBe('false')
    expect(screen.getByText(en['field.nameIdRequired'])).toBeTruthy()
    fireEvent.change(field, { target: { value: 'office' } })
    expect(blank.patch).toHaveBeenCalledWith({ id: 'office' })
    cleanup()
    renderPage({ draft: draftOf({ id: 'office', creating: true, dirty: true }) }, { blocker: () => 'field.idTaken' })
    expect(screen.getByRole('textbox', { name: en['field.id'] }).getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByText(en['field.idTaken'])).toBeTruthy()
    expect(screen.getByText(en.saveBlocked)).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.create }).disabled).toBe(true)
  })

  it('saves or discards staged edits, and returns to the list from its crumb', () => {
    renderPage({ draft: draftOf() })
    expect(screen.queryByRole('button', { name: en.save })).toBeNull()
    cleanup()
    const actions = renderPage({ draft: draftOf({ dirty: true }), saveError: 'bad kit' })
    expect(screen.getByRole('alert').textContent).toBe(translate('draftFailed', { message: 'bad kit' }))
    fireEvent.click(screen.getByRole('button', { name: en.save }))
    expect(actions.save).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: en.cancel }))
    expect(actions.discard).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: en.nav }))
    expect(actions.closeEditor).toHaveBeenCalledOnce()
    cleanup()
    renderPage({ draft: draftOf({ dirty: true }), saving: true })
    expect(screen.getByRole('button', { name: en.saving }).getAttribute('aria-disabled')).toBe('true')
    cleanup()
    renderPage({ draft: draftOf({ dirty: true }), saveError: 'moved', saveConflict: true })
    expect(screen.getByRole('alert').textContent).toBe(en.saveConflict)
  })

  it('names a mode the Host no longer offers through its display text', () => {
    const modeName = (option: { id: string; name?: string }) => option.name ?? `shipped ${option.id}`
    expect(modeNameOf({ state: PAGE_READY, modeName }, 'standard')).toBe('Standard')
    expect(modeNameOf({ state: { ...PAGE_READY, agentPresets: [] }, modeName }, 'standard')).toBe('shipped standard')
  })

  it('names the kit whose name is still empty', () => {
    renderPage({ draft: draftOf({ name: '', dirty: true }) }, { blocker: () => 'field.nameRequired' })
    expect(screen.getByText(en['field.nameRequired'])).toBeTruthy()
  })

  it('asks before leaving unsaved edits', () => {
    const actions = renderPage({ draft: draftOf({ dirty: true }), pendingClose: 'list' })
    const dialog = within(screen.getByRole('dialog', { name: en.unsavedTitle }))
    fireEvent.click(dialog.getAllByRole('button', { name: en.unsavedKeep }).at(-1)!)
    expect(actions.cancelClose).toHaveBeenCalledOnce()
    fireEvent.click(dialog.getByRole('button', { name: en.unsavedDiscard }))
    expect(actions.confirmClose).toHaveBeenCalledOnce()
  })

  it('shows a stored kit without write actions while read-only', () => {
    renderPage({ writable: false, draft: draftOf({ id: 'coding', includes: ['office'], skills: { mode: 'only', items: ['git'] } }) })
    expect(screen.getByText(en.readOnly)).toBeTruthy()
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: en['field.name'] }).disabled).toBe(true)
    for (const name of [adding(en['field.includes']), adding(en['part.skills']), en['list.only'], 'Reorder Office', 'Remove Office']) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
  })

  it('reorders and drops included kits, and offers none that leads back to this one', () => {
    const actions = renderPage({ draft: draftOf({ includes: ['coding', 'office'] }) })
    const included = sectionOf(en['field.includes'])
    fireEvent.keyDown(included.getByRole('button', { name: 'Reorder Office' }), { key: 'ArrowLeft' })
    expect(actions.patch).toHaveBeenLastCalledWith({ includes: ['office', 'coding'] })
    fireEvent.click(included.getByRole('button', { name: 'Remove Office' }))
    expect(actions.patch).toHaveBeenLastCalledWith({ includes: ['coding'] })
    cleanup()
    const more = renderPage({ draft: draftOf({ includes: ['coding'] }) })
    // 只有一项时没有次序可调。
    expect(screen.queryByRole('button', { name: 'Reorder Coding' })).toBeNull()
    chooseFrom(adding(en['field.includes']), 'Office')
    expect(more.patch).toHaveBeenLastCalledWith({ includes: ['coding', 'office'] })
    cleanup()
    // Office includes Coding, so Coding has nothing left to include.
    renderPage({ draft: draftOf({ id: 'coding', name: 'Coding' }) })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: adding(en['field.includes']) }).disabled).toBe(true)
  })

  it('adds to the list or keeps only the chosen names, and leaves the list alone once it is empty', () => {
    const actions = renderPage({ draft: draftOf({ skills: { mode: 'only', items: ['git'] }, mcp: { mode: 'add', items: ['browser'] } }) })
    const skills = sectionOf(en['part.skills'])
    chooseFrom(en['list.only'], en['list.add'])
    expect(actions.patch).toHaveBeenLastCalledWith({ skills: { mode: 'add', items: ['git'] } })
    fireEvent.click(skills.getByRole('button', { name: 'Remove git' }))
    expect(actions.patch).toHaveBeenLastCalledWith({ skills: { mode: 'only', items: [] } })
    fireEvent.click(sectionOf(en['part.mcp']).getByRole('button', { name: 'Remove browser' }))
    expect(actions.patch).toHaveBeenLastCalledWith({ mcp: { mode: 'unset', items: [] } })
    cleanup()
    const empty = renderPage({ draft: draftOf({ skills: { mode: 'only', items: [] } }) })
    expect(sectionOf(en['part.skills']).getByText(en['editor.onlyNone'])).toBeTruthy()
    // 没有名称、也没有引用的套装时，工作区的清单就是它自己的。
    expect(sectionOf(en['part.mcp']).queryByRole('button', { name: en['list.unset'] })).toBeNull()
    chooseFrom(en['list.only'], en['list.add'])
    expect(empty.patch).toHaveBeenLastCalledWith({ skills: { mode: 'unset', items: [] } })
  })

  it('follows the lists of the included kits until it has its own', () => {
    const actions = renderPage({ draft: draftOf({ includes: ['coding'] }), preview: settled(CODING) })
    fireEvent.click(sectionOf(en['part.skills']).getByRole('button', { name: en['list.unset'] }))
    fireEvent.click(screen.getByRole('menuitem', { name: en['list.add'] }))
    expect(actions.patch).toHaveBeenLastCalledWith({ skills: { mode: 'add', items: [] } })
    fireEvent.click(sectionOf(en['part.skills']).getByRole('button', { name: adding(en['part.skills']) }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'git' }))
    expect(actions.patch).toHaveBeenLastCalledWith({ skills: { mode: 'only', items: ['git'] } })
    fireEvent.click(screen.getAllByRole('button', { name: en['picker.done'] }).at(-1)!)
    fireEvent.click(sectionOf(en['part.mcp']).getByRole('button', { name: adding(en['part.mcp']) }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'browser' }))
    expect(actions.patch).toHaveBeenLastCalledWith({ mcp: { mode: 'add', items: ['browser'] } })
  })

  it('marks names that no longer exist', () => {
    renderPage({ draft: draftOf({ includes: ['gone'], promptTemplates: ['old', 'terse'] }) })
    expect(screen.getAllByTitle(en['picker.missing']).map(name => name.textContent)).toEqual(['gone', 'old'])
    cleanup()
    // 名单没有读到时，不能说它不存在。
    renderPage({ promptTemplates: [], draft: draftOf({ promptTemplates: ['old'] }) })
    expect(screen.queryByTitle(en['picker.missing'])).toBeNull()
  })

  it('limits both bulk actions to the matches and retains names outside the library', () => {
    const actions = renderPage({
      resources: { status: 'ready', skills: [
        resource('skill', 'compact', 'Résumé helper'), resource('skill', 'compress', 'Other'), resource('skill', 'git'),
      ], mcp: [] },
      draft: draftOf({ skills: { mode: 'only', items: ['external', 'git', 'compact'] }, mcp: { mode: 'add', items: [] } }),
    })
    const skills = sectionOf(en['part.skills'])
    expect(skills.getByTitle(en['picker.missing']).textContent).toBe('external')
    fireEvent.click(skills.getByRole('button', { name: 'Remove external' }))
    expect(actions.patch).toHaveBeenCalledWith({ skills: { mode: 'only', items: ['git', 'compact'] } })
    fireEvent.click(skills.getByRole('button', { name: adding(en['part.skills']) }))
    const group = within(within(screen.getByRole('dialog')).getByRole('group', { name: 'Skills' }))
    expect(group.getByText(en['picker.missing'])).toBeTruthy()
    const missing = group.getByLabelText<HTMLInputElement>('external')
    expect(missing.checked).toBe(true)
    fireEvent.click(missing)
    expect(actions.patch).toHaveBeenLastCalledWith({ skills: { mode: 'only', items: ['git', 'compact'] } })
    const query = group.getByRole('searchbox')
    fireEvent.change(query, { target: { value: 'cpt resume' } })
    expect(group.getAllByRole('checkbox')).toHaveLength(1)
    expect(group.getByLabelText<HTMLInputElement>('compact').checked).toBe(true)
    fireEvent.change(query, { target: { value: 'ＣＯＭ' } })
    fireEvent.click(group.getByRole('button', { name: en['picker.select'] }))
    expect(actions.patch).toHaveBeenLastCalledWith({ skills: { mode: 'only', items: ['external', 'git', 'compact', 'compress'] } })
    fireEvent.click(group.getByRole('button', { name: en['picker.clear'] }))
    expect(actions.patch).toHaveBeenLastCalledWith({ skills: { mode: 'only', items: ['external', 'git'] } })
    fireEvent.change(query, { target: { value: 'no matches' } })
    expect(group.getByText(en['picker.noMatch'])).toBeTruthy()
    expect(group.getByRole<HTMLButtonElement>('button', { name: en['picker.select'] }).disabled).toBe(true)
    expect(group.getByRole<HTMLButtonElement>('button', { name: en['picker.clear'] }).disabled).toBe(true)
    fireEvent.click(screen.getAllByRole('button', { name: en['picker.done'] }).at(-1)!)
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.click(sectionOf(en['part.mcp']).getByRole('button', { name: adding(en['part.mcp']) }))
    expect(within(within(screen.getByRole('dialog')).getByRole('group', { name: 'MCP servers' })).getByText(en['picker.empty'])).toBeTruthy()
  })

  it('keeps the saved names visible and offers retry when the resource list fails', () => {
    const draft = draftOf({ mcp: { mode: 'add', items: ['browser'] } })
    const actions = renderPage({ resources: { status: 'error', message: 'Access denied' }, draft })
    const mcp = sectionOf(en['part.mcp'])
    expect(screen.getByRole('alert').textContent).toContain('Access denied')
    expect(mcp.getByText('browser')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(actions.loadResources).toHaveBeenCalled()
    cleanup()
    renderPage({ resources: { status: 'error' }, draft })
    expect(screen.getByText(en['picker.unavailable'])).toBeTruthy()
  })

  it('shows the Host order, merged parts, duplicate sources, and missing references', () => {
    renderPage({
      draft: draftOf({ id: 'full', name: 'Full', includes: ['coding', 'office'], skills: { mode: 'only', items: ['git'] } }),
      preview: settled({
        expansion: { ...OFFICE.expansion, agentPreset: 'standard', promptTemplates: ['terse'], chain: ['full', 'office', 'coding'] },
        missing: [{ kind: 'mcp', name: 'db' }],
      }),
    })
    const result = within(screen.getByRole('region', { name: en.preview }))
    const parts = result.getAllByRole('definition').map(part => part.textContent)
    expect(parts).toEqual(['Standard', 'Terse', 'Addgitoffice', en['part.project'], 'CodingOfficeFull'])
    expect(result.getByText('Skills git counts once, from Coding, Full')).toBeTruthy()
    expect(result.getByRole('status').textContent).toBe('Cannot be applied. Missing: MCP server db')
  })

  it('keeps the last result while a newer one is on its way, and says why the Host refused', () => {
    renderPage({ draft: draftOf() })
    expect(screen.getByRole('status', { name: en.previewLoading })).toBeTruthy()
    cleanup()
    renderPage({ draft: draftOf(), preview: { status: 'loading', value: CODING, error: null } })
    expect(screen.getByRole('region', { name: en.preview }).getAttribute('aria-busy')).toBe('true')
    expect(screen.getByText('git')).toBeTruthy()
    cleanup()
    renderPage({ draft: draftOf(), preview: { status: 'error', value: null, error: 'choose skills.mode' } })
    expect(screen.getByRole('alert').textContent).toBe(translate('draftFailed', { message: 'choose skills.mode' }))
  })
})

describe('the page of a kit with the session defaults plugin', () => {
  const TARGETS: DefaultTargetsState = {
    item: { kind: 'kit', id: 'work' }, status: 'ready', view: null, draft: null, dirty: false, saving: false, problem: null,
  }
  /** 画出每个部件的名称，并记下最近一次收到的属性。 */
  function parts() {
    const given = new Map<string, Record<string, unknown>>()
    const renderFactorySlot = (name: string, props: Record<string, unknown>, options?: { fallback?: React.ReactNode }) => {
      if (!name.startsWith('sessionDefaults.')) return options?.fallback ?? null
      given.set(name, props)
      return <p>{name}</p>
    }
    return { given, renderFactorySlot: renderFactorySlot as KitPageProps['renderFactorySlot'] }
  }

  it('marks where each kit of the list is a default', () => {
    const { given, renderFactorySlot } = parts()
    renderPage({}, { renderFactorySlot })
    const rows = within(screen.getByRole('list', { name: en.nav })).getAllByRole('listitem')
    expect(screen.getAllByText('sessionDefaults.usedBy')).toHaveLength(rows.length)
    expect(given.get('sessionDefaults.usedBy')).toMatchObject({ item: { kind: 'kit' } })
  })

  it('hands its parts the draft, what the included kits give, and the layers', () => {
    const { given, renderFactorySlot } = parts()
    const draft = draftOf({ includes: ['coding'], values: { permission: 'ask' } })
    const actions = renderPage({ draft, targets: TARGETS }, { renderFactorySlot })
    expect(given.get('sessionDefaults.kitComposer')).toMatchObject({
      values: { permission: 'ask' }, inherited: { agentPreset: 'standard' }, disabled: false,
    })
    expect(given.get('sessionDefaults.targets')).toEqual({
      targets: TARGETS, disabled: false, onChange: actions.changeTargets, onReload: actions.reloadTargets,
    })
    expect(given.get('sessionDefaults.result')).toEqual({
      draft: { kind: 'kit', id: 'work', document: { name: 'Work', includes: ['coding'], permission: 'ask' } }, targets: TARGETS,
    })
    const { onChange } = given.get('sessionDefaults.kitComposer') as unknown as { onChange: (values: object) => void }
    onChange({ permission: 'auto' })
    expect(actions.patch).toHaveBeenLastCalledWith({ values: { permission: 'auto' } })
    expect(screen.queryByRole('region', { name: en.preview })).toBeNull()
  })

  it('shows the chosen icon of a shipped kit, and an export that failed', () => {
    const { renderFactorySlot } = parts()
    renderPage({ draft: draftOf({ id: 'office', name: 'Office', icon: 'mail' }), targets: TARGETS, error: 'offline' }, { renderFactorySlot })
    expect(screen.getByText(en.shipped)).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe(translate('error', { message: 'offline' }))
    fireEvent.click(screen.getByRole('button', { name: en['field.icon'] }))
    expect(screen.getByRole('menuitem', { name: en['icon.mail'] })).toBeTruthy()
  })

  it('says that a model left the catalog, and still saves', () => {
    const { renderFactorySlot } = parts()
    const unavailable = [{ kind: 'model' as const, name: 'deepseek/old' }]
    renderPage({
      draft: draftOf({ dirty: true }), targets: TARGETS, preview: settled({ ...CODING, unavailable }),
    }, { renderFactorySlot })
    expect(screen.getByText(translate('modelGone', { names: 'deepseek/old' }))).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.save }).disabled).toBe(false)
  })

  it('offers to save changed layers, and names the part that was not saved', () => {
    const { renderFactorySlot } = parts()
    const dirty = { ...TARGETS, dirty: true }
    const actions = renderPage({ draft: draftOf(), targets: dirty }, { renderFactorySlot })
    fireEvent.click(screen.getByRole('button', { name: en.save }))
    expect(actions.save).toHaveBeenCalledOnce()
    cleanup()
    renderPage({
      draft: draftOf(), targets: { ...dirty, problem: { kind: 'failed', reason: 'offline' } }, targetsUnsaved: true,
    }, { renderFactorySlot })
    expect(screen.getByRole('alert').textContent).toBe(translate('targetsUnsavedReason', { reason: 'offline' }))
    cleanup()
    renderPage({
      draft: draftOf(), targets: { ...dirty, problem: { kind: 'conflict' } }, targetsUnsaved: true,
    }, { renderFactorySlot })
    expect(screen.getByRole('alert').textContent).toBe(en.targetsUnsaved)
  })

  it('does not copy a kit over unsaved edits', () => {
    const { renderFactorySlot } = parts()
    const actions = renderPage({ draft: draftOf({ id: 'coding' }), targets: { ...TARGETS, dirty: true } }, { renderFactorySlot })
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Coding' }))
    fireEvent.click(screen.getByRole('menuitem', { name: en.duplicate }))
    expect(actions.duplicate).not.toHaveBeenCalled()
  })
})

describe('the import dialog', () => {
  const importer = { yaml: '', replace: false, busy: false, report: null, error: null }

  it('takes pasted text, a chosen file, or a dropped one', async () => {
    const actions = renderPage({ importer })
    const text = screen.getByRole('textbox', { name: en.importTitle })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.importConfirm }).disabled).toBe(true)
    fireEvent.change(text, { target: { value: 'kits: {}' } })
    expect(actions.patchImport).toHaveBeenLastCalledWith({ yaml: 'kits: {}' })
    const file = { text: () => Promise.resolve('kits: { a: {} }') }
    fireEvent.drop(text, { dataTransfer: { files: [file] } })
    await waitFor(() => { expect(actions.patchImport).toHaveBeenLastCalledWith({ yaml: 'kits: { a: {} }' }) })
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!
    const picked = vi.spyOn(input, 'click')
    fireEvent.click(screen.getByRole('button', { name: en.importFile }))
    expect(picked).toHaveBeenCalledOnce()
    fireEvent.change(input, { target: { files: [{ text: () => Promise.resolve('kits: { b: {} }') }] } })
    await waitFor(() => { expect(actions.patchImport).toHaveBeenLastCalledWith({ yaml: 'kits: { b: {} }' }) })
  })

  it('sends the document with its replace choice, and shows a refusal beside it', () => {
    const actions = renderPage({ importer: { ...importer, yaml: 'kits: {}', error: 'bad YAML' } })
    fireEvent.click(screen.getByRole('checkbox', { name: en.importReplace }))
    expect(actions.patchImport).toHaveBeenCalledWith({ replace: true })
    fireEvent.click(screen.getByRole('button', { name: en.importConfirm }))
    expect(actions.runImport).toHaveBeenCalledOnce()
    expect(screen.getByRole('alert').textContent).toBe(translate('importFailed', { message: 'bad YAML' }))
    fireEvent.click(screen.getAllByRole('button', { name: en.cancel }).at(-1)!)
    expect(actions.closeImport).toHaveBeenCalled()
  })

  it('reports an import with skipped and missing kits', () => {
    const unavailable = [{ kind: 'model' as const, name: 'deepseek/old' }]
    renderPage({
      rows: [CODING, { ...CODING, kit: 'a', unavailable }, { ...CODING, kit: 'other', unavailable }],
      importer: {
        ...importer, yaml: 'kits: {}',
        report: { imported: ['a'], skipped: [{ kit: 'b', reason: 'bad' }], missing: [{ kit: 'a', referents: [{ kind: 'mcp', name: 'db' }] }] },
      },
    })
    expect(screen.getByText('Imported 1')).toBeTruthy()
    expect(screen.getByText('Skipped b: bad')).toBeTruthy()
    expect(screen.getByText('a is missing MCP server db')).toBeTruthy()
    expect(within(screen.getByRole('dialog')).getAllByText(/deepseek\/old/).map(line => line.textContent))
      .toEqual([translate('importUnavailable', { kit: 'a', names: 'deepseek/old' })])
  })
})
