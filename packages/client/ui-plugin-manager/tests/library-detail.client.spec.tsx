// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CapabilityItemView } from '@deepseek-ai/dsh-api-remotes/client'
import type { WorkspaceId, WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { LibraryDetail, type LibraryDetailProps } from '../src/client/LibraryDetail.tsx'
import { libraryEn, type LibraryLocaleKey } from '../src/client/library-locales.ts'
import {
  createLibraryPreferences, type LibraryFace, type LibrarySelection, type LibraryState,
} from '../src/client/library-store.ts'
import { item } from './library-fixture.ts'

afterEach(cleanup)

const APP = 'w-app' as WorkspaceId

const t = ((key: LibraryLocaleKey, params?: Record<string, string>): string =>
  Object.entries(params ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, value), libraryEn[key])) as LibraryDetailProps['t']

const ITEMS: readonly CapabilityItemView[] = [
  item('skill', 'pdf', { description: 'Fill PDF forms', calls: 12, source: { kind: 'git', root: '/r', url: 'https://github.com/acme/skills' } }),
  item('skill', 'slides', { source: { kind: 'git', root: '/r', url: 'https://github.com/acme/skills' }, overrides: { shared: 'off' }, effective: false }),
  item('skill', 'builtin-docs', { bundled: true, removable: false, source: { kind: 'provider', provider: 'runtime' } }),
  item('mcp', 'github', { source: { kind: 'npm', package: '@acme/github' }, globalSwitch: 'mcp-manager' }),
]

function setup(entryId = 'skill', state: Partial<LibraryState> = {}) {
  const library = createSnapshotStore<LibraryState>({
    status: 'ready', items: ITEMS, workspaceId: undefined, projectRoot: undefined, busy: false, failure: null, removeFailures: [],
    configured: { available: true, revision: 1, servers: [{ name: 'github', entry: { transport: 'stdio', command: 'npx', args: ['-y', '@acme/github'] }, enabled: true, inherited: false, removable: true }] },
    projectMcp: undefined, projectMcpFailure: null, updates: {}, checkingUpdates: false, ...state,
  })
  const preferences = createLibraryPreferences()
  const selection = createSnapshotStore<LibrarySelection>({ filter: { skill: '', mcp: '' }, selecting: { skill: false, mcp: false }, selected: [] })
  const workspaces = createSnapshotStore<WorkspaceSnapshot>({
    items: [{ workspaceId: APP, path: '/work/app', title: 'app', sessionIds: [], createdAt: '', updatedAt: '' }],
    archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null,
  })
  type Actions = Omit<LibraryFace, 'hooks'>
  const patchSelection = (patch: Partial<LibrarySelection>): void => { selection.set({ ...selection.getSnapshot(), ...patch }) }
  const face: Actions = {
    ensure: vi.fn(),
    reload: vi.fn(),
    setView: vi.fn<Actions['setView']>((view) => { preferences.set({ ...preferences.getSnapshot(), view }) }),
    setProject: vi.fn<Actions['setProject']>((workspaceId) => {
      preferences.set({ ...preferences.getSnapshot(), workspaceId })
      library.set({ ...library.getSnapshot(), workspaceId: workspaceId ?? undefined, projectRoot: workspaceId === null ? undefined : '/work/app' })
    }),
    setLayer: vi.fn(),
    setApplyNow: vi.fn(),
    renameGroup: vi.fn<Actions['renameGroup']>((groupId, name) => {
      preferences.set({ ...preferences.getSnapshot(), groupNames: { [groupId]: name } })
    }),
    toggleGroup: vi.fn(),
    setFilter: vi.fn<Actions['setFilter']>((kind, filter) => { patchSelection({ filter: { ...selection.getSnapshot().filter, [kind]: filter } }) }),
    setSelecting: vi.fn<Actions['setSelecting']>((kind, selecting) => {
      patchSelection({ selecting: { ...selection.getSnapshot().selecting, [kind]: selecting } })
    }),
    setSelected: vi.fn<Actions['setSelected']>((_kind, selected) => { patchSelection({ selected }) }),
    setGlobal: vi.fn(),
    setOverride: vi.fn(),
    removeSkills: vi.fn(),
    dismissFailure: vi.fn(),
    saveServer: vi.fn<Actions['saveServer']>(() => Promise.resolve(true)),
    removeServer: vi.fn(),
    trustProjectServers: vi.fn(),
    revokeProjectServers: vi.fn(),
    importProjectServers: vi.fn(),
    checkUpdates: vi.fn(),
    updateSkill: vi.fn(),
  }
  const props: LibraryDetailProps = {
    entryId, install: vi.fn(), openPackage: vi.fn(), selectEntry: vi.fn(), clearSelection: vi.fn(), t,
    useLibrary: bindSnapshotSelector(library),
    usePreferences: bindSnapshotSelector(preferences),
    useSelection: bindSnapshotSelector(selection),
    useWorkspaces: bindSnapshotSelector(workspaces),
    ...face,
  } as LibraryDetailProps
  render(<LibraryDetail {...props} />)
  return { face, preferences, library }
}

