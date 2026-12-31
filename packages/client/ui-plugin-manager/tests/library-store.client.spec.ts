import type {
  CapabilitySkillSwitchValue, CapabilitySkillUpdatesValue, ProjectMcpDefinitionHash, SkillTrashId,
} from '@deepseek-ai/dsh-api-remotes/client'
import { emptyDraft } from '@deepseek-ai/dsh-mcp-manager/server-form'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { expect, it, vi } from 'vitest'
import { createLibraryPreferences } from '../src/client/library-store.ts'
import { APP, installed, item, libraryBench, refuse, settled, type Answer, type HostSeed } from './library-fixture.client.ts'

const OTHER = 'w-other' as WorkspaceId
const REPOSITORY = 'github.com/acme/skills'
const PAIR: HostSeed = { items: [item('skill', 'pdf'), item('mcp', 'github', { globalSwitch: 'mcp-manager' })] }
const UPDATABLE = { updates: { skills: [
  { name: 'pdf', state: 'update-available' }, { name: 'notes', state: 'failed', message: 'git ls-remote exited with code 128' },
] } } satisfies HostSeed

/** A bench whose listing was read, for the chosen project when one is named. */
async function opened(seed: HostSeed = PAIR, project?: WorkspaceId) {
  const bench = libraryBench(seed)
  if (project === undefined) bench.face.ensure()
  else bench.face.setProject(project)
  await settled()
  const listed = (name: string) => bench.snapshot().items.find(entry => entry.name === name)!
  return { ...bench, listed }
}

it('reads the listing once, and again for a chosen project', async () => {
  const { face, host, snapshot } = libraryBench(PAIR)
  face.ensure()
  face.ensure()
  await settled()
  expect(host.list.mock.calls).toEqual([[{}]])
  face.setProject(APP)
  await settled()
  expect(host.list).toHaveBeenLastCalledWith({ workspaceId: APP })
  expect(snapshot()).toMatchObject({ status: 'ready', workspaceId: APP, projectRoot: '/work/app' })
})

it('keeps the listing readable when the call counts cannot be read', async () => {
  const { face, host, snapshot } = libraryBench(PAIR)
  host.usage.mockResolvedValue(refuse('the call index is locked'))
  face.ensure()
  await settled()
  expect(snapshot()).toMatchObject({ status: 'ready', usage: undefined, failure: null })
  expect(snapshot().items).toHaveLength(2)
})

it('fills in the choices that preferences stored by an earlier version lack', () => {
  const values = new Map([['library-test', JSON.stringify({ sort: { skill: 'name', mcp: 'name' }, layer: 'shared' })]])
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
  })
  try {
    expect(createLibraryPreferences('library-test').getSnapshot()).toMatchObject({ window: 'week', folds: {}, dismissed: [] })
  } finally {
    vi.unstubAllGlobals()
  }
})

it('shows a switch at once, sends it with the chosen layer and apply-now choice, then reads again', async () => {
  const { face, host, listed, snapshot } = await opened()
  face.switchItems([listed('pdf')], false)
  expect(listed('pdf').globalEnabled).toBe(false)
  await settled()
  expect(host.setSkillSwitch).toHaveBeenCalledWith({ names: ['pdf'], directories: {}, change: { layer: 'global', enabled: false }, applyNow: false })
  expect(host.list).toHaveBeenCalledTimes(2)

  face.setProject(APP)
  await settled()
  face.setLayer('shared')
  face.setApplyNow(true)
  face.switchItems([listed('github')], false)
  await settled()
  expect(host.setProjectOverride).toHaveBeenCalledWith({
    workspaceId: APP, items: [{ kind: 'mcp', name: 'github' }], value: 'off', layer: 'shared', applyNow: true,
  })
  expect(listed('github').overrides).toEqual({ shared: 'off' })
  face.inheritItems([listed('github')])
  await settled()
  expect(host.setProjectOverride).toHaveBeenLastCalledWith(expect.objectContaining({ value: 'inherit', layer: 'shared' }))
  expect(snapshot()).toMatchObject({ busy: false, notice: null })
})

