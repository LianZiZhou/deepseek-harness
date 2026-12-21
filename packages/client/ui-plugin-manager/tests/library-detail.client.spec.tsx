// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CapabilityItemView, ProjectMcpDefinitionHash, SkillTrashId } from '@deepseek-ai/dsh-api-remotes/client'
import { LibraryDetail } from '../src/client/LibraryDetail.tsx'
import type { LibraryState } from '../src/client/library-store.ts'
import { APP, fakeLibrary, item, translate as t } from './library-fixture.client.ts'

afterEach(cleanup)

const ITEMS: readonly CapabilityItemView[] = [
  item('skill', 'pdf', { description: 'Fill PDF forms', calls: 12, source: { kind: 'git', root: '/r', url: 'https://github.com/acme/skills' } }),
  item('skill', 'slides', { source: { kind: 'git', root: '/r', url: 'https://github.com/acme/skills' }, overrides: { shared: 'off' }, effective: false }),
  item('skill', 'builtin-docs', { bundled: true, removable: false, source: { kind: 'provider', provider: 'runtime' } }),
  item('mcp', 'github', { source: { kind: 'npm', package: '@acme/github' }, globalSwitch: 'mcp-manager' }),
]

function setup(kind: 'skill' | 'mcp' = 'skill', state: Partial<LibraryState> = {}) {
  const { face, library, preferences, hookProps } = fakeLibrary(ITEMS, state)
  render(<LibraryDetail kind={kind} t={t} {...hookProps} {...face} />)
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

  it('folds only the filtered skill series without clearing the selection', () => {
    const { face, preferences } = setup()
    const id = 'source:git:https://github.com/acme/skills'
    const collapse = screen.getByRole<HTMLButtonElement>('button', { name: t('group.collapseAll') })
    const expand = screen.getByRole<HTMLButtonElement>('button', { name: t('group.expandAll') })
    expect(expand.disabled).toBe(true)
    const filter = screen.getByPlaceholderText('Filter 3 skills…')
    fireEvent.change(filter, { target: { value: 'pdf' } })
    fireEvent.click(collapse)
    expect(face.setGroupsCollapsed).toHaveBeenCalledWith('skill', [id], true)
    act(() => { preferences.set({ ...preferences.getSnapshot(), collapsed: [`skill|${id}`] }) })
    expect(screen.queryByText('pdf')).toBeNull()
    expect(collapse.disabled).toBe(true)
    fireEvent.click(expand)
    expect(face.setGroupsCollapsed).toHaveBeenCalledWith('skill', [id], false)
    fireEvent.change(filter, { target: { value: '' } })
    expect(collapse.disabled).toBe(false)
    expect(expand.disabled).toBe(false)
    fireEvent.change(filter, { target: { value: 'no-such-skill' } })
    expect(collapse.disabled).toBe(true)
    expect(expand.disabled).toBe(true)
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
    fireEvent.click(screen.getByRole('menuitem', { name: 'Clear this layer in app' }))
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
    expect(face.updateSkills).toHaveBeenCalledWith(['pdf'])
  })

  it('previews local directories and blocked same-name sources before making a change', () => {
    const local = item('skill', 'notes', { removable: false, globalEnabled: false, effective: false,
      source: { kind: 'directory', path: '/home/.agents/skills/notes' },
      skill: { origin: 'user-agents', directory: '/home/.agents/skills/notes', conflicts: ['/app/notes/SKILL.md'] },
    })
    const { face } = setup('skill', { items: [local, ...ITEMS] })
    fireEvent.click(screen.getByText('Found locally'))
    expect(screen.getByText('/home/.agents/skills/notes')).toBeTruthy()
    expect(screen.getByText(/Name or location conflict: .*SKILL.md/)).toBeTruthy()
    expect(screen.queryByText('pdf')).toBeNull()
    expect(screen.getByText('All projects: Unavailable')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Status: All' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Available' }))
    expect(screen.queryByText('notes')).toBeNull()
    expect(face.setGlobal).not.toHaveBeenCalled()
  })

  it('checks one source and updates only the selected skills with available updates', () => {
    const { face } = setup('skill', { updates: {
      pdf: { name: 'pdf', state: 'update-available' }, slides: { name: 'slides', state: 'local-changes' },
    } })
    fireEvent.click(screen.getByRole('button', { name: 'Source: All' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /acme\/skills/ }))
    expect(screen.queryByText('builtin-docs')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Select' }))
    fireEvent.click(screen.getByRole('button', { name: 'Select all' }))
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
    expect(face.checkUpdates).toHaveBeenCalledWith(['pdf', 'slides'])
    fireEvent.click(screen.getByRole('button', { name: 'Update selected (1)' }))
    expect(face.updateSkills).toHaveBeenCalledWith(['pdf'])
  })

  it('reports partial changes and restores the reviewed original location', () => {
    const id = 'record' as SkillTrashId
    const { face } = setup('skill', {
      report: { changed: 1, skipped: [{ name: 'slides', reason: 'unchanged' }, { name: 'notes', reason: 'conflict' }] },
      trash: { ok: true, value: { skills: [{ id, name: 'drawing', directory: '/home/drawing', removedAt: 1 }] } },
    })
    expect(screen.getByText('Changed: 1. Skipped: 2.')).toBeTruthy()
    expect(screen.getByText('slides: Already set')).toBeTruthy()
    expect(screen.getByText('notes: Name or location conflict')).toBeTruthy()
    fireEvent.click(screen.getByText('Trash 1'))
    expect(screen.getByText('/home/drawing')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
    expect(face.restoreSkill).toHaveBeenCalledWith(id)
  })

  it('distinguishes a private override from MCP connection and project trust', () => {
    const { face } = setup('mcp', { items: [
      item('mcp', 'github', { globalSwitch: 'mcp-manager', globalEnabled: false, mcpStatus: 'disabled', overrides: { private: 'on', shared: 'off' } }),
      item('mcp', 'local', { scope: 'project', overrides: { private: 'on' } }),
      item('mcp', 'online', { mcpStatus: 'connected' }),
    ], projectMcp: {
      workspaceId: APP, projectRoot: '/app', path: '/app/.dsh/mcp.json', importPath: '/app/.mcp.json', importable: [],
      servers: [{ name: 'local', definition: { transport: 'stdio', command: 'node', args: [], env: {} },
        hash: 'sha256:2' as ProjectMcpDefinitionHash, trust: 'untrusted', mounted: false }],
    } })
    act(() => { face.setProject(APP) })
    expect(screen.getByText('Private: On · Shared: Off')).toBeTruthy()
    expect(screen.getByText(/Disconnected globally/)).toBeTruthy()
    expect(screen.getAllByText('app: Unavailable')).toHaveLength(2)
    expect(screen.getByText('app: Available')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Status: All' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Not trusted' }))
    expect(screen.queryByText('online')).toBeNull()
    expect(screen.getByRole('button', { name: 'Trust' })).toBeTruthy()
    expect(face.trustProjectServers).not.toHaveBeenCalled()
  })

  it('disables the update check while one runs', () => {
    setup('skill', { checkingUpdates: true })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Checking for updates…' }).disabled).toBe(true)
  })
})