describe('library detail', () => {
  it('lists the skills of one origin together with counts, badges, and call counts', () => {
    setup()
    expect(screen.getByRole('heading', { name: /Skills/ })).toBeTruthy()
    const group = document.querySelector<HTMLElement>('[data-library-group="source:git:https://github.com/acme/skills"]')!
    expect(within(group).getByText('acme/skills')).toBeTruthy()
    expect([...group.querySelectorAll('[data-capability-item]')].map(row => row.getAttribute('data-capability-item'))).toEqual(['pdf', 'slides'])
    expect(screen.getByText('Calls in 7 days: 12')).toBeTruthy()
    expect(screen.getByText('Bundled')).toBeTruthy()
    expect(screen.queryByText('github')).toBeNull()
    expect(screen.getByPlaceholderText('Filter 3 skills…')).toBeTruthy()
  })

  it('switches an item for all projects from its row', () => {
    const { face } = setup()
    fireEvent.click(screen.getByRole('switch', { name: 'Turn pdf on or off for all projects' }))
    expect(face.setGlobal).toHaveBeenCalledWith([{ kind: 'skill', name: 'pdf' }], false)
  })

  it('shows project badges once a project is chosen and writes project overrides from the selection', () => {
    const { face } = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Project: All projects' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'app' }))
    expect(face.setProject).toHaveBeenCalledWith(APP)
    expect(screen.getByText('Off in app (shared)')).toBeTruthy()
    expect(screen.getByText(/Saved in DSH home/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Select' }))
    fireEvent.click(screen.getByRole('button', { name: 'Select all' }))
    expect(screen.getByText('3 selected')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Set in project' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Follow all projects in app' }))
    expect(face.setOverride).toHaveBeenCalledWith([
      { kind: 'skill', name: 'pdf' }, { kind: 'skill', name: 'slides' }, { kind: 'skill', name: 'builtin-docs' },
    ], 'inherit')
  })

  it('selects within the filter, inverts, clears, and turns the selection off', () => {
    const { face } = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Select' }))
    fireEvent.change(screen.getByPlaceholderText('Filter 3 skills…'), { target: { value: 'pdf' } })
    fireEvent.click(screen.getByRole('button', { name: 'Select all' }))
    expect(screen.getByText('1 selected')).toBeTruthy()
    fireEvent.change(screen.getByPlaceholderText('Filter 3 skills…'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Invert' }))
    expect(screen.getByText('2 selected')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Turn off' }))
    expect(face.setGlobal).toHaveBeenCalledWith([{ kind: 'skill', name: 'slides' }, { kind: 'skill', name: 'builtin-docs' }], false)
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }))
    expect(screen.getByText('0 selected')).toBeTruthy()
  })

  it('confirms removal with the count of removable skills and leaves bundled ones out', () => {
    const { face } = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Select' }))
    fireEvent.click(screen.getByRole('button', { name: 'Select all' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    const dialog = screen.getByRole('dialog', { name: 'Remove 2 skills?' })
    expect(within(dialog).getByText('Selected items that cannot be removed stay in place: 1.')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
    expect(face.removeSkills).toHaveBeenCalledWith(['pdf', 'slides'])
  })

  it('renames an origin group', () => {
    const { face } = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Rename acme/skills' }))
    const input = screen.getByRole('textbox', { name: 'Group name' })
    fireEvent.change(input, { target: { value: 'Office kit' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(face.renameGroup).toHaveBeenCalledWith('source:git:https://github.com/acme/skills', 'Office kit')
    expect(screen.getByText('Office kit')).toBeTruthy()
  })

  it('lists MCP servers without a remove action and reports load failures with retry', () => {
    setup('mcp')
    expect(screen.getByText('github')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Select' }))
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull()
    cleanup()
    const { face } = setup('mcp', { status: 'error', items: [] })
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(face.reload).toHaveBeenCalled()
  })

  it('adds a configured MCP server from the server dialog', async () => {
    const { face } = setup('mcp')
    fireEvent.click(screen.getByRole('button', { name: 'Add server' }))
    const dialog = screen.getByRole('dialog', { name: 'Add an MCP server' })
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'docs' } })
    fireEvent.change(within(dialog).getByLabelText('URL'), { target: { value: 'https://docs.example.com/mcp' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    await vi.waitFor(() => { expect(screen.queryByRole('dialog', { name: 'Add an MCP server' })).toBeNull() })
    expect(face.saveServer).toHaveBeenCalledWith(expect.objectContaining({ name: 'docs', url: 'https://docs.example.com/mcp' }), 'add')
  })

  it('lists draft problems instead of saving an invalid server', () => {
    const { face } = setup('mcp')
    fireEvent.click(screen.getByRole('button', { name: 'Add server' }))
    const dialog = screen.getByRole('dialog', { name: 'Add an MCP server' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(within(dialog).getByRole('alert').textContent).toContain('Enter an http or https address')
    expect(face.saveServer).not.toHaveBeenCalled()
  })

  it('edits and removes a configured server from its row menu', () => {
    const { face } = setup('mcp')
    fireEvent.click(screen.getByRole('button', { name: 'More actions for github' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }))
    const dialog = screen.getByRole('dialog', { name: 'Edit github' })
    expect(within(dialog).getByLabelText<HTMLInputElement>('Name').disabled).toBe(true)
    expect(within(dialog).getByLabelText<HTMLInputElement>('Launch command').value).toBe('npx')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: 'More actions for github' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove server' }))
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Remove github?' })).getByRole('button', { name: 'Remove server' }))
    expect(face.removeServer).toHaveBeenCalledWith('github')
  })

  it('trusts a project server after showing what it runs', () => {
    const { face } = setup('mcp', {
      workspaceId: APP,
      projectMcp: {
        workspaceId: APP, projectRoot: '/work/app', path: '/work/app/.dsh/mcp.json', importPath: '/work/app/.mcp.json', importable: [],
        servers: [{ name: 'repo-db', definition: { transport: 'stdio', command: 'node', args: ['db.js'], env: {} }, hash: 'sha256:1' as never, trust: 'untrusted', mounted: false }],
      },
    })
    act(() => { face.setProject(APP) })
    const section = screen.getByRole('heading', { name: 'Project servers' }).closest('section') as HTMLElement
    expect(within(section).getByText('Not trusted')).toBeDefined()
    fireEvent.click(within(section).getByRole('button', { name: 'Trust' }))
    const dialog = screen.getByRole('dialog', { name: 'Trust repo-db?' })
    expect(within(dialog).getByText('node db.js')).toBeDefined()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Trust and start' }))
    expect(face.trustProjectServers).toHaveBeenCalledWith([{ name: 'repo-db', hash: 'sha256:1' }])
  })

  it('checks Skills for updates and offers Update only where an update is available', () => {
    const { face } = setup('skill', {
      updates: {
        pdf: { name: 'pdf', state: 'update-available' },
        slides: { name: 'slides', state: 'local-changes' },
        'builtin-docs': { name: 'builtin-docs', state: 'not-updatable', reason: 'not-user-installed' },
      },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
    expect(face.checkUpdates).toHaveBeenCalled()
    const pdf = screen.getByText('pdf').closest('li') as HTMLElement
    expect(within(pdf).getByText('Update available')).toBeDefined()
    const slides = screen.getByText('slides').closest('li') as HTMLElement
    expect(within(slides).getByText('Local changes')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'More actions for slides' }))
    expect(screen.queryByRole('menuitem', { name: 'Update' })).toBeNull()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'More actions for pdf' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Update' }))
    expect(face.updateSkill).toHaveBeenCalledWith('pdf')
  })

  it('disables the update check while one runs', () => {
    setup('skill', { checkingUpdates: true })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Checking for updates…' }).disabled).toBe(true)
  })
})