it('sends nothing for items that already have the wanted switch', async () => {
  const { face, host, listed } = await opened()
  face.switchItems([listed('pdf'), listed('github')], true)
  face.inheritItems([listed('pdf')])
  await settled()
  expect(host.setSkillSwitch).not.toHaveBeenCalled()
  expect(host.setGlobalEnabled).not.toHaveBeenCalled()
  expect(host.setProjectOverride).not.toHaveBeenCalled()
})

it('undoes a batch by giving every item the switch it had', async () => {
  const seed = { items: [item('skill', 'pdf'), item('skill', 'notes', { overrides: { private: 'on' } }), item('skill', 'off', { overrides: { private: 'off' } })] }
  const { face, listed, snapshot } = await opened(seed, APP)
  face.switchItems(snapshot().items, false)
  await settled()
  expect(snapshot().notice).toMatchObject({ kind: 'off', count: 2, undoable: true })
  expect(snapshot().items.map(entry => entry.overrides.private)).toEqual(['off', 'off', 'off'])
  face.undo()
  await settled()
  expect(listed('pdf').overrides).toEqual({})
  expect(listed('notes').overrides).toEqual({ private: 'on' })
  expect(listed('off').overrides).toEqual({ private: 'off' })
  expect(snapshot().notice).toBeNull()
})

it('leaves out what a group above the project decides and says so, and changes the rest', async () => {
  const seed: HostSeed = { group: { title: 'Clients', aboveProject: true }, items: [
    item('skill', 'pdf', { overrides: { group: 'on' } }), item('skill', 'notes'), item('mcp', 'github', { overrides: { group: 'off', private: 'on' } }),
  ] }
  const { face, host, listed, snapshot } = await opened(seed, APP)
  face.switchItems(snapshot().items, false)
  await settled()
  expect(host.setSkillSwitch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ names: ['notes'] }))
  expect(host.setProjectOverride).not.toHaveBeenCalled()
  expect(snapshot().report).toEqual({ changed: 1, skipped: [{ name: 'pdf', reason: 'group' }] })
  expect(snapshot().notice).toMatchObject({ kind: 'off', count: 1, name: 'notes' })
  face.switchItems([listed('pdf')], false)
  expect(snapshot().report).toEqual({ changed: 0, skipped: [{ name: 'pdf', reason: 'group' }] })
  face.inheritItems([listed('github'), listed('notes')])
  await settled()
  expect(listed('github').overrides).toEqual({ group: 'off' })
  expect(snapshot().notice?.kind).toBe('cleared')
})

it('reads a project again when a layer changes elsewhere, and leaves the list of all projects alone', async () => {
  const { host, library } = await opened(PAIR)
  library.followLayers()
  await settled()
  expect(host.list).toHaveBeenCalledTimes(1)
  const chosen = await opened(PAIR, APP)
  chosen.library.followLayers()
  await settled()
  expect(chosen.host.list).toHaveBeenCalledTimes(2)
})

it('returns a switch to what the Host lists and reports its message when a write is refused', async () => {
  const { face, host, listed, snapshot } = await opened()
  host.setGlobalEnabled.mockResolvedValueOnce(refuse('bad name', 'capability-library/invalid-name'))
  face.switchItems([listed('github')], false)
  expect(listed('github').globalEnabled).toBe(false)
  await settled()
  expect(listed('github').globalEnabled).toBe(true)
  expect(snapshot()).toMatchObject({ status: 'ready', failure: 'bad name' })
  face.dismissFailure()
  expect(snapshot().failure).toBeNull()
})

it('drops removed Skills from the selection and keeps the names left in place', async () => {
  const { face, host, snapshot } = await opened({ items: [item('skill', 'pdf'), item('skill', 'shipped'), item('mcp', 'github')] })
  host.removeSkills.mockResolvedValueOnce({ ok: true, value: { removed: ['pdf'], failures: [{ name: 'shipped', reason: 'not-removable' }] } })
  face.setSelecting('skill', true)
  face.setSelected('skill', ['skill:pdf', 'skill:shipped'])
  face.setSelected('mcp', ['mcp:github'])
  face.removeSkills(['pdf', 'shipped'])
  await settled()
  const { selection } = face.hooks
  expect(host.removeSkills).toHaveBeenCalledWith({ names: ['pdf', 'shipped'], directories: {} })
  expect(selection.getSnapshot().selected).toEqual(['skill:shipped', 'mcp:github'])
  expect(snapshot().report).toEqual({ changed: 1, skipped: [{ name: 'shipped', reason: 'not-removable' }] })
  face.setSelecting('skill', false)
  expect(selection.getSnapshot().selected).toEqual(['mcp:github'])
})

it('lists without a project when the remembered project no longer exists', async () => {
  const { face, host, snapshot } = libraryBench(PAIR)
  host.list.mockResolvedValueOnce(refuse('gone', 'capability-library/unknown-workspace'))
  face.setProject(APP)
  await settled()
  expect(host.list).toHaveBeenLastCalledWith({})
  expect(face.hooks.preferences.getSnapshot().workspaceId).toBeNull()
  expect(snapshot().status).toBe('ready')
})

it('publishes one change for a batch of folds and keeps the folds of the other page', () => {
  const { face } = libraryBench()
  const { preferences } = face.hooks
  face.foldGroups('mcp', ['source:npm:a'], true)
  const changed = vi.fn()
  const unsubscribe = preferences.subscribe(changed)
  face.foldGroups('skill', ['source:npm:a', 'source:npm:b'], true)
  expect(changed).toHaveBeenCalledTimes(1)
  face.foldGroups('skill', ['source:npm:b'], false)
  expect(preferences.getSnapshot().folds).toEqual({ 'mcp|source:npm:a': true, 'skill|source:npm:a': true, 'skill|source:npm:b': false })
  unsubscribe()
})

it('renames a group, and restores its own name when the new one is empty', () => {
  const { face } = libraryBench()
  face.renameGroup('source:npm:pkg', '  Tools ')
  expect(face.hooks.preferences.getSnapshot().groupNames).toEqual({ 'source:npm:pkg': 'Tools' })
  face.renameGroup('source:npm:pkg', ' ')
  expect(face.hooks.preferences.getSnapshot().groupNames).toEqual({})
})

it('writes MCP servers with the listed revision, and project servers with their project', async () => {
  const { face, host, snapshot } = await opened({ ...PAIR, project: { importable: ['docs'] } }, APP)
  expect(snapshot()).toMatchObject({ configured: { available: true, revision: 4 }, projectMcp: { importable: ['docs'] } })
  const draft = { ...emptyDraft(), name: 'docs', url: 'https://docs.example.com/mcp' }
  await expect(face.saveServer(draft, 'add')).resolves.toBe(true)
  expect(host.saveMcpServer).toHaveBeenCalledWith({ draft, revision: 4, mode: 'add' })
  expect(snapshot().notice).toMatchObject({ kind: 'server-added', name: 'docs' })
  const servers = [{ name: 'repo-db', hash: 'sha256:1' as ProjectMcpDefinitionHash }]
  face.removeServers(['github'])
  face.trustProjectServers(servers)
  face.revokeProjectServers(['repo-db'])
  face.importProjectServers()
  await settled()
  expect(host.removeMcpServers).toHaveBeenCalledWith({ names: ['github'], revision: 4 })
  expect(host.trustProjectMcp).toHaveBeenCalledWith({ workspaceId: APP, servers })
  expect(host.revokeProjectMcp).toHaveBeenCalledWith({ workspaceId: APP, names: ['repo-db'] })
  expect(host.importProjectMcp).toHaveBeenCalledWith({ workspaceId: APP })
})

it('tells the server form about a refused save', async () => {
  const { face, host, snapshot } = await opened()
  host.saveMcpServer.mockResolvedValueOnce(refuse('read them again', 'capability-library/mcp-conflict'))
  await expect(face.saveServer({ ...emptyDraft(), name: 'docs', url: 'https://docs.example.com/mcp' }, 'add')).resolves.toBe(false)
  expect(snapshot().failure).toBe('read them again')
})

it('names the pasted servers the Host left out', async () => {
  const { face, host, snapshot } = await opened()
  const failures = [{ name: 'db', message: 'the name is taken' }]
  host.importMcpConfig.mockResolvedValueOnce({ ok: true, value: { changed: ['docs'], failures } })
  await expect(face.importServers('{}', ['docs', 'db'])).resolves.toBe(false)
  expect(host.importMcpConfig).toHaveBeenCalledWith({ text: '{}', names: ['docs', 'db'], revision: 4 })
  expect(snapshot()).toMatchObject({
    notice: { kind: 'imported', name: 'docs' }, report: { changed: 1, skipped: [{ name: 'db', reason: 'failed', message: 'the name is taken' }] },
  })
})

it('keeps the state of each checked Skill and marks a Skill current after updating it', async () => {
  const { face, host, snapshot } = await opened({ items: [installed('pdf', REPOSITORY), installed('notes', REPOSITORY)], ...UPDATABLE })
  face.checkUpdates()
  expect(snapshot().checkingUpdates).toBe(true)
  await settled()
  expect(host.checkSkillUpdates).toHaveBeenCalledWith({ directories: {} })
  expect(snapshot()).toMatchObject({
    checkingUpdates: false, notice: { kind: 'updates-found', name: 'pdf' },
    updates: { pdf: { state: 'update-available' }, notes: { state: 'failed', message: 'git ls-remote exited with code 128' } },
  })
  const reads = host.list.mock.calls.length
  face.updateSkills(['pdf', 'notes'])
  await settled()
  expect(host.updateSkills).toHaveBeenCalledWith({ names: ['pdf'], directories: {} })
  expect(snapshot().updates.pdf).toEqual({ name: 'pdf', state: 'up-to-date' })
  expect(host.list.mock.calls.length).toBe(reads + 1)
})

it('binds Skill operations to the reviewed directories and reports partial results per name', async () => {
  const pdf = item('skill', 'pdf', { skill: { origin: 'project-dsh', directory: '/app/pdf', conflicts: [] } })
  const notes = item('skill', 'notes', { skill: { origin: 'user-agents', directory: '/home/notes', conflicts: ['/app/notes'] } })
  const { face, host, snapshot } = await opened({ items: [pdf, notes], ...UPDATABLE }, APP)
  face.setLayer('shared')
  const result = { changed: ['pdf'], skipped: [{ name: 'notes', reason: 'conflict' }] } as const
  host.setSkillSwitch.mockResolvedValueOnce({ ok: true, value: result })
  face.switchItems([pdf, notes], false)
  await settled()
  const scope = { names: ['pdf', 'notes'], directories: { pdf: '/app/pdf', notes: '/home/notes' }, workspaceId: APP }
  expect(host.setSkillSwitch).toHaveBeenCalledWith({ ...scope, change: { layer: 'shared', value: 'off' }, applyNow: false })
  expect(snapshot().report).toEqual({ changed: 1, skipped: result.skipped })
  face.checkUpdates(scope.names)
  await settled()
  expect(host.checkSkillUpdates).toHaveBeenCalledWith(scope)
  host.updateSkills.mockResolvedValueOnce({ ok: true, value: { updated: [], failures: [{ name: 'pdf', state: 'local-changes' }] } })
  face.updateSkills(scope.names)
  await settled()
  expect(host.updateSkills).toHaveBeenCalledWith({ workspaceId: APP, names: ['pdf'], directories: { pdf: '/app/pdf' } })
  expect(snapshot().report).toEqual({ changed: 0, skipped: [{ name: 'pdf', reason: 'local-changes' }] })
})

it('drops selection, trash and late checks on a project change even for the same name', async () => {
  const id = 'old-pdf' as SkillTrashId
  const { face, host, snapshot } = await opened({
    items: [item('skill', 'pdf')], trash: [{ id, name: 'pdf', directory: '/app/pdf', removedAt: 1 }],
  }, APP)
  face.setSelected('skill', ['skill:pdf'])
  const pending = Promise.withResolvers<Answer<CapabilitySkillUpdatesValue>>()
  host.checkSkillUpdates.mockReturnValueOnce(pending.promise)
  face.checkUpdates()
  host.listSkillTrash.mockResolvedValueOnce({ ok: true, value: { skills: [] } })
  face.setProject(OTHER)
  expect(face.hooks.selection.getSnapshot().selected).toEqual([])
  expect(snapshot().items).toEqual([])
  await settled()
  pending.resolve({ ok: true, value: { skills: [{ name: 'pdf', state: 'update-available' }], added: [] } })
  await settled()
  expect(snapshot()).toMatchObject({ workspaceId: OTHER, updates: {}, checkingUpdates: false, trash: { value: { skills: [] } } })
  face.restoreSkill(id)
  await settled()
  expect(host.restoreSkills).not.toHaveBeenCalled()
})

it('forgets checked updates and selection when a different source wins the same name', async () => {
  const skill = (directory: string) => item('skill', 'pdf', { skill: { origin: 'custom', directory, conflicts: [] } })
  const { face, host, state, snapshot } = await opened({ items: [skill('/home/first')], ...UPDATABLE })
  face.setSelected('skill', ['skill:pdf'])
  face.checkUpdates()
  await settled()
  expect(snapshot().updates.pdf?.state).toBe('update-available')
  state.items = [skill('/home/other')]
  face.reload()
  await settled()
  expect(face.hooks.selection.getSnapshot().selected).toEqual([])
  expect(snapshot().updates.pdf).toBeUndefined()
  face.updateSkills(['pdf'])
  expect(host.updateSkills).not.toHaveBeenCalled()
})

it('ignores an old write after switching away and back to the same project', async () => {
  const { face, host, listed, snapshot } = await opened({ items: [item('skill', 'pdf')] }, APP)
  const pending = Promise.withResolvers<Answer<CapabilitySkillSwitchValue>>()
  host.setSkillSwitch.mockReturnValueOnce(pending.promise)
  face.switchItems([listed('pdf')], false)
  face.setProject(OTHER)
  await settled()
  face.setProject(APP)
  await settled()
  pending.resolve({ ok: true, value: { changed: ['pdf'], skipped: [{ name: 'pdf', reason: 'conflict' }] } })
  await settled()
  expect(snapshot()).toMatchObject({ workspaceId: APP, busy: false, report: undefined })
})

it('restores by record id and reports a conflict without losing the record', async () => {
  const id = 'old-pdf' as SkillTrashId
  const record = { id, name: 'pdf', directory: '/app/pdf', removedAt: 1 }
  const { face, host, snapshot } = await opened({ trash: [record] }, APP)
  host.restoreSkills.mockResolvedValueOnce({ ok: true, value: { restored: [], failures: [{ id, reason: 'conflict' }] } })
  face.restoreSkill(id)
  await settled()
  expect(host.restoreSkills).toHaveBeenCalledWith({ workspaceId: APP, ids: [id] })
  expect(snapshot()).toMatchObject({
    report: { changed: 0, skipped: [{ name: 'pdf', reason: 'conflict' }] }, trash: { value: { skills: [record] } },
  })
})

it('leaves the connection tests of the other servers running when one fails', async () => {
  const { face, manager, snapshot } = await opened({ servers: [] })
  manager.probe.mockImplementation(name => Promise.resolve(name === 'b'
    ? { ok: true, value: { ok: false, message: 'connection refused' } } : { ok: true, value: { ok: true, toolNames: ['x'] } }))
  face.testServers(['a', 'b', 'c', 'd', 'e'])
  expect(snapshot().tests.a).toEqual({ state: 'running' })
  await settled()
  expect(snapshot().tests).toMatchObject({ a: { state: 'passed', tools: 1 }, b: { state: 'failed', message: 'connection refused' }, e: { state: 'passed' } })
})

it('drops the address of a sign-in whose dialog was closed', async () => {
  const { face, snapshot } = await opened()
  face.startSignIn('github')
  face.closeSignIn()
  await settled()
  expect(snapshot().signIn).toBeNull()
})
